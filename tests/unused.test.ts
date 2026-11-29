/**
 * A field that arrives and goes nowhere must say so.
 *
 * `mapFields` keeps the keys it recognises and drops the rest without a word. That is right for a webhook
 * full of a platform's own bookkeeping, and badly wrong when somebody deliberately sent a field: the
 * delivery is recorded green, the lead shows "NA" in that column, and nothing anywhere connects the two.
 *
 * It is the same failure that `test:forms` guards on the hosted form — a question asked, an answer thrown
 * away, nothing logged — and it reached a customer here because that guard was written for forms rather
 * than for the mistake. So this one is about the mistake: whatever a sender posts that the lead does not
 * take is recorded on the delivery and shown.
 *
 *   npx tsx tests/unused.test.ts
 */
import { readFileSync } from "fs";
import { unusedKeys, mapFields } from "../server/lib/intake";

let fails = 0;
const ok = (name: string, cond: boolean, why = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !why ? "" : `\n        ${why}`}`);
};

/* ---------------------------------------------- what a voice agent actually sends ------------------- */

/** Variables named for the agent rather than for us — the shape that produced a lead of nothing but NA. */
const voice = {
  id: "call_8f21ab",
  phone: "9830163683",
  lead_name: "Riya Sen",
  lead_email: "riya@example.com",
  lead_company: "Sen Textiles",
  lead_city: "Salt Lake",
  lead_requirement: "Full body checkup for two",
};

const mapped = mapFields(voice);
ok(
  "the number still arrives",
  mapped.phone === "9830163683",
  "this is the part that worked, and it is why the lead existed at all"
);
ok(
  "…and the rest genuinely is dropped, as reported",
  !mapped.name && !mapped.email && !mapped.companyName && !mapped.address && !mapped.comments,
  `got ${JSON.stringify(mapped)} — if this ever passes, the bug being described has changed shape`
);
ok(
  "every dropped key is named",
  ["lead_name", "lead_email", "lead_company", "lead_city", "lead_requirement"].every((k) => unusedKeys(voice).includes(k)),
  unusedKeys(voice).join(", ")
);
ok("the call id is not reported as a loss", !unusedKeys(voice).includes("id"), "it is used for idempotency, not for the lead");
ok("nor is the number", !unusedKeys(voice).includes("phone"));

/* ---------------------------------------------- the wrapped payload --------------------------------- */

/** Senders wrap their fields in an object far more often than they rename them. */
const wrapped = { event: "call.ended", data: { full_name: "A", mobile: "9830163683", branch_code: "SL-02" } };
ok(
  "a nested field that is understood is not reported",
  !unusedKeys(wrapped).includes("data.full_name") && !unusedKeys(wrapped).includes("data.mobile"),
  `${unusedKeys(wrapped).join(", ")} — a key is judged on its own name; senders wrap fields, they do not rename them`
);
ok(
  "a nested field that is not understood is reported with its path",
  unusedKeys(wrapped).includes("data.branch_code"),
  `${unusedKeys(wrapped).join(", ")} — the path is what Field mapping takes, so it must be the path that is shown`
);

/* ---------------------------------------------- it must stay quiet when all is well ----------------- */

const tidy = { name: "A", phone: "9830163683", email: "a@b.com", company: "X", city: "Kolkata", message: "hi", utm_source: "google", consent: "yes" };
ok(
  "a payload that is fully understood reports nothing",
  unusedKeys(tidy).length === 0,
  `${unusedKeys(tidy).join(", ")} — a warning that is always on is a warning nobody reads`
);
ok(
  "a key the connector has mapped is not reported",
  !unusedKeys({ phone: "9", weird_name: "A" }, { name: "weird_name" }).includes("weird_name"),
  "it is mapped, so it is used — reporting it would send somebody to fix what is already right"
);
ok(
  "…including through a dot path",
  !unusedKeys({ phone: "9", data: { weird: "A" } }, { name: "data.weird" }).includes("data.weird"),
  "Field mapping takes dot paths, so the check has to understand them too"
);
ok("empty values are not reported", unusedKeys({ phone: "9", spare: "" }).length === 0, "an empty field was not an answer anybody gave");

/* ---------------------------------------------- it has to be recorded and shown --------------------- */

const intake = readFileSync("server/lib/intake.ts", "utf8");
ok(
  "every delivery records what it ignored",
  /unused: unusedKeys\(payload, connector\.fieldMap,/.test(intake),
  "computing it and not storing it would leave the delivery as silent as before"
);
ok(
  "a field the connector was told to keep is not reported as ignored",
  !unusedKeys({ phone: "9", branch_code: "SL-02" }, {}, ["branch_code"]).includes("branch_code"),
  "it is declared, so it is kept — flagging it would send somebody to fix what is already right"
);
ok("…and the delivery has somewhere to keep it", /unused: \[String\]/.test(readFileSync("server/models/index.ts", "utf8")));

const page = readFileSync("src/app/app/integrations/page.tsx", "utf8");
ok("the Deliveries tab has a column for it", /"Not used"/.test(page), "stored and never shown is the same as not stored");
ok("the Field mapping tab offers the keys that were seen", /e\.unused \|\| \[\]/.test(page) && /list="seen-keys"/.test(page));
ok(
  "the mapping tab loads deliveries, or it has nothing to offer",
  /tab === "deliveries" \|\| tab === "mapping"/.test(page),
  "the suggestions come from recent deliveries; without them the list is always empty"
);
ok(
  "company name can be mapped at all",
  /"name", "companyName", "phone"/.test(page),
  "it is a column on every lead and was missing from the mapping screen, so no sender could ever fill it"
);

/* ------------------------------------------- declared fields, discard, and being visible ----------- */

const co = readFileSync("server/routes/co/index.ts", "utf8");
ok("a REST connector can declare extra lead fields", /if \(type === "rest_api"\)/.test(co));
ok(
  "…and only declared keys are kept",
  /\.filter\(\(f: any, i: number, all: any\[\]\) => f\.key/.test(co),
  "a payload must not be able to invent fields on a lead by adding keys"
);
ok("the intake stores them under their label", /lead\.customFields = \{ \.\.\.\(lead\.customFields \|\| \{\}\), \[f\.label \|\| f\.key\]/.test(intake));

/**
 * The part that makes the rest of it worth anything.
 *
 * Custom fields have been stored since they existed — a form's own questions since v1.16.0 — and the only
 * place any of them appeared was one hardcoded line for two keys inside a web-prospect block. Collected
 * and never shown is the same as never collected, which is the whole lesson of row 46.
 */
const leads = readFileSync("src/app/app/leads/page.tsx", "utf8");
ok(
  "a lead shows every custom field it carries",
  /Object\.entries\(edit\.customFields as Record<string, any>\)/.test(leads),
  "storing them and showing none is the same bug this release is about"
);
ok(
  "…and the Leads table keeps its columns",
  !/customFields/.test(leads.slice(leads.indexOf("NAME"), leads.indexOf("NAME") + 2000)),
  "the request was explicit: add to what a lead holds, not to the list"
);

/* discard: out of the panel, still on the tab */
ok("a stuck delivery can be discarded", /integrations\/events\/:eventId\/dismiss/.test(co));
ok("…and all of them at once", /integrations\/failures\/dismiss-all/.test(co));
ok(
  "discarding never deletes the delivery",
  !/IntakeEvent\.deleteOne|IntakeEvent\.deleteMany/.test(co),
  "the payload is the only record of what the sender actually sent"
);
ok(
  "the panel stops counting what was discarded",
  (co.match(/dismissedAt: null/g) || []).length >= 4,
  "the list, both counts and retry-all each have to exclude them or the panel never clears"
);
ok("retrying brings a discarded delivery back", /\$unset: \{ dismissedAt: 1, dismissedBy: 1 \}/.test(co));

/* the empty body that crashed eight times */
const pub2 = readFileSync("server/routes/public.ts", "utf8");
ok(
  "a body that cannot become a lead is refused at the door",
  /!body \|\| typeof body !== "object" \|\| Array\.isArray\(body\) \|\| !Object\.keys\(body\)\.length/.test(pub2),
  "it used to be accepted, stored empty, and then crash on each of eight retries"
);
ok("…and the adapter no longer reads through an undefined payload", /payload\?\.lead_id/.test(intake));

/* ----------------------------------- declared fields must survive the shapes they arrive in -------- */

import { readableValue } from "../server/lib/intake";

/** The payload a voice agent actually sends: scalars, and a transcript that is a list of turns. */
const CALL = {
  caller_phone: "9830163683",
  summary: "Kanak Sarkar inquired about co-working space management solutions.",
  call_length: 106,
  call_start: "2026-11-29T12:05:36",
  Call_transcript: [
    { role: "agent", en_text: "Hello, thank you for calling Credovation." },
    { role: "user", en_text: "I want to know how you provide co-working space solutions?" },
  ],
};

ok("a number survives", readableValue(CALL.call_length) === "106");
ok("a timestamp survives", readableValue(CALL.call_start) === "2026-11-29T12:05:36");
ok(
  "a transcript becomes the conversation, not nothing",
  readableValue(CALL.Call_transcript) === "agent: Hello, thank you for calling Credovation.\nuser: I want to know how you provide co-working space solutions?",
  `got: ${JSON.stringify(readableValue(CALL.Call_transcript))}\n        the first version skipped anything that was not a scalar, which is exactly the field worth having`
);
ok("a plain list becomes lines", readableValue(["one", "two"]) === "one\ntwo");
ok("an object becomes its own fields", readableValue({ a: 1, b: "x" }) === "a: 1\nb: x");
ok("nothing is still nothing", readableValue(null) === undefined && readableValue("") === undefined && readableValue("   ") === undefined);
ok(
  "a very long value is capped",
  (readableValue("x".repeat(50_000)) || "").length <= 20_000,
  "a transcript should not be able to make one lead document enormous"
);

ok(
  "a declared key is found even if its case is different",
  /const want = String\(key\)\.toLowerCase\(\)/.test(intake),
  "Call_transcript against call_transcript is a typo that should not cost a support round trip"
);

/* the merge, which dropped all of them */
ok(
  "custom fields survive a merge onto an existing lead",
  /existing\.customFields = \{ \.\.\.\(existing\.customFields \|\| \{\}\), \.\.\.input\.customFields \}/.test(intake),
  "the merge filled the lead's own columns and never mentioned custom fields, so a repeat caller's summary went nowhere"
);
ok(
  "…and mongoose is told, because the field is Mixed",
  /markModified\("customFields"\)/.test(intake),
  "a Mixed field changed in place is not saved unless it is marked — it would look right in memory and never reach the database"
);

const leadsPage = readFileSync("src/app/app/leads/page.tsx", "utf8");
ok("a multi-line value keeps its lines on screen", /whitespace-pre-wrap/.test(leadsPage), "a transcript rendered as one wrapped line is unreadable");
ok("a long one can be opened and closed", /Show less/.test(leadsPage), "twenty turns of conversation must not push the rest of the lead off the screen");

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
