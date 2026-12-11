# Regression checklist

Every bug that has cost a release, and what now stops it coming back.

**This is not a list to read and nod at.** Each line names the check that fails if the bug returns. Run
`npm run preflight` before every release — it runs all of them and prints this list with the result.

A fix without a check on this list is not finished. If something breaks that is not here, it goes here in
the same release that fixes it.

---

## The rule that produced most of this list

> **The release ships as two halves, deployed separately.** Platform code goes to Vercel; `mobile/` and
> `.github/` go to the build repository. Four separate failures came from those two halves disagreeing.

Guarded by revision markers (`WORKFLOW_REVISION` / `MOBILE_REVISION` against the markers in the files),
checked by `test:workflow`. Mobile App Release shows the repository as "behind" until it is pushed.

---

## Build pipeline

| # | What went wrong | Release | What stops it now | Check |
|---|---|---|---|---|
| 1 | Workflow was not valid YAML — an inline Python heredoc de-indented below its block scalar, so GitHub rejected the whole file | 1.5.0–1.8.x | Scripts live in `.github/scripts/*.mjs`, never inline; the YAML is parsed in the test | `test:workflow` |
| 2 | Python used at all, against the stated stack | 1.8.x | Both build scripts are `.mjs`; no `python` anywhere in the workflow | `test:workflow` |
| 3 | `readyToBuild()` called with no arguments — panel showed green, build was refused | 1.8.x | The secret is resolved first, then passed in | `test:gate` |
| 4 | "0 builds started" — bulk build was a guaranteed no-op with 0 eligible companies | 1.8.x | Refuses with a sentence saying why, not a count | `test:errors` |
| 5 | `GITHUB_BUILD_WORKFLOW` pointed at `build-desktop.yml`, copied from another project | 1.8.x | The workflow name is a constant, not an env var | `test:workflow` |
| 6 | `setup-node` cache failed — no lockfile | 1.8.x | `mobile/package-lock.json` committed; cache step is conditional | `test:workflow` |
| 7 | `ENOENT ./assets/icon.png` — `mobile/assets/` was empty | 1.8.x | `brand.mjs` checks every image `app.json` names and says which is missing | `test:gate` |
| 8 | `spawn keytool ENOENT` — Vercel has no JDK | 1.8.x | Keystores are generated with `node-forge`, no JDK needed | `test:signing` |
| 9 | Keystore had separate store/key passwords and a meaningless fingerprint | 1.8.x | One password for both; fingerprint read from the certificate | `test:signing` |
| 10 | `Unable to resolve module @react-native-community/netinfo` — pulled in by `pusher-js` but declared nowhere | 1.8.12 | Declared in `mobile/package.json`; Metro bundles the app exactly as Gradle does | `verify:bundle` |
| 11 | `s3:///CVS/...` — empty bucket in the upload address | 1.8.x | The platform sends a full `s3://bucket/path`; shell parsing tested | `test:workflow` |
| 12 | `NoCredentialsError` — the runner had no AWS credentials of its own | 1.8.x | First step fails fast naming the missing secrets; the panel can push them | `test:workflow` |
| 13 | `404 · Company not found` — a sub-router mounted under `/:id` without `mergeParams` | 1.8.16 | Every router mounted under a parameter is scanned for it | `test:routes` |
| 14 | Shared code placed in `shared/` broke the app build — the build repo only receives `mobile/` and `.github/` | 1.11.0 | Caught by bundling the app the way Gradle does | `verify:bundle` |
| 15 | `Could not get unknown property 'MYAPP_UPLOAD_STORE_FILE'` — properties appended with `>>` to a file with no trailing newline | 1.11.1 | Properties are read-modify-written by a script that verifies them afterwards | `test:gradle` |
| 16 | `expo-modules-core:compileReleaseKotlin FAILED` — compiled against API 35, which Expo 51 cannot do | 1.11.2 | The ceiling per Expo release is recorded; a level above it fails in seconds, not minutes | `test:builds` |

## Errors and the interface

| # | What went wrong | Release | What stops it now | Check |
|---|---|---|---|---|
| 17 | Mobile App tab spun for ever — a `.then()` with no `.catch()` | 1.7.0 | Error state and retry on the tab; silent-failure screens audited | manual |
| 18 | "Internal server error (ref …)" — `startBuild` threw past a route with no `.catch` | 1.8.x | Every build route turns the real message into a 400 | `test:errors` |
| 19 | Unhandled rejections carrying a `.status` were swallowed, so nothing appeared | 1.8.14 | They raise a toast through `toastFromAnywhere` | manual |
| 20 | Multer and AWS refusals surfaced as 500s | 1.8.x | `known()` maps them to readable 400/502s | `test:errors` |
| 21 | "Exceeded File Size" wording had to be exact | 1.10.0 | The phrase itself is asserted | `test:errors` |
| 22 | All four app dashboard tiles read a payload shape that never existed — three showed `0`, one showed `[object Object]` | 1.9.0 | Tiles read the real shape through a `num()` guard | manual |
| 23 | "Add user" was permanently disabled for anyone with Users but not Roles permission | 1.9.0 | A narrower endpoint returns role names under the Users permission | manual |
| 24 | Ticks on sent messages could never change — catch-up only fetches *newer* messages | 1.11.0 | Read receipts arrive over the live channel, with a polling fallback that merges read counts | `test:chat` |
| 25 | Arriving messages scrolled the view away from what you were reading | 1.11.0 | Only follows when already at the newest message | manual |
| 26 | The polling note rendered underneath the floating buttons, half-hidden | 1.12.0 | Moved to the top of the screen as its own strip | manual |
| 27 | Journey had its own scroll inside a drawer that already scrolled — two scrollbars, entries cut off | 1.12.0 | No nested scroll; the drawer scrolls once | manual |

## Tenancy and privacy

| # | What went wrong | Release | What stops it now | Check |
|---|---|---|---|---|
| 28 | Chat exposes names and roles only — never a phone number or e-mail | — | `publicMember()` is the only shape that leaves the server | manual |
| 29 | Attachments must not be reachable without membership | 1.9.0 | Membership re-checked at read time; links expire in five minutes | manual |
| 30 | A customer must never see another customer's tickets | 1.12.0 | Customer endpoints scope by the client on the sign-in, never by a permission | `test:tenancy` |
| 31 | Registering a phone for notifications needed Chats permission, so customers and chat-less roles could never receive anything | 1.13.0 | Registering a device needs only a valid session | `test:push` |
| 32 | A build with no Expo project id or Firebase config produces an app that silently receives nothing | 1.13.0 | The build warns loudly for each, and Super Admin shows how many phones are registered | `test:push` |
| 33 | A customer could find every other customer of the same company in chat search — and reach them, since the member id travels in the request | 1.14.0 | The directory is filtered for a customer, and all three routes that build a member list refuse one; the number of User reads in `chat.ts` is asserted so a fourth cannot appear unnoticed | `test:tenancy` |
| 34 | The client and lead search was reachable by a customer whose role happened to include Users | 1.14.0 | It refuses a customer sign-in outright, before the permission is consulted | `test:tenancy` |

## The app's own interface

| # | What went wrong | Release | What stops it now | Check |
|---|---|---|---|---|
| 35 | The drawer was the library's stock panel and took 78–82% of a narrow screen, leaving nothing of the app beside it — it read as a web page's menu, not an app | 1.15.0 | The width is a proportion with a ceiling, asserted never wider than the default it replaced and never past 70% on any device | `test:drawer` |
| 36 | A custom drawer that lists its own items leaves a newly added screen unreachable, and an icon name not in the font renders as a blank box — both silent | 1.15.0 | Items are derived from the navigator's routes with an icon fallback, and every glyph name is checked against the font file | `test:drawer` |
| 37 | A hook added below an early return crashes only on the move from loading to signed-in, never on first paint | 1.15.0 | The width hook's position is asserted to be above the first early return — **superseded by row 44**, which scans every component instead of this one file | `test:drawer` |

## Things that were written into the code and are now read from a record

| # | What would go wrong | Release | What stops it now | Check |
|---|---|---|---|---|
| 38 | Every printed QR code points at a form that has never been edited — if "nothing saved" stops meaning "exactly as it was", every leaflet already in circulation now leads somewhere different | 1.16.0 | The untouched form is asserted field by field against the wording of the page it replaced, including the four keys that fill the lead's columns and which two are required | `test:forms` |
| 39 | A question is added to a form, a visitor answers it, and `mapFields` drops the answer — nothing fails and nothing is logged | 1.16.0 | Answers to added fields are carried onto the lead as custom fields, and only for keys the saved form declares | `test:forms` |
| 40 | A built-in field is re-keyed or switched off, so the form still looks right while the lead's phone or name column stops filling | 1.16.0 | Core keys and types are fixed; name and phone can be neither renamed, switched off nor made optional | `test:forms` |
| 41 | The form's rules are enforced only in the browser, while the endpoint that receives them is public | 1.16.0 | The server validates against the same shared spec — but only for browser posts to a connector that has one, so REST and webhook callers are untouched | `test:forms` |
| 42 | The app cannot import `shared/`, so the sign-in sentence exists twice and the two copies drift | 1.16.0 | The app's copy is asserted word for word against the server's, and the app is asserted not to import from `shared/` | `test:forms` |
| 43 | A brand image kind is accepted by the upload route and 404s when it is read back, because each route had its own list | 1.16.0 | One list, read by the upload route, the public route and the Super Admin screen | `test:forms` |
| 73 | An ordering check written as `indexOf(a) < indexOf(b)`. `indexOf` answers -1 for a string that is not there, so **deleting** the thing being ordered makes the check pass | 1.24.0 | The enrich route's credit write is asserted to exist before its position is compared | `test:apollo` |
| 72 | A per-record cost spent before it is counted, or counted after the call it paid for. A crash between the two spends a credit the cap never hears about | 1.24.0 | The daily count is asserted to be written before the enrichment call, and the pull is asserted to save its spend even when it ends on an error | `test:apollo` |
| 71 | Runner-owned bookkeeping kept inside a config object the form replaces wholesale. Saving the form at noon would zero the morning's Apollo spend, and a daily cap that resets on edit is not a cap | 1.24.0 | The update is asserted to carry `spend` and `page` across every edit, and the browser is asserted to be unable to post either | `test:apollo` |
| 70 | A vendor endpoint that looks like it returns contact details and does not. Apollo's people search returns obfuscated names and no email at any price; only the per-credit enrichment does | 1.24.0 | The pull is asserted to enrich rather than trust the search, to skip people the search says have no email, and to check the cap before each paid call rather than after a page of a hundred | `test:apollo` |
| 69 | A list the server owns, kept as a second copy in a client. Forcing the copies to match stops them drifting but leaves two lists, so a status added in the CRM still cannot be used until the app is rebuilt and reinstalled | 1.23.1 | The app is asserted to contain no status name, no lost reason and not even which status means lost — comments stripped first — and to read all of it from `/co/leads/meta` | `test:mobile-leads` |
| 68 | One tap silencing an update for ever. A per-version dismissal meant a phone could sit on an old build indefinitely, and a fleet ends up spread across versions with nobody able to say who is on what | 1.23.0 | Later is asserted to reset when the app returns to the foreground, and the old permanent-dismissal key is asserted to be deleted rather than merely unused | `test:mobile-leads` |
| 67 | A write offered on a screen that the server will refuse, or a write the server allows being hidden. The phone mirrors permissions it does not own | 1.23.0 | Lead writes are asserted to be gated on `leads:update` while calling is not; the ticket status control is asserted to be staff-only and the customer route asserted to be incapable of changing status | `test:mobile-leads` |
| 66 | A detail view opened as a full-screen `Modal`, which sits above the navigator and takes the app header with it — no hamburger, no back arrow, nothing to say where you are | 1.23.0 | The ticket detail is asserted to be a stack screen reached by navigating, and asserted not to be a modal | `test:mobile-leads` |
| 65 | A vendor capability left unsent because the field for it existed only on another provider: Sarvam accepts `initial_language_name`, and the Language box was on the generic provider only, so an agent could open in the wrong language with no way to say otherwise | 1.22.1 | The thirteen languages are defined once in `shared/sarvam.ts` and asserted against Sarvam's schema; the override is asserted to be sent when set and omitted when not | `test:campaigns` |
| 64 | **A `<select>` bound to a value that matches none of its options displays the first option instead.** The version dropdown read v11 while the request carried the saved 8 — a wrong call placed by a correct-looking screen | 1.22.1 | The saved value is asserted to always be present as an option, an empty option is asserted to exist so "none" shows as none, and a value absent from the workspace is asserted to be warned about | `test:campaigns` |
| 63 | An identifier a person has to transcribe by hand — `Conversatio-000a81e0-f073` — where the vendor's own console offers a name and a version. One wrong character surfaces as a refusal on a different screen, long after the typing | 1.22.0 | The agent is chosen from the workspace's deployments, and picking one is asserted to write the very fields that are sent, rather than to its own state; the typed fields are asserted to remain | `test:campaigns` |
| 62 | A guard written from a vendor's example request rather than from the system's behaviour. Ten checks asserted that each name in Sarvam's example `agent_variables` appears in the built request — holding the bug in place and failing the moment the real fix landed | 1.21.0 | The check now asserts the property that survives: no variable name is written into the code at all, and the per-name behaviour is asserted against the builder with configuration passed in | `test:campaigns` |
| 61 | Values copied out of a vendor's example request treated as a fixed list. Every Sarvam app declares its own agent variables, and sending one it has not declared fails the entire call with HTTP 422 — there is no documented endpoint that returns them, so they cannot be discovered | 1.21.0 | The request is asserted to carry no hardcoded variable name, an unconfigured campaign to send none rather than guess, names to be matched literally, and the 422 to be turned into the list of names to remove | `test:campaigns` |
| 60 | A failure is truncated where it is displayed, so the part that says what to do is the part cut off. `HTTP 401 · {"error":{"message":"(401) Unauthoriz` was the whole of what a user could see, with the rest reachable only by hovering — which is nothing on a touchscreen | 1.20.2 | The recipients table is asserted not to slice the error and to wrap it instead | `test:campaigns` |
| 59 | A pasted secret is stored exactly as pasted, including the trailing newline a copy out of a console or a chat carries. It is invisible in a password box and reaches the provider inside the header, which answers 401 as though the key were wrong | 1.20.2 | The campaign API key is asserted to be trimmed before encryption, and whitespace-only is asserted to clear it rather than store a blank | `test:campaigns` |
| 58 | **Test on one number ran the whole campaign.** It flipped the campaign to `sending` and called the real worker, which marked it `done` — "this campaign has finished" on a campaign never sent — and, on a campaign with a list loaded, would have spent its budget dialling real recipients | 1.20.2 | The test route is asserted to call `sendTest` and never `runCampaign`, never to set campaign status and never to save the campaign; the worker is asserted to skip `isTest` rows and to exclude them from counts | `test:campaigns` |
| 57 | A helper two route files need is exported from one of them, so each imports the other. Express boots the tree in an order that hides it, and anything loading one file alone dies with `Router.use() requires a middleware function`, which names neither the files nor the cause | 1.20.1 | The import graph of `server/routes/co` is walked for cycles and the loop is printed as a path. The check lives in `test:routes`, which imports no route module, because a guard inside the crashing file never runs | `test:routes` |
| 56 | Two copies of the same judgement, and only one of them learns about a new provider: Send validated by provider while Test kept a shorter copy that only knew about a plain API address, so a fully configured Sarvam campaign was told to add the address it does not have | 1.20.1 | One `assertCanReach` answers for both callers, asserted by behaviour per provider, plus a count that there is exactly one place the API-address message can come from | `test:campaigns` |
| 55 | Changing how the opportunity score is calculated silently changes a number people have already judged leads by | 1.20.0 | Every term of the original formula is asserted one at a time, and the lead that scored 40 is asserted to still score 40 with no Business Ask set | `test:scoring` |
| 54 | A word-boundary match is defined on ASCII, so a term in Devanagari or Bengali never matches — on a platform whose first voice lead was named कनक सरकार | 1.20.0 | Single ASCII words get a boundary; phrases and every non-Latin script are matched as substrings, asserted in Hindi and Bengali | `test:scoring` |
| 53 | A declared field whose value was not a scalar was skipped — so a call transcript, which arrives as a list of turns, was collected and thrown away | 1.19.1 | Any shape is turned into something readable: a list of turns becomes the conversation, a list becomes lines, an object becomes its own fields. Capped, so one field cannot bloat a lead | `test:unused` |
| 52 | Custom fields reached a lead only when that delivery created it. A merge filled the lead's own columns and never mentioned them, so every repeat caller's summary and transcript went nowhere while the delivery was recorded as a success | 1.19.1 | The merge writes them, and marks the Mixed field so the change is actually saved | `test:unused` |
| 51 | A cron job in the registry with no case in the dispatcher: the schedule fires, does nothing, and reports success | 1.19.0 | The campaign job is asserted to exist in the registry **and** be handled in `cronjobs.ts` | `test:campaigns` |
| 50 | A campaign worker that reads a recipient, sends, then marks them leaves a window where the next pass sends the same person again — a real message they can see, not a silent retry | 1.19.0 | A recipient is claimed out of `pending` in the same write that selects them, before anything is sent | `test:campaigns` |
| 49 | Sending to thousands rides on an existing permission, so every role that already had the module can message a company's whole customer list | 1.19.0 | `campaigns:send` is a strict sub-module no role inherits, and each of the four routes that reach a person is asserted to check it | `test:campaigns` |
| 48 | A POST with no parseable body was accepted, stored empty, and then crashed on `payload.lead_id` — once per attempt, eight times — while the sender got a 200 and never knew | 1.18.0 | A body that is not a usable JSON object is refused at the door with a 400 that says so, and the adapter no longer reads through an undefined payload | `test:unused` |
| 47 | Custom fields were stored and shown nowhere. A form's own questions had been collected into every lead since v1.16.0 and the only place any appeared was one hardcoded line for two keys | 1.18.0 | A lead shows every custom field it carries, and the Leads table is asserted to keep its own columns | `test:unused` |
| 46 | A sender posts a field under a name the lead mapping does not know, and it is dropped in silence: the delivery is green, the lead column says NA, and nothing connects the two. Reported as "AI is taking details but I can't see leads" | 1.17.0 | Every delivery records the keys that reached it and went nowhere, the Deliveries tab shows them, and Field mapping offers them instead of asking you to remember what the sender calls things | `test:unused` |
| 45 | The API key was shown redacted as `Adx7…PNip` — correctly — with a copy button beside it that copied the redaction. Pasting it was rejected, so the key looked wrong when the button was | 1.16.2 | Nothing whose name says it is masked may reach a copy control, scanned across every component; and any message pointing at the Setup tab for the key must say it is shown only partly | `test:secrets` |
| 44 | The conversation list threw the instant its data arrived — a hook sat below the early loading return, so the hook count changed between renders. The screen opened and then responded to nothing | 1.16.1 | **Every component in both apps** is scanned for a hook below an early return. The v1.15.0 check for this looked at one file, which is why this went unseen for four days | `test:hooks` |

---

## Before every release

```
npm run preflight
```

It runs, in order: typecheck (platform **and** app), the full test suite, the production build, and the
Metro bundle — then prints this checklist with a pass or fail against each automated line.

The lines marked **manual** have no automated guard yet. Read them and confirm by hand. Adding a check for
one of them is always worth more than adding a new feature on top of it.
