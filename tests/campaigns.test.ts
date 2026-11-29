/**
 * Campaign — the four things that would be serious if they were wrong.
 *
 * A campaign is the one feature in this platform that reaches thousands of people on one click. That
 * changes which mistakes matter:
 *
 *   1  **Who may fire one.** If sending rode on an existing permission, every role that already had
 *      something would quietly gain the ability to message a company's entire customer list.
 *   2  **Who it goes to.** A spreadsheet always has rows that are not numbers. Dropping them silently
 *      means a list that is short and nobody knows why — and the same number in two shapes becoming two
 *      messages to one person.
 *   3  **Whether it can send twice.** A worker that reads a recipient, sends, and then marks them has a
 *      window in which a second pass sends again. For a message that cost money and reached a customer,
 *      that is not a retry, it is a mistake they can see.
 *   4  **Whether the schedule is connected to anything.** A job in the registry with no case in the
 *      dispatcher is a schedule that runs and does nothing — the shape of bug this project keeps finding.
 *
 *   npx tsx tests/campaigns.test.ts
 */
import { readFileSync } from "fs";
import { normalisePhone, validPhone, parseRecipients, parsePasted } from "../shared/recipients";
import { COMPANY_MODULES } from "../shared/constants";
import { CRON_JOBS, S3_AREAS } from "../shared/platform";
import { assertCanReach } from "../server/routes/co/campaigns";

let fails = 0;
const ok = (name: string, cond: boolean, why = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !why ? "" : `\n        ${why}`}`);
};

/* ------------------------------------------------------------------ 1 · who may send --------------- */

const mod = COMPANY_MODULES.find((m) => m.key === "campaigns");
ok("the Campaign module exists", !!mod, "nothing appears in the menu without it");
ok("…with a tab each for WhatsApp and Phone", ["whatsapp", "phone"].every((k) => mod?.subs?.some((s) => s.key === k)));

const send = mod?.subs?.find((s) => s.key === "send");
ok("sending is its own sub-module", !!send, "drafting a campaign and firing it at everybody are not the same act");
ok(
  "…and it is strict, so no existing role gains it",
  send?.strict?.includes("update") === true,
  "a sub-module that is not strict is inherited from the module, which would hand this to every role that already had Campaign"
);

const routes = readFileSync("server/routes/co/campaigns.ts", "utf8");
const guarded = ["/campaigns/:id/send", "/campaigns/:id/schedule", "/campaigns/:id/resume", "/campaigns/:id/test"];
for (const path of guarded) {
  const i = routes.indexOf(`r.post("${path}"`);
  ok(`${path} exists`, i > 0);
  if (i > 0) ok(`${path} needs the send permission`, routes.slice(i, i + 160).includes("canSend"), "this route reaches a real person's phone");
}
ok(
  "the send permission is the strict one",
  /const canSend = can\("campaigns:send", "update"\)/.test(routes),
  "pointing it at the module key would make every Campaign role able to send"
);

/* ------------------------------------------------------------------ 2 · who it goes to ------------- */

ok("a number is kept as ten digits", normalisePhone("+91 98765 43210") === "9876543210", normalisePhone("+91 98765 43210"));
ok("…however it was written", ["09876543210", "91-9876543210", "98765 43210"].every((v) => normalisePhone(v) === "9876543210"));
ok("a landline is refused", !validPhone("03322334455"));
ok("a short number is refused", !validPhone("98765"));
ok("a mobile is accepted", validPhone("9830163683"));

const sheet = parseRecipients([
  { name: "Riya Sen", phone: "9876543210" },
  { name: "Header Row", phone: "Phone" },
  { name: "Dev", phone: "+91 98765 43210" }, // the same person, written differently
  { name: "No number", phone: "" },
  { name: "Landline", phone: "03322334455" },
  { name: "Meera", phone: "9830163683" },
]);
ok("two usable people come out of that sheet", sheet.ok.length === 2, sheet.ok.map((r) => r.phone).join(", "));
ok(
  "the same number written two ways is one person",
  sheet.ok.filter((r) => r.phone === "9876543210").length === 1,
  "otherwise one customer gets the message twice, which they can see"
);
ok(
  "every unusable row comes back with a reason",
  sheet.bad.length === 3 && sheet.bad.every((b) => !!b.why),
  `${JSON.stringify(sheet.bad)} — a short count that nobody can explain is worse than an error`
);
ok("a header row is reported, not silently skipped", sheet.bad.some((b) => b.phone === "Phone"));

const pasted = parsePasted("Riya Sen, 9876543210\n9830163683\n  \nnonsense");
ok("a pasted line keeps the name", pasted.ok[0]?.name === "Riya Sen" && pasted.ok[0]?.phone === "9876543210");
ok("a bare number works too", pasted.ok[1]?.phone === "9830163683");
ok("blank lines are not rows", pasted.ok.length + pasted.bad.length === 3);

ok(
  "the upload tells the person what it could not use",
  /rejected: parsed\.bad/.test(routes),
  "parsing them out and not returning them leaves the person with an unexplained count"
);
ok(
  "a whole upload of unusable rows is an error, not a shrug",
  /None of the \$\{rows\.length\} rows had a usable mobile number/.test(routes),
  "silently adding nobody looks identical to working"
);

/* ------------------------------------------------------------------ 3 · never twice ---------------- */

const worker = readFileSync("server/lib/campaigns.ts", "utf8");
ok(
  "a recipient is claimed before anything is sent to them",
  /findOneAndUpdate\(\s*\{ campaignId: campaign\._id, status: "pending",/.test(worker),
  "reading first and marking after leaves a window where a second pass sends the same message again"
);
ok(
  "…and claiming moves them out of pending in the same operation",
  /status: "skipped", \$inc: \{ attempts: 1 \}/.test(worker),
  "the claim has to be the write, or it is not a claim"
);
ok(
  "a campaign can only send while it is meant to",
  /if \(!\["scheduled", "sending"\]\.includes\(campaign\.status\)\)/.test(worker),
  "a paused campaign that keeps sending is the worst possible pause button"
);
ok(
  "WhatsApp goes through the webhook machinery, not a new sender",
  /dispatch\(/.test(worker) && !/fetch\(.*graph\.facebook/.test(worker),
  "a second way to send WhatsApp is a second place for a message to go missing, with its own retries and its own log to keep working"
);

const unique = readFileSync("server/models/index.ts", "utf8");
ok(
  "the same person cannot be on one campaign twice",
  /CampaignRecipientSchema\.index\(\{ campaignId: 1, phone: 1 \}, \{ unique: true \}\)/.test(unique),
  "the parser dedupes one upload; this is what stops two uploads doing it"
);

/* ------------------------------------------------------------------ 4 · the schedule runs ---------- */

const job = CRON_JOBS.find((j) => j.key === "campaigns");
ok("there is a job that sends scheduled campaigns", !!job);
ok("…and it runs per company", job?.perCompany === true, "campaigns live in each company's own database");
ok(
  "…and the dispatcher actually handles it",
  /case "campaigns": \{/.test(readFileSync("server/lib/cronjobs.ts", "utf8")),
  "a job in the registry with no case is a schedule that fires and does nothing — it even reports success"
);
ok("attachments have somewhere to live", "campaign" in S3_AREAS);

/* ------------------------------------------------------------------ nothing private leaks ---------- */

ok(
  "the API key never leaves the server",
  !/keyEnc: c\.api\.keyEnc/.test(routes) && /hasKey: !!c\.api\.keyEnc/.test(routes),
  "the page needs to know whether a key is set, and nothing more"
);
ok("the key is stored encrypted", /keyEnc: b\.api\.key === undefined \? a\.keyEnc : .*encrypt\(String\(b\.api\.key\)\.trim\(\)\)/.test(routes));
ok(
  "clearing the box removes the key, and leaving it alone keeps it",
  /keyEnc: b\.api\.key === undefined \? a\.keyEnc/.test(routes) && /!String\(b\.api\.key\)\.trim\(\) \? undefined/.test(routes),
  "the usual bug here is that saving any other field wipes the key, because an untouched box posts empty"
);

/* ------------------------------------------------------------------ the page itself ---------------- */

const page = readFileSync("src/app/app/campaigns/page.tsx", "utf8");
ok("the page has both tabs", /key: "whatsapp", label: "WhatsApp"/.test(page) && /key: "phone", label: "Phone"/.test(page));
ok("a webhook can be added without leaving the screen", /Add webhook/.test(page) && /campaigns\/webhooks/.test(page), "asked for directly");
ok("recipients can be pasted and uploaded", /recipients\/upload/.test(page) && /Type or paste numbers/.test(page));
ok("there is a way to send one test first", /Send the test/.test(page));
ok(
  "the page says plainly what it cannot promise about attachments",
  /depends on that webhook/.test(page),
  "the platform hands over a URL; whether a provider sends a picture is the provider's template, and claiming otherwise would be a lie on screen"
);

/* ------------------------------------------------- Sarvam's outbound request ----------------------- */

const worker2 = readFileSync("server/lib/campaigns.ts", "utf8");
const sarvamFn = worker2.slice(worker2.indexOf("function sarvamRequest"), worker2.indexOf("/** One phone recipient"));

ok("the address is built from the org and workspace, not typed", /orgs\/\$\{encodeURIComponent\(a\.orgId\)\}\/workspaces\/\$\{encodeURIComponent\(a\.workspaceId\)\}\/outbounds/.test(sarvamFn));
ok("the key goes in the header Sarvam expects", /"X-API-Key": key/.test(worker2), "x-api-key in any other spelling is a 401 nobody can see from here");
for (const field of ["app_id", "app_version", "app_type", "connection_id", "agent_phone_number", "agent_variables", "user_phone_number", "webhook_config"])
  ok(`the request carries ${field}`, sarvamFn.includes(field), "every field in their documented request has to be there or the call is refused");
for (const v of ["Call_transcript", "call_length", "call_start", "callback_outcome", "caller_phone", "lead_name", "lead_requirement", "summary", "user_name", "apikey"])
  ok(`agent variable ${v} is sent`, sarvamFn.includes(v), "Sarvam expects the keys to exist even when the agent fills them in during the call");
ok(
  "the number is sent in international form",
  /user_phone_number: `\+91\$\{rec\.phone\}`/.test(sarvamFn),
  "recipients are stored as ten digits; the API wants +91"
);
ok("the result comes back with the recipient and the campaign on it", /metadata: \{ lead_id: String\(rec\._id\), campaign_id: String\(campaign\._id\) \}/.test(sarvamFn));
ok(
  "a missing Sarvam field is refused before anybody is called",
  /Sarvam needs the \$\{miss\.join\(", "\)\} before this can call anybody/.test(routes),
  "finding out halfway through a list is the expensive way to learn the app id was blank"
);
ok(
  "the generic provider still works exactly as it did",
  /if \(!a\.url\) return \{ ok: false, error: "No API address is set on this campaign" \}/.test(worker2) && /provider: \{ type: String, enum: \["generic", "sarvam"\], default: "generic" \}/.test(readFileSync("server/models/index.ts", "utf8")),
  "v1.19.0's plain HTTP call is the default and is not replaced"
);

const page2 = readFileSync("src/app/app/campaigns/page.tsx", "utf8");
ok("the webhook can be pointed at a connector in one click", /campaigns\/intake-urls/.test(page2), "typing an intake address by hand is the step people get wrong");

/* ------------------------------------- one readiness check, for every way of reaching somebody ----- */

/**
 * Run for real rather than grepped, because the bug was not a missing line — it was a second copy of
 * this judgement that never learned about a provider added later.
 */

const threw = (c: any) => {
  try {
    assertCanReach(c);
    return null;
  } catch (e: any) {
    return String(e?.message || e);
  }
};

const SARVAM_OK = {
  kind: "phone",
  api: { provider: "sarvam", orgId: "org", workspaceId: "ws", appId: "Conversatio-1", connectionId: "conn", agentPhoneNumber: "+918064265252", keyEnc: "enc" },
};
ok(
  "a complete Sarvam campaign is ready, with no API address anywhere",
  threw(SARVAM_OK) === null,
  `${threw(SARVAM_OK)} — Sarvam builds its address from the org and workspace, so there is no url to fill in and asking for one is the bug`
);
ok("…and Test accepts it too", /assertCanReach\(c\);/.test(routes.slice(routes.indexOf('r.post("/campaigns/:id/test"'))), "Test kept its own shorter copy, which is how this happened");
ok("a missing Sarvam field is still named", (threw({ ...SARVAM_OK, api: { ...SARVAM_OK.api, appId: "" } }) || "").includes("app id"));
ok("a missing Sarvam key is still named", (threw({ ...SARVAM_OK, api: { ...SARVAM_OK.api, keyEnc: "" } }) || "").includes("API key"));
ok("a generic campaign still needs its address", (threw({ kind: "phone", api: { provider: "generic" } }) || "").includes("API address"));
ok("…and is happy once it has one", threw({ kind: "phone", api: { provider: "generic", url: "https://x/y" } }) === null);
ok("a campaign with no provider set behaves as generic, as before", (threw({ kind: "phone", api: {} }) || "").includes("API address"));
ok("WhatsApp still needs a webhook", (threw({ kind: "whatsapp" }) || "").includes("webhook"));
ok("…and something to say", (threw({ kind: "whatsapp", webhookId: "w" }) || "").includes("Write the message"));
ok("…and is ready with both", threw({ kind: "whatsapp", webhookId: "w", text: "hello" }) === null);

ok(
  "only one place decides whether a campaign can reach anybody",
  (routes.match(/Add the API address/g) || []).length === 1,
  "two copies of this judgement is exactly how Test came to disagree with Send"
);
ok(
  "sending additionally needs a list, and a test does not",
  /function assertReady\(c: any\) \{\s*if \(!c\.counts\?\.total\) throw badRequest\("Add some recipients first"\);\s*assertCanReach\(c\);/.test(routes),
  "a test brings its own number, so it must not demand recipients"
);

/* ============================================================ a test sends to one number ============ */

/**
 * **What a test must not do.**
 *
 * The Test button used to flip the campaign to `sending` and call `runCampaign` — the real worker. The
 * worker then found no pending recipients, marked the campaign **done**, and the screen said "This
 * campaign has finished, so it can no longer be changed" on a campaign that had never been sent. That was
 * the visible half. The invisible half is that the worker claims *any* pending recipient, so on a campaign
 * with a list loaded, pressing Test would have spent its budget dialling real people.
 *
 * So these are checks about what the test path does **not** touch, which is most of what matters here.
 */
/** Exactly this route and not a character of the next one — a fixed-size window silently reads its neighbour. */
const routeBody = (start: string) => {
  const from = routes.indexOf(start);
  if (from < 0) return "";
  const next = routes.slice(from + start.length).search(/\nr\.(get|post|put|patch|delete)\(/);
  return next < 0 ? routes.slice(from) : routes.slice(from, from + start.length + next);
};
const testRoute = routeBody('r.post("/campaigns/:id/test"');
ok("the test route was actually found and bounded", testRoute.length > 300 && testRoute.length < 2000, `${testRoute.length} characters`);

ok("a test does not run the campaign worker", !/runCampaign\(/.test(testRoute), "runCampaign sends to the whole pending list and finishes the campaign");
ok("a test sends through sendTest instead", /await sendTest\(c, rec\)/.test(testRoute));
ok(
  "a test never changes the campaign's status",
  /* (?<![a-z]) because "c.set(" is a substring of "rec.set(", which the test legitimately does use */
  !/(?<![a-z])c\.set\(/.test(testRoute) && !/status: "sending"/.test(testRoute),
  "this is what marked the campaign done and locked the screen"
);
ok("a test does not save the campaign at all", !/(?<![a-z])c\.save\(\)/.test(testRoute), "nothing about the campaign changes because one number was tried");
ok("the row a test writes is marked as a test", /isTest: true/.test(testRoute));
ok(
  "a test refuses to overwrite somebody already on the list",
  /existing && !existing\.isTest/.test(testRoute),
  "otherwise testing on a number that is also a recipient rewrites their row and they never get the campaign"
);

ok(
  "the worker never claims a test row",
  /\{ campaignId: campaign\._id, status: "pending", isTest: \{ \$ne: true \} \}/.test(worker),
  "a test row left pending would be dialled again by the next scheduled pass"
);
ok(
  "test rows are not counted as what the campaign sent",
  /const real = \{ campaignId: campaign\._id, isTest: \{ \$ne: true \} \}/.test(worker),
  "a test would otherwise show up in the campaign's sent or failed totals"
);
ok(
  "…nor as recipients",
  (routes.match(/counts\.total = await CampaignRecipient\.countDocuments\(\{ campaignId: c\._id, isTest: \{ \$ne: true \} \}\)/g) || []).length === 2,
  "counts.total is what 'Add some recipients first' trusts, so a lone test row must not satisfy it"
);
ok("sendTest exists and is exported for exactly this", /export async function sendTest\(/.test(worker));
ok(
  "a WhatsApp test with a deleted webhook is refused, not crashed into dispatch",
  /if \(!hook\) return \{ ok: false, error: "The WhatsApp webhook this campaign uses no longer exists" \}/.test(worker)
);

/* ============================================================ the key, and what a refusal says ====== */

ok(
  "the API key is trimmed before it is stored",
  /encrypt\(String\(b\.api\.key\)\.trim\(\)\)/.test(routes),
  "every other field here is trimmed; a pasted key carrying a newline reaches the provider as a wrong key"
);
ok(
  "…and a key of nothing but whitespace clears it rather than storing a blank",
  /!String\(b\.api\.key\)\.trim\(\) \? undefined/.test(routes)
);

const err = worker.slice(worker.indexOf("function sarvamError"), worker.indexOf("async function sendPhone"));
ok("a refusal is turned into something actionable", /function sarvamError\(status: number/.test(worker));
ok("401 and 403 are explained together", /status === 401 \|\| status === 403/.test(err));
ok("…and the explanation says the key is scoped to one workspace", /\*\*workspace\*\* key for workspace/.test(err));
ok("…and names the workspace and organisation actually used", /a\.workspaceId \|\| "\(not set\)"/.test(err) && /a\.orgId \|\| "\(not set\)"/.test(err));
ok("…and gives enough of the key to compare without printing it", /key\.length/.test(err) && /key\.slice\(-4\)/.test(err));
ok("the key itself is never put in an error", !/\$\{key\}/.test(err), "a secret in a failure message ends up in logs and on screens");
ok("404 points at the organisation and workspace ids", /status === 404/.test(err) && /no such organisation or workspace/.test(err));
ok("422 points at the app and connection ids", /status === 422/.test(err) && /app id, app version or connection id/.test(err));
ok("Sarvam's own words are repeated rather than replaced", /It said: \$\{said\}/.test(err));

ok(
  "a failure is shown in full, not cut off mid-word",
  !/p\.error\.slice\(0, 48\)/.test(page) && /whitespace-pre-wrap break-words/.test(page),
  "the first report of this bug read `HTTP 401 · {\"error\":{\"message\":\"(401) Unauthoriz` — truncated exactly where it became useful"
);
ok("a test row is labelled as one in the list", /p\.isTest &&/.test(page));

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
