/**
 * The opportunity score, and the promise that comes with changing it.
 *
 * Changing how a number is calculated changes a number people have already looked at and formed opinions
 * about. So the first and most important thing here is the compatibility promise:
 *
 *   **A company that has set no Business Ask sees exactly the score it saw before.** Every term of the
 *   old formula, asserted one at a time, against the lead from the screenshot that scored 40.
 *
 * After that: that the terms do what they say, that each point is explained, that a transcript counts as
 * much as a comment, and that scripts other than Latin work — the first lead this was tried on was named
 * कनक सरकार, and a scoring engine that silently cannot read a name is worse than one that does not try.
 *
 *   npx tsx tests/scoring.test.ts
 */
import { readFileSync } from "fs";
import { scoreWithReasons, businessFit, contactQuality, mentions, parseTerms, normaliseAsk, leadHaystack, EMPTY_ASK, MAX_FIT, WEIGHTS } from "../shared/scoring";
import { LEAD_STATUSES } from "../shared/constants";

let fails = 0;
const ok = (name: string, cond: boolean, why = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !why ? "" : `\n        ${why}`}`);
};
const idx = (s: string) => (LEAD_STATUSES as readonly string[]).indexOf(s);

/* ============================================================ the promise ============================ */

/** The lead from the screenshot: a name and a number, nothing else. It scored 40, and it must still. */
const KANAK = { name: "कनक सरकार", phone: "9830163683", whatsapp: "9830163683", status: "New", source: "rest_api" };

ok(
  "the lead that scored 40 still scores 40",
  scoreWithReasons(KANAK, idx("New"), EMPTY_ASK).score === 40,
  `got ${scoreWithReasons(KANAK, idx("New"), EMPTY_ASK).score} — this is the number already on their screen`
);

/* each term of the old formula, so a reworded one cannot drift unnoticed */
const q = (lead: any, status = "New") => contactQuality(lead, idx(status)).points;
ok("a phone is still 30", q({ phone: "9830163683" }) === 30);
ok("an e-mail is still 10", q({ email: "a@b.com" }) === 10);
ok("a name is still 10", q({ name: "Riya" }) === 10);
ok("“NA” is still not a name", q({ name: "NA" }) === 0);
ok("comments over 15 characters are still 15", q({ comments: "wants a full body checkup" }) === 15);
ok("short comments are still nothing", q({ comments: "hi" }) === 0);
ok("WhatsApp consent is still 10", q({ consent: { whatsapp: true } }) === 10);
ok("a good source is still 10", q({ source: "referral" }) === 10);
ok("rest_api was never worth points, and still is not", q({ source: "rest_api" }) === 0);
ok("progress still counts three a step", q({ status: "Interested" }, "Interested") === idx("Interested") * 3, `status index ${idx("Interested")}`);
ok("Not Interested still earns nothing for progress", q({ status: "Not Interested" }, "Not Interested") === 0);
/* ============================================================ what the terms do ====================== */

const ASK_FOR_CAP = normaliseAsk({ offerings: ["KYC", "driver verification"], accounts: ["Sen Textiles"], regions: ["Kolkata", "Salt Lake"] });

const ASK = normaliseAsk({
  offerings: ["co-working space", "KYC", "driver verification"],
  accounts: ["Sen Textiles"],
  regions: ["Salt Lake", "Kolkata"],
});

/** The call that actually came in, as it sits on the lead. */
const VOICE_LEAD = {
  name: "कनक सरकार",
  phone: "9830163683",
  status: "New",
  source: "rest_api",
  customFields: {
    Summary: "Kanak Sarkar inquired about co-working space management solutions.",
    "Lead Requirement": "co-working space management solution for business",
    Transcript: "agent: Hello\nuser: I want to know how you provide co-working space solutions?",
    "Call Duration": "106",
  },
};

/* quality tops out at 75 on its own, so the cap is reached with the fit half — which is the real case */
const BIG = { phone: "9", email: "a@b.com", name: "A", comments: "KYC and driver verification in Kolkata and Salt Lake for Sen Textiles", consent: { whatsapp: true }, source: "referral", status: "Interested" };
const bigScore = scoreWithReasons(BIG, idx("Interested"), ASK_FOR_CAP);
ok("the total is still capped at 100", bigScore.score === 100, `${bigScore.score}`);
ok(
  "…and the reasons say so rather than adding up to more than the number",
  bigScore.reasons.some((r) => r.label.startsWith("Capped at 100")),
  JSON.stringify(bigScore.reasons.map((r) => `${r.label} ${r.points}`))
);

const fit = businessFit(VOICE_LEAD, ASK);
ok("a real call matches the offering it is about", fit.points === WEIGHTS.offerings, `${fit.points} from ${JSON.stringify(fit.reasons)}`);
ok(
  "…counted once, not once per mention",
  fit.reasons.filter((r) => r.label.includes("co-working space")).length === 1,
  "a transcript says it eleven times; that is one fact about the lead"
);
ok("…and the reason names the term", fit.reasons[0]?.label.includes("co-working space") === true, fit.reasons[0]?.label);
ok(
  "the custom fields are what it read",
  leadHaystack(VOICE_LEAD).includes("co-working space management solution"),
  "scoring the name and ignoring a transcript of the person explaining what they want would be scoring the envelope"
);
ok("the whole score goes up because of it", scoreWithReasons(VOICE_LEAD, idx("New"), ASK).score === 40 + WEIGHTS.offerings);

const all = businessFit({ comments: "KYC and driver verification for Sen Textiles in Salt Lake, Kolkata" }, ASK);
/* two offerings, one account and two regions come to 46, which the 45 ceiling trims — deliberately */
ok("several groups add up", all.points === MAX_FIT, `${all.points}; uncapped it would be ${WEIGHTS.offerings * 2 + WEIGHTS.accounts + WEIGHTS.regions * 2}`);
ok("…and each one is its own reason", all.reasons.length === 5, JSON.stringify(all.reasons.map((r) => r.label)));

const many = businessFit({ comments: "a b c d e f g" }, normaliseAsk({ offerings: ["a", "b", "c", "d", "e", "f", "g"] }));
ok("the fit half cannot run away with the score", many.points === MAX_FIT, `${many.points}, cap is ${MAX_FIT}`);
ok(
  "…and says so rather than listing matches worth nothing",
  many.reasons.some((r) => r.label.includes("more of your")),
  JSON.stringify(many.reasons.map((r) => r.label))
);

/* ============================================================ matching ============================== */

ok("a term is found whatever the case", mentions("wants KYC done", "kyc"));
ok("a word is not found inside another word", !mentions("kycsomething else", "kyc"), "otherwise every near-miss scores");
ok("a phrase is found", mentions("about co-working space management", "co-working space"));
ok(
  "a Devanagari term is found",
  mentions("कनक सरकार से बात", "सरकार"),
  "a word boundary is defined on ASCII, so the obvious implementation silently never matches Hindi or Bengali"
);
ok("a Bengali term is found", mentions("কলকাতা থেকে", "কলকাতা"));
ok("an empty term matches nothing", !mentions("anything", "   "));
ok("a term with a dot is not a wildcard", !mentions("axc", "a.c"), "regex metacharacters in somebody's term must not match things they did not type");

ok("terms are one per line, trimmed and de-duplicated", parseTerms(" KYC \n kyc \n\n driver verification ").join("|") === "KYC|driver verification");
ok("commas work too", parseTerms("Kolkata, Salt Lake").length === 2);

/* ============================================================ nothing changes until asked =========== */

ok("no terms means no fit points", businessFit(VOICE_LEAD, EMPTY_ASK).points === 0);
ok("no terms means the old number exactly", scoreWithReasons(VOICE_LEAD, idx("New"), EMPTY_ASK).score === 40);
ok("a lead with nothing in it scores nothing", scoreWithReasons({ status: "New" }, idx("New"), ASK).score === 0);

/* ============================================================ it has to be stored and shown ========= */

const intake = readFileSync("server/lib/intake.ts", "utf8");
ok("the reasons are stored with the lead", /existing\.scoreReasons = scored\.reasons/.test(intake) && /doc\.scoreReasons = scoredNew\.reasons/.test(intake));
ok(
  "the terms are cached, not read per lead",
  /askCache/.test(intake),
  "scoring runs on every lead that arrives; a company document read each time adds a query to the hottest path"
);
ok(
  "…and saving new terms clears that cache",
  /forgetAsk\(String\(req\.auth!\.companyId\)\)/.test(readFileSync("server/routes/co/index.ts", "utf8")),
  "otherwise the first minute of leads after a change is scored against the old terms"
);
ok(
  "existing leads can be re-scored",
  /business-ask\/rescore/.test(readFileSync("server/routes/co/index.ts", "utf8")),
  "without it the setting looks broken: terms saved, nothing visibly changes"
);
ok("the lead shows why", /edit\.scoreReasons/.test(readFileSync("src/app/app/leads/page.tsx", "utf8")), "a score with no reasons is a number people learn to ignore");
ok("there is a screen to set the terms", /Business Ask/.test(readFileSync("src/app/app/settings/business-ask/page.tsx", "utf8")));

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
