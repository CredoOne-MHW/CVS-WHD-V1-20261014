/**
 * The mobile Leads screen, the ticket screen's write path, and the update prompt.
 *
 * Three features shipped together in v1.23.0, and the thread running through all of them is the same:
 * **the phone must not be able to ask for something the server will refuse, and must not hide something
 * the server allows.** Permission checks live on the server; this screen mirrors them, and a mirror that
 * drifts is worse than no mirror because it looks authoritative.
 *
 * The sharpest check here is the copied constants. `mobile/` is built in its own repository and
 * `shared/` does not travel with it, so the lead statuses had to be duplicated. A duplicated list is a
 * guaranteed future bug unless something compares them, so something does.
 *
 *   npx tsx tests/mobile-leads.test.ts
 */
import { readFileSync } from "fs";

let fails = 0;
const ok = (name: string, cond: boolean, why = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !why ? "" : `\n        ${why}`}`);
};

const leads = readFileSync("mobile/src/screens/Leads.tsx", "utf8");
const tickets = readFileSync("mobile/src/screens/Tickets.tsx", "utf8");
const update = readFileSync("mobile/src/components/UpdateBar.tsx", "utf8");
const app = readFileSync("mobile/src/App.tsx", "utf8");
const drawer = readFileSync("mobile/src/components/AppDrawer.tsx", "utf8");
const home = readFileSync("server/routes/co/home.ts", "utf8");
const index = readFileSync("server/routes/co/index.ts", "utf8");

/* ============================================================ one list, not two ===================== */

/**
 * **v1.23.0 copied the lead statuses into the app and tested that the copy matched. v1.23.1 deletes the
 * copy.**
 *
 * The copy was there because `mobile/` builds in its own repository without `shared/`, and the test
 * compared the two lists character-for-character so they could not drift. That guard worked, and it was
 * still the wrong shape: two lists that are forced to agree are two lists, and the app could not show a
 * status the CRM had until somebody rebuilt and reinstalled it. `GET /co/leads/meta` already serves the
 * list the server validates against, behind the permission this screen already needs.
 *
 * So these checks are the inverse of the ones they replace: that no list is written into the app at all,
 * and that it is asked for.
 */
/**
 * Comments stripped first. The explanation of why no status name is written here contains status names,
 * and in v1.22.1 exactly this shape of check passed by matching its own doc comment. A check that reads
 * prose instead of code is not a check.
 */
const codeOnly = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const leadCode = codeOnly(leads);
const STATUS_NAMES = ["Contact Attempted", "Requirement Identified", "Price / Package Shared", "Converted / Service Initiated", "Follow-ups needed"];
ok(
  "no lead status is written into the app",
  !STATUS_NAMES.some((n) => leadCode.includes(`"${n}"`)),
  "a list in the app is a list that can disagree with the CRM, however carefully it was copied"
);
ok(
  "no lost reason is written into the app either",
  !["Price too high", "Duplicate inquiry", "Home collection unavailable"].some((n) => leadCode.includes(`"${n}"`))
);
ok(
  "…and not even which status means lost",
  !leadCode.includes('"Lost / Not Converted"'),
  "knowing the list is not enough: hardcoding which status demands a reason copies the rule instead of the list"
);
ok("the list is asked for", /api\("\/co\/leads\/meta"\)/.test(leads));
ok("…and the server answers with every part the app needs", /statuses: LEAD_STATUSES, lostReasons: LOST_REASONS, lostStatus: LOST_STATUS, wonStatus: WON_STATUS/.test(index));
ok(
  "…behind a permission this screen already holds",
  /r\.get\("\/leads\/meta", can\("leads", "read"\)/.test(index),
  "a list that needed a second permission would be a new way for the screen to come up empty"
);

ok(
  "it is cached, so the chips are not waiting on a network round trip",
  /AsyncStorage\.setItem\(META_CACHE/.test(leads) && /AsyncStorage\.getItem\(META_CACHE\)/.test(leads),
  "a list that changes about once a year should not cost a spinner on every open"
);
ok("…and the cache is read before the request is made", leads.indexOf("AsyncStorage.getItem(META_CACHE)") < leads.indexOf('api("/co/leads/meta")'));
ok(
  "an unreachable platform keeps the cached list rather than blanking it",
  /keep whatever the cache gave/.test(leads) && /if \(!alive \|\| !Array\.isArray\(r\?\.statuses\) \|\| !r\.statuses\.length\) return;/.test(leads)
);
ok("an empty list says so rather than showing nothing", /The status list is still loading from the CRM/.test(leads));
ok(
  "even the colours are keyed on what the server says, not on a status name",
  /st === meta\.lostStatus \? "#b3261e" : st === meta\.wonStatus/.test(leads),
  "a colour keyed on a written-out status name mis-colours silently the moment that status is renamed"
);
ok("nothing in the app imports from shared/", !/from "@shared\/|from "\.\.\/\.\.\/\.\.\/shared/.test(leads + tickets + update + app), "that path does not exist in the build repository");

/* ============================================================ leads: what may be done =============== */

ok("the screen exists and is on the drawer", /function Leads\(/.test(leads) && /can\("leads"\) && <Drawer\.Screen name="Leads">/.test(app));
ok("…with an icon of its own rather than the fallback", /Leads: \["funnel-outline", "funnel"\]/.test(drawer));

ok("status is saved through the platform's own lead route", /`\/co\/leads\/\$\{lead\._id\}`,\s*\{\s*method: "PUT"/.test(leads));
ok("a WhatsApp message goes through a webhook chosen from the CRM", /`\/co\/leads\/\$\{lead\._id\}\/reminder`, \{ method: "POST", body: \{ message: msg\.trim\(\), webhookId: hookId \} \}/.test(leads));
ok(
  "an alert goes through the company's own event, with no webhook",
  /body: \{ message: msg\.trim\(\) \}/.test(leads),
  "omitting webhookId is what routes it to lead_reminder — sending an empty one would be a 404"
);
ok("the webhooks offered are the company's active ones", /\/co\/webhooks\?limit=50/.test(leads) && /\.filter\(\(h: any\) => h\.active\)/.test(leads));
ok("calling uses the dialler rather than an endpoint", /Linking\.openURL\(`tel:\$\{phone\}`\)/.test(leads));

ok(
  "writing is offered only to somebody who may write",
  /const mayUpdate = !!perms\?\.update/.test(leads) && /disabled=\{!mayUpdate\}/.test(leads),
  "the server refuses anyway; a screen that offers it and is refused teaches people the app is broken"
);
ok("…and says so rather than silently hiding everything", /Changing the status or sending a message needs the Leads update permission/.test(leads));
ok("calling is not gated on that permission", /disabled=\{!phone\}/.test(leads), "reading a lead's number and ringing it needs no write permission");

ok(
  "Lost demands a reason before it is sent",
  /if \(isLost && !lostReason\) throw new Error/.test(leads) && /if \(isLost && lostReason === "Other" && !lostOther\.trim\(\)\) throw new Error/.test(leads),
  "the server rejects Lost without a reason, so asking first saves a round trip and an opaque error"
);
ok("a lead with no number cannot be called or messaged", /\[s\.action, !phone && s\.actionOff\]/.test(leads));

/* ============================================================ tickets: a screen, and writing ======== */

ok(
  "the ticket detail is a stack screen, not a modal over the navigator",
  /<Stack\.Screen name="TicketDetail"/.test(tickets) && !/<Modal visible animationType="slide" onRequestClose=\{onClose\}>/.test(tickets),
  "a modal sits above the navigator, which is why the header and the hamburger disappeared"
);
ok("…reached by navigating rather than by setting state", /stack\.navigate\("TicketDetail", \{ id: String\(t\._id\), ticketNo: t\.ticketNo \}\)/.test(tickets));
ok("…and the list refreshes when you come back to it", /addListener\?\.\("focus", load\)/.test(tickets), "otherwise a ticket just updated still shows its old status");

ok("staff set the status through the staff route", /`\/co\/clients-tickets\/\$\{id\}`, \{ method: "PATCH"/.test(tickets));
ok("a customer comments through their own route", /`\/co\/my-tickets\/\$\{id\}\/comment`, \{ method: "POST"/.test(tickets));
ok(
  "the status control is shown only to somebody who may change it",
  /const canSetStatus = !isCustomer && !!\(me\?\.perms\?\.\["clients:tickets"\]\?\.update/.test(tickets),
  "a customer who could set Resolved on their own ticket would be a worse bug than the one this fixes"
);
ok("a comment is not drawn as a status change", /hst\.from && hst\.from !== hst\.to \?/.test(tickets), '"Open → Open" on every comment reads as a bug');

const commentRoute = home.slice(home.indexOf('r.post("/my-tickets/:id/comment"'));
ok("the customer route exists", commentRoute.length > 200);
ok("…scoped to the signed-in client, not to a permission", /const client = await myClient\(req\);/.test(commentRoute) && /clientId: client\._id/.test(commentRoute));
ok("…and cannot change the status", /from: t\.status, to: t\.status/.test(commentRoute), "it records the status already on the ticket, so there is no path from here to Resolved");
ok("…and is refused on a closed ticket", /This ticket is closed\. Raise a new one/.test(commentRoute));
ok("…and is logged", /res\.locals\.action = "Comment on support ticket"/.test(commentRoute));

/* ============================================================ the update prompt ===================== */

ok("it is a popup, not a bar", /<Modal visible transparent animationType="fade"/.test(update));
ok("Later exists", /onPress=\{\(\) => setLater\(true\)\}/.test(update));
ok(
  "…and lasts until the app is next opened, not for ever",
  /setLater\(false\);\s*\n\s*check\(\);/.test(update),
  "the whole point of the change is that one tap can no longer silence an update permanently"
);
ok(
  "the old permanent dismissal is removed, not just unused",
  !/setItem\(DISMISSED/.test(update) && /AsyncStorage\.removeItem\(LEGACY_DISMISSED\)/.test(update),
  "a version silenced under the old bar would otherwise stay silenced under the new popup"
);
ok("a version already installed stops the asking", /setLatest\(null\);/.test(update));
ok("an unreachable platform is not a reason to interrupt anybody", /\/\* no answer is not news \*\//.test(update));
ok("versions are still compared piece by piece", /function isNewer/.test(update), "1.0.0.9 must not be newer than 1.0.0.16");

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
