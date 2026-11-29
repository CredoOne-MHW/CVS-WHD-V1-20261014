/**
 * The opportunity score, and why it is what it is.
 *
 * The score used to say only how *complete* a lead was: a number, an e-mail, a name, some consent. That
 * is worth knowing, but it answers the wrong question. A lead with every field filled in asking about
 * something the company does not sell is not an opportunity, and a bare number from somebody describing
 * exactly what the company does is.
 *
 * So the score now has two halves:
 *
 *   **Contact quality** — unchanged, to the point. Every lead already scored keeps the same number from
 *   this half, and a company that configures no Business Ask sees no change at all. That is asserted.
 *
 *   **Business fit** — how much of what the lead said matches what the company actually wants. The terms
 *   come from the company, because only they know what they sell and where they sell it.
 *
 * **Every point is explained.** A score with no reasons is a number people learn to ignore; one that says
 * *"mentions co-working space (+12)"* is something a salesperson can act on and argue with. Each reason
 * is stored with the lead, so the explanation is the one that was true when it was scored.
 */

export type AskGroup = "offerings" | "accounts" | "regions";

export type BusinessAsk = {
  /** What the company sells, in the words a customer would use. */
  offerings: string[];
  /** Businesses worth winning by name. */
  accounts: string[];
  /** Where the company actually serves. */
  regions: string[];
};

export const EMPTY_ASK: BusinessAsk = { offerings: [], accounts: [], regions: [] };

/** What one match in each group is worth, and the most the fit half can ever contribute. */
export const WEIGHTS: Record<AskGroup, number> = { offerings: 12, accounts: 10, regions: 6 };
export const MAX_FIT = 45;

export const GROUP_LABEL: Record<AskGroup, string> = {
  offerings: "offering",
  accounts: "target business",
  regions: "region",
};

export const GROUP_HELP: Record<AskGroup, string> = {
  offerings: "What you sell, in the words a customer would use. “co-working space”, “driver verification”, “KYC”.",
  accounts: "Businesses worth winning by name. A match here says the lead came from somebody you already wanted to hear from.",
  regions: "Where you actually serve. “Kolkata”, “Salt Lake”, “West Bengal”.",
};

export type Reason = { label: string; points: number };

/** One term per line, trimmed, de-duplicated, empty lines dropped. */
export const parseTerms = (text: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(text || "").split(/[\n,]+/)) {
    const t = raw.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.slice(0, 200);
};

export const normaliseAsk = (raw: any): BusinessAsk => ({
  offerings: Array.isArray(raw?.offerings) ? parseTerms(raw.offerings.join("\n")) : [],
  accounts: Array.isArray(raw?.accounts) ? parseTerms(raw.accounts.join("\n")) : [],
  regions: Array.isArray(raw?.regions) ? parseTerms(raw.regions.join("\n")) : [],
});

export const askIsEmpty = (ask: BusinessAsk) => !ask.offerings.length && !ask.accounts.length && !ask.regions.length;

/**
 * Everything the lead told us, as one block of text to search.
 *
 * Deliberately includes the custom fields, because for a voice lead that is where the substance is — the
 * summary, the stated requirement and the transcript. Scoring the name and the comments while ignoring a
 * transcript of the person explaining what they want would be scoring the envelope.
 */
export function leadHaystack(lead: any): string {
  const parts: any[] = [lead?.name, lead?.companyName, lead?.address, lead?.comments, lead?.campaign, lead?.medium, lead?.referral];
  const custom = lead?.customFields;
  if (custom && typeof custom === "object") for (const v of Object.values(custom)) if (v != null && typeof v !== "object") parts.push(v);
  return parts.filter((p) => p != null && p !== "").join("\n").toLowerCase();
}

/**
 * Does this term appear in the text?
 *
 * A plain substring would count "kyc" inside "kycsomething", and a `\b` word boundary does not work at
 * all for Devanagari or Bengali — `\b` is defined on ASCII word characters, so a Hindi term would never
 * match, or would match in the wrong place. So: ASCII single words get a boundary check, and everything
 * else — phrases, and any non-Latin script — is matched as a substring, which is correct for scripts
 * that do not separate words the way English does.
 */
export function mentions(haystack: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  if (/^[a-z0-9][a-z0-9'’+.-]*$/i.test(t)) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i").test(haystack);
  }
  return haystack.includes(t);
}

/**
 * How well this lead matches what the company asked for, and the reason for each point.
 *
 * Each distinct term counts once however often it is repeated — a transcript says "co-working space"
 * eleven times and that is one fact about the lead, not eleven.
 */
export function businessFit(lead: any, ask: BusinessAsk): { points: number; reasons: Reason[] } {
  const hay = leadHaystack(lead);
  const reasons: Reason[] = [];
  if (!hay) return { points: 0, reasons };

  let points = 0;
  for (const group of ["offerings", "accounts", "regions"] as AskGroup[]) {
    for (const term of ask[group] || []) {
      if (!mentions(hay, term)) continue;
      const w = WEIGHTS[group];
      if (points + w > MAX_FIT) {
        /* already at the ceiling: say so once rather than listing matches that earned nothing */
        if (points < MAX_FIT) {
          reasons.push({ label: `Matches more of your ${GROUP_LABEL[group]}s than the fit score can count`, points: MAX_FIT - points });
          points = MAX_FIT;
        }
        continue;
      }
      points += w;
      reasons.push({ label: `Mentions your ${GROUP_LABEL[group]} “${term}”`, points: w });
    }
  }
  return { points, reasons };
}

/**
 * The contact-quality half — the original scoring, unchanged, now saying why.
 *
 * `statusIndex` is passed in rather than imported so this file stays free of the status list and can be
 * loaded anywhere.
 */
export function contactQuality(lead: any, statusIndex: number): { points: number; reasons: Reason[] } {
  const reasons: Reason[] = [];
  let s = 0;
  const add = (points: number, label: string) => {
    s += points;
    reasons.push({ label, points });
  };

  if (lead.phone || lead.whatsapp) add(30, "Has a phone number");
  if (lead.email) add(10, "Has an e-mail address");
  if (lead.name && lead.name !== "NA") add(10, "Gave a name");
  if (lead.comments && lead.comments.length > 15) add(15, "Said what they want");
  if (lead.consent?.whatsapp) add(10, "Agreed to be contacted on WhatsApp");
  if (["google_ads", "facebook", "instagram", "partner", "referral"].includes(lead.source)) add(10, `Came through ${lead.source}`);
  if (statusIndex >= 2 && statusIndex <= 7 && lead.status !== "Not Interested") add(statusIndex * 3, `Progressed to ${lead.status}`);

  return { points: s, reasons };
}

/** The whole score, and the list of reasons behind it, capped at 100. */
export function scoreWithReasons(lead: any, statusIndex: number, ask: BusinessAsk = EMPTY_ASK) {
  const quality = contactQuality(lead, statusIndex);
  const fit = businessFit(lead, ask);
  const raw = quality.points + fit.points;
  const score = Math.min(100, raw);

  const reasons = [...fit.reasons, ...quality.reasons];
  /* when the cap bites, say so rather than letting the reasons add up to more than the number shown */
  if (raw > 100) reasons.push({ label: `Capped at 100 (the reasons above come to ${raw})`, points: 100 - raw });
  return { score, reasons };
}
