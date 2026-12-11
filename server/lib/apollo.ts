/**
 * Apollo.io — prospecting and enrichment.
 *
 * **Why an API key and not the OAuth flow.** Apollo's OAuth is a partner programme: the client id and
 * secret are issued to an approved partner app and the redirect URLs have to be registered with Apollo in
 * advance. That makes sense for a product Apollo has vetted; it is the wrong shape for a platform where
 * each company brings its own Apollo subscription. So every company pastes its own key, which is stored
 * encrypted exactly like an IndiaMART key, and Apollo bills that company's own credits.
 *
 * **The two endpoints behave very differently, and the whole design turns on it:**
 *
 *   Search     POST /api/v1/mixed_people/api_search   0 credits, and **no email or phone**.
 *              Last names come back obfuscated. What it does give is `has_email` / `has_direct_phone`
 *              flags and an Apollo person id.
 *   Enrichment POST /api/v1/people/match               1 credit for a work email, more for the rest.
 *              This is the only way to get a reachable address.
 *
 * So a pull is search-then-enrich, and the enrichment half is the half that costs money. Everything here
 * is arranged around not spending it by accident: the daily cap counts enrichments rather than results,
 * it is checked before each call rather than after the batch, and people the search already says have no
 * email are never enriched at all — Apollo charges nothing for them, but the request still burns a slot
 * in a 600-per-hour rate limit.
 *
 * **Mobile numbers are deliberately not fetched.** `reveal_phone_number` costs eight credits a person on
 * top of the email, and Apollo returns it asynchronously — it requires a public webhook or polling, so a
 * number never arrives inside the request that asked for it. Supporting it properly is a feature of its
 * own, and quietly turning it on would multiply a company's bill by nine. The connector says so on screen
 * rather than offering a toggle that cannot be honoured.
 */
import { HttpError } from "./http";

const BASE = () => process.env.APOLLO_API_BASE || "https://api.apollo.io/api/v1";

/** Apollo's own ceiling: 100 a page, 500 pages. Nothing here ever asks for more than one page at a time. */
export const APOLLO_MAX_PER_PAGE = 100;

export type ApolloCriteria = {
  titles?: string[];
  seniorities?: string[];
  personLocations?: string[];
  organizationLocations?: string[];
  industries?: string[];
  employeeRanges?: string[];
  domains?: string[];
  keywords?: string;
  emailStatus?: string[];
};

/**
 * Apollo declares these as *query* parameters even though the method is POST, and arrays repeat with a
 * `[]` suffix. Sending them as a JSON body looks correct and quietly returns everybody.
 */
export function searchQuery(c: ApolloCriteria, page: number, perPage: number) {
  const q = new URLSearchParams();
  const many = (k: string, v?: string[]) => (v || []).filter(Boolean).forEach((x) => q.append(`${k}[]`, x));
  many("person_titles", c.titles);
  many("person_seniorities", c.seniorities);
  many("person_locations", c.personLocations);
  many("organization_locations", c.organizationLocations);
  many("organization_industries", c.industries);
  many("organization_num_employees_ranges", c.employeeRanges);
  many("q_organization_domains_list", c.domains);
  many("contact_email_status", c.emailStatus);
  if (c.keywords) q.set("q_keywords", c.keywords);
  q.set("page", String(page));
  q.set("per_page", String(Math.min(perPage, APOLLO_MAX_PER_PAGE)));
  return q;
}

async function call(key: string, path: string, query: URLSearchParams) {
  let r: Response;
  try {
    r = await fetch(`${BASE()}${path}?${query}`, {
      method: "POST",
      headers: { "x-api-key": key, "Content-Type": "application/json", accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e: any) {
    throw new HttpError(502, e?.name === "TimeoutError" ? "Apollo did not answer within 30 seconds" : `Could not reach Apollo: ${e?.message || e}`);
  }
  const text = await r.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* Apollo answered with something that is not JSON — the status below is what matters */
  }
  if (r.status === 401 || r.status === 403) throw new HttpError(400, "Apollo refused the API key. Check it is this workspace's key and has not been rotated.");
  if (r.status === 429) throw new HttpError(429, `Apollo's rate limit was hit${json?.error ? `: ${json.error}` : ""}. The next scheduled run will carry on from here.`);
  if (r.status === 422) throw new HttpError(400, `Apollo rejected the search: ${json?.error || json?.message || text.slice(0, 200)}`);
  if (!r.ok) throw new HttpError(502, `Apollo returned HTTP ${r.status}${text ? ` · ${text.slice(0, 200)}` : ""}`);
  return json || {};
}

/** People matching the criteria. Free, and deliberately so — this is the half that may run wide. */
export async function apolloSearch(key: string, c: ApolloCriteria, page = 1, perPage = APOLLO_MAX_PER_PAGE) {
  const json = await call(key, "/mixed_people/api_search", searchQuery(c, page, perPage));
  return { total: Number(json.total_entries || 0), people: Array.isArray(json.people) ? json.people : [] };
}

/**
 * One person's real details. **This is the call that spends a credit**, so every caller counts it.
 *
 * `reveal_personal_emails` is off unless the company turns it on: a work address is the useful one for
 * B2B and costs one credit, while personal addresses cost more and Apollo will not return them for people
 * in GDPR regions anyway.
 */
export async function apolloEnrich(key: string, ident: { id?: string; email?: string; name?: string; domain?: string; linkedinUrl?: string }, revealPersonal = false) {
  const q = new URLSearchParams();
  if (ident.id) q.set("id", ident.id);
  if (ident.email) q.set("email", ident.email);
  if (ident.name) q.set("name", ident.name);
  if (ident.domain) q.set("domain", ident.domain.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""));
  if (ident.linkedinUrl) q.set("linkedin_url", ident.linkedinUrl);
  if (revealPersonal) q.set("reveal_personal_emails", "true");
  /* reveal_phone_number is never set here — see the note at the top of this file. */
  const json = await call(key, "/people/match", q);
  return { person: json.person || null, organization: json.person?.organization || json.organization || null };
}

/** A real email, or nothing. Apollo returns placeholders for addresses it has not verified. */
export function usableEmail(p: any): string | null {
  const e = String(p?.email || "").trim();
  if (!e || !e.includes("@")) return null;
  if (/email_not_unlocked|not_unlocked|domain\.com$/i.test(e)) return null;
  return e;
}

/**
 * An Apollo person as this platform's lead.
 *
 * The firmographics go to custom fields rather than into the comment, because they are facts about the
 * company that a salesperson filters on, not a sentence anybody wants to read.
 */
export function personToLead(p: any, org: any, source: string) {
  const name = [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || p?.name || "";
  const o = org || p?.organization || {};
  const city = [p?.city, p?.state, p?.country].filter(Boolean).join(", ");
  const clean = (v: any) => (v === undefined || v === null || v === "" ? undefined : v);
  return {
    name: name || undefined,
    email: usableEmail(p) || undefined,
    companyName: clean(o?.name),
    address: clean(city),
    source,
    customFields: {
      "Job title": clean(p?.title),
      Seniority: clean(p?.seniority),
      LinkedIn: clean(p?.linkedin_url),
      "Company website": clean(o?.website_url || o?.primary_domain),
      Industry: clean(o?.industry),
      "Company size": clean(o?.estimated_num_employees),
      "Company location": clean([o?.city, o?.state, o?.country].filter(Boolean).join(", ")),
      "Apollo id": clean(p?.id),
      "Email status": clean(p?.email_status),
    },
  };
}

/**
 * The daily cap, as a counter that resets on a date rather than a rolling window.
 *
 * A rolling window would be fairer and is the wrong trade here: a company sets "200 a day" to put a
 * ceiling on a bill, and a ceiling you have to reason about in hours is not a ceiling anybody trusts.
 * The date is taken in IST because that is the working day of everybody using this.
 */
export function istDay(d = new Date()) {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
export function spentToday(spend: any) {
  return spend && spend.day === istDay() ? Number(spend.enriched || 0) : 0;
}
