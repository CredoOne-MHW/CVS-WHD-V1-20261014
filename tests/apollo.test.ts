/**
 * Apollo.io — the connector, and the money.
 *
 * Apollo is the first integration here that spends the company's money per record, and the two endpoints
 * behave in a way that makes it easy to spend a lot by accident:
 *
 *   search     0 credits, and returns **no email or phone** — obfuscated names and `has_email` flags
 *   enrichment 1 credit for a work email, ~9 with a mobile number, and the only way to get an address
 *
 * So most of what is asserted here is about restraint: that the cap counts the calls that cost money,
 * that it is checked before each one rather than after a page of a hundred, that nobody who has no email
 * is enriched at all, and that editing the form cannot reset the day's spend.
 *
 *   npx tsx tests/apollo.test.ts
 */
import { readFileSync } from "fs";
import { searchQuery, personToLead, usableEmail, spentToday, istDay, APOLLO_MAX_PER_PAGE } from "../server/lib/apollo";

let fails = 0;
const ok = (name: string, cond: boolean, why = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !why ? "" : `\n        ${why}`}`);
};
const apollo = readFileSync("server/lib/apollo.ts", "utf8");
const pull = readFileSync("server/lib/pull.ts", "utf8");
const routes = readFileSync("server/routes/co/index.ts", "utf8");
const form = readFileSync("src/components/ConnectorGuide.tsx", "utf8");
const leads = readFileSync("src/app/app/leads/page.tsx", "utf8");
const constants = readFileSync("shared/constants.ts", "utf8");
/** Comments explaining a rule contain the words of the rule; checks about code must not read prose. */
const codeOnly = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/* ============================================================ the request Apollo documents ========= */

const q = searchQuery({ titles: ["founder", "ops head"], personLocations: ["Kolkata"], keywords: "co-working", employeeRanges: ["11,20"] }, 2, 500);
ok("array filters repeat with the [] suffix Apollo's spec uses", q.getAll("person_titles[]").join("|") === "founder|ops head", q.toString());
ok("…and single filters do not", q.get("q_keywords") === "co-working");
ok("the page is passed through", q.get("page") === "2");
ok(
  "per_page cannot exceed Apollo's own ceiling",
  q.get("per_page") === String(APOLLO_MAX_PER_PAGE),
  "asking for 500 a page is rejected by Apollo, and the run would look broken rather than capped"
);
ok("an empty filter contributes nothing", !searchQuery({ titles: [], keywords: "" }, 1, 10).toString().includes("person_titles"));

ok(
  "search and enrichment go to the endpoints the docs name",
  apollo.includes("/mixed_people/api_search") && apollo.includes("/people/match"),
  "mixed_people/search is the in-app endpoint; api_search is the one an API key may call"
);
ok("the key travels in the x-api-key header", /"x-api-key": key/.test(apollo));
ok(
  "parameters are sent as the query string, not a JSON body",
  /method: "POST"/.test(apollo) && /\$\{BASE\(\)\}\$\{path\}\?\$\{query\}/.test(apollo),
  "Apollo declares these as query parameters even though the method is POST; a JSON body silently returns everybody"
);

/* ============================================================ never spend by accident ============== */

ok(
  "a mobile number is never asked for",
  !codeOnly(apollo).includes("reveal_phone_number"),
  "it costs about eight further credits a person and Apollo returns it asynchronously, so it cannot arrive in the request that asked"
);
ok("personal emails are off unless switched on", /if \(revealPersonal\) q\.set\("reveal_personal_emails", "true"\)/.test(apollo));
ok("…and default to off at the call site", /apolloEnrich\(key, \{ id: p\?\.id \}, !!o\.revealPersonalEmails\)/.test(pull));

ok(
  "the cap is checked before each enrichment, not after the page",
  /for \(const p of people\) \{\s*\n\s*if \(enriched >= left\) break;/.test(pull),
  "a page is a hundred people, so a cap noticed at the end of one has already overspent by up to ninety-nine"
);
ok(
  "somebody with no email is never enriched",
  /if \(p\?\.has_email === false\)/.test(pull),
  "search already said there is no address; the call would cost nothing but still burn a rate-limit slot"
);
ok("a run that is already at the cap does no work at all", /if \(left <= 0\) return \{ ok: true, found: 0/.test(pull));
ok("the spend is written even when the run ends on an error", /await saveApolloSpend\(c, enriched, page, people\.length\);\s*\n\s*throw e;/.test(pull));
ok(
  "a refused key or a rate limit stops the run instead of retrying every person",
  /e\.status === 429 \|\| e\.status === 400/.test(pull),
  "a hundred people against a dead key is a hundred pointless calls"
);

ok("the enrich button spends against the same daily cap", /if \(spentToday\(o\.spend\) >= cap\)/.test(routes));
/**
 * Ordering checks need the thing to exist first.
 *
 * This read `indexOf(write) < indexOf(call)` on its own, and `indexOf` answers -1 for a string that is
 * not there — so deleting the write entirely made the check *pass*. A mutation that removed the credit
 * count went by unnoticed. Both halves are asserted now: that the write is there, and that it is first.
 */
const writeAt = routes.indexOf('"config.spend": { day, enriched: before + 1 }');
const callAt = routes.indexOf("const { person, organization } = await apolloEnrich");
ok("the enrich route increments the day's count by one", writeAt >= 0, "no write of `before + 1` found at all");
ok(
  "…and counts the credit before the call, not after",
  writeAt >= 0 && callAt >= 0 && writeAt < callAt,
  "counting afterwards means a crash spends a credit the cap never hears about"
);

/* ============================================================ the cap cannot be edited away ======== */

ok(
  "saving the form carries the day's spend across",
  /if \(cur\.config\?\.spend !== undefined\) set\.config\.spend = cur\.config\.spend/.test(routes),
  "config is replaced wholesale on save, so without this, raising the cap at noon would zero the morning's spend and the cap would stop being a cap"
);
ok("…and the page cursor too", /if \(cur\.config\?\.page !== undefined\) set\.config\.page = cur\.config\.page/.test(routes));
ok(
  "a browser cannot write either of them",
  /delete c\.spend;\s*\n\s*delete c\.page;/.test(routes),
  "they are the runner's bookkeeping; a posted value would be a free reset"
);
ok("the cap has a floor and a ceiling", /dailyCap: z\.number\(\)\.int\(\)\.min\(1[\s\S]{0,120}\.max\(2000/.test(routes));
ok(
  "an unfiltered search is refused",
  /Add at least one filter/.test(routes),
  "everybody at any company anywhere is not a prospecting list, it is an invoice"
);

/* ============================================================ the day, and the counter ============= */

ok("spend from today counts", spentToday({ day: istDay(), enriched: 7 }) === 7);
ok("spend from yesterday does not", spentToday({ day: "2020-01-01", enriched: 7 }) === 0);
ok("no record means nothing spent", spentToday(undefined) === 0 && spentToday({}) === 0);
ok(
  "the day rolls over in IST, not UTC",
  istDay(new Date("2026-12-11T19:00:00Z")) === "2026-12-12",
  "7pm UTC is already tomorrow in Kolkata, and the working day of everybody using this is IST"
);
ok("…and does not roll early", istDay(new Date("2026-12-11T18:00:00Z")) === "2026-12-11");

/* ============================================================ what lands on the lead =============== */

const PERSON = {
  id: "a1", first_name: "Riya", last_name: "Sen", title: "Operations Head", seniority: "head",
  email: "riya@acme.com", email_status: "verified", linkedin_url: "https://linkedin.com/in/riya",
  city: "Kolkata", state: "West Bengal", country: "India",
  organization: { name: "Acme Logistics", website_url: "acme.com", industry: "logistics", estimated_num_employees: 120, city: "Kolkata" },
};
const lead = personToLead(PERSON, PERSON.organization, "apollo");
ok("the name is put back together", lead.name === "Riya Sen");
ok("the company maps to a field the lead already has", lead.companyName === "Acme Logistics", "company_name is in the intake alias table, so it lands without a mapping");
ok("the location becomes the address", lead.address === "Kolkata, West Bengal, India");
ok("the title goes to a custom field, not the comment", lead.customFields["Job title"] === "Operations Head" && !("comments" in lead));
ok("firmographics come across", lead.customFields.Industry === "logistics" && lead.customFields["Company size"] === 120);
ok("the Apollo id is kept", lead.customFields["Apollo id"] === "a1", "so the same person twice is the same lead, not two");
ok(
  "empty values are left out rather than written as blanks",
  personToLead({ first_name: "A" }, null, "apollo").customFields.Industry === undefined,
  "a lead full of empty custom fields is worse than one without them"
);

ok("a real address is kept", usableEmail({ email: "riya@acme.com" }) === "riya@acme.com");
ok(
  "Apollo's locked placeholder is not",
  usableEmail({ email: "email_not_unlocked@domain.com" }) === null,
  "it looks like an address, it reaches the lead as one, and it bounces"
);
ok("nothing is nothing", usableEmail({}) === null && usableEmail({ email: "nope" }) === null);
ok("a person with no usable address is counted as failed, not created", /if \(!lead\?\.email\) \{\s*\n\s*t\.found\+\+;\s*\n\s*t\.failed\+\+;/.test(pull));
ok("the same person twice is one lead", /`apollo:\$\{p\?\.id \|\| lead\.email\}`/.test(pull));

/* ============================================================ wiring ============================== */

ok("apollo is a pull connector", /PULL_TYPES = \[[^\]]*"apollo"/.test(pull));
ok("…on the daily schedule, not the 15-minute one", /const DAILY = \["mcp", "apollo"\]/.test(pull) && !/const FREQUENT = \[[^\]]*"apollo"/.test(pull), "every run spends credits, so it does not run four times an hour");
ok("…and reachable from Run now", /c\.type === "apollo" \? await runApollo\(c\)/.test(pull));
ok("it is offered in the Integration module", /\{ type: "apollo", label: "Apollo\.io"/.test(constants));
ok("…with an icon that is actually registered", readFileSync("src/components/icons.ts", "utf8").split("Telescope,").length === 3, "the registry is explicit, so an unregistered name renders as the fallback circle");
ok("there is a form for it", /export function ApolloForm\(/.test(form) && /ApolloForm cfg=\{cfg\}/.test(readFileSync("src/app/app/integrations/page.tsx", "utf8")));
ok("…shown when creating as well as editing", (readFileSync("src/app/app/integrations/page.tsx", "utf8").match(/<ApolloForm/g) || []).length === 2);
ok("the form warns what this costs", /Apollo charges your account, not ours/.test(form));
ok("…and says why there are no mobile numbers", /Mobile numbers are not fetched/.test(form));

ok("a lead can be enriched by hand", /r\.post\("\/leads\/:id\/enrich"/.test(routes));
ok("…behind the leads update permission", /r\.post\("\/leads\/:id\/enrich", can\("leads", "update"\)/.test(routes));
ok("…and the button only appears when Apollo is connected", /perm\.update && hasApollo/.test(leads));
ok(
  "enrichment never overwrites something already on the lead",
  /if \(!String\(\(lead as any\)\[f\] \|\| ""\)\.trim\(\) && found\[f\]\)/.test(routes),
  "somebody typed that, or a customer said it on a call — a database's guess does not get to replace it"
);
ok("both paths are logged", /res\.locals\.action = "Enrich lead"/.test(routes));

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
