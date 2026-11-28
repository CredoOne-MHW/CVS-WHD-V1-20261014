---
title: Voice AI agents
slug: voice-agent
order: 35
summary: Let a voice agent — Sarvam Indus or any other — turn what a caller says into a lead, with the right fields in the right columns.
---
## How it fits together

A voice agent talks to the caller, collects a few things, and at the end of the call **POSTs one JSON object** to a **REST API / Webhook** connector. From there it is an ordinary lead: de-duplicated by phone and email, scored, assigned and visible in **Leads** like any other.

Nothing special is needed on this side. A voice agent is simply another sender with an API key.

> **The phone number is free.** The telephony platform already knows the caller's number, so the agent never has to ask for it or risk mishearing it. Everything else is what the agent asks for during the conversation.

## The fields, and what the agent should ask

Send these keys and they land in the matching column with no configuration at all. The **Ask** column is what the agent needs to get from the caller.

| Leads column | Send this key | Ask the caller |
|---|---|---|
| **Phone no** | `phone` | Nothing — take the caller's own number from the call |
| **WhatsApp no** | `whatsapp` | "Is this number on WhatsApp, or should I use a different one?" — leave it out and it copies the phone number |
| **Name** | `name` | "May I know your name?" |
| **Company name** | `company_name` | "Which company are you calling from?" (skip for consumer businesses) |
| **Email id** | `email` | "What e-mail should we send the details to?" — read it back to confirm |
| **Address** | `address` | "Which area or city are you in?" |
| **Comments** | `comments` | "What are you looking for?" — put the requirement here in the caller's own words |
| **Source** | `source` | Nothing — send a fixed value such as `voice_ai` |
| **Status** | — | Nothing. Leave it out and the lead starts at **New**, as every lead should |

Each of these accepts several spellings, so an agent that sends `full_name`, `mobile`, `email_id`, `organisation`, `city` or `requirement` is understood too. `caller_name`, `caller_id` and `msisdn` are accepted as well, which suits telephony platforms.

Three more worth sending:

| Send | What it does |
|---|---|
| `id` | The call's own id. Used so a retried delivery cannot create the lead twice |
| `consent` | `"yes"` if the caller agreed to be contacted on WhatsApp. The sentence you read out goes in `consent_text`, and is kept with the lead |
| `campaign` | The campaign or number the call came in on, if you run more than one |

Anything else you want to send — a product code, an appointment slot — goes through the connector's **Field mapping** tab. Keys that are neither recognised nor mapped are ignored rather than stored.

## What to post

Use the **Endpoint URL** exactly as it appears on the connector's **Setup** tab — each company has its own address — and the full API key.

```
curl -X POST '<Endpoint URL from the Setup tab>' \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: <API key>' \
  -d '{
    "id": "call_8f21ab",
    "name": "Riya Sen",
    "phone": "9876543210",
    "whatsapp": "9876543210",
    "email": "riya@example.com",
    "company_name": "Sen Textiles",
    "address": "Salt Lake, Kolkata",
    "comments": "Wants a full body checkup package for two people, prefers Saturday morning",
    "source": "voice_ai",
    "consent": "yes",
    "consent_text": "May we contact you on WhatsApp about this enquiry?"
  }'
```

**At least one of `phone`, `whatsapp` or `email` must be present.** Without one there is no way to reach the person, so the request is refused with *"Lead needs at least a phone, WhatsApp number or email"*. Since the caller's number is known from the call, send it even when the caller gives nothing else — a lead with a number and a transcript is worth far more than no lead.

Everything else is optional. A caller who hangs up after giving only their name still becomes a lead.

## What happens when the same person calls again

They do not become a second lead. Matching is by phone number — the WhatsApp number counts as well — and by e-mail.

On a repeat call:
- **Blank fields are filled in.** If the first call captured no e-mail and the second one does, the e-mail is added.
- **Fields that already have a value are left alone.** A later call cannot overwrite a name somebody has since corrected by hand.
- **Comments are appended**, each with its date and source, so the history of the conversation builds up rather than being replaced.
- **Consent is never downgraded.** Somebody who has already opted in stays opted in.

This is why it is worth posting even a thin call: the next one fills in the gaps.

## Setting it up in Sarvam

In the Sarvam console (`indus.sarvam.ai`), two things are needed: somewhere to keep what the agent hears, and something to send it.

### 1 · Collect the answers — the Variables tab

Add an **output variable** for each thing the agent should get from the caller. Each one takes a **Data Type** (String, or Enum when there is a fixed list) and an **Extraction Prompt** — a plain description of what to pull out of the conversation. Output variables are extracted when the call ends.

Suggested set:

| Variable | Type | Extraction prompt |
|---|---|---|
| `lead_name` | String | The caller's full name as they gave it. Empty if they did not say |
| `lead_company` | String | The company or business the caller is calling from, if any |
| `lead_email` | String | The caller's e-mail address, spelled out and confirmed. Empty if not given |
| `lead_city` | String | The area, city or pincode the caller is in |
| `lead_requirement` | String | What the caller is looking for, in their own words |
| `lead_consent` | Enum — `yes`, `no` | Whether the caller agreed to be contacted on WhatsApp |

The caller's number does not need a variable: it arrives as the **User Identifier** call-context value.

### 2 · Send it — an https tool

Add an **https tool** on the agent and set:

| Field | Value |
|---|---|
| **When should this tool run?** | `on_end` — the call is over and the output variables are filled |
| **Name** | `create_lead` |
| **Method** | `POST` |
| **URL** | The Endpoint URL from the connector's Setup tab |
| **Auth** | `api_key`, or add a header `x-api-key` with the key |
| **Headers** | `Content-Type: application/json` |
| **Max wait** | 10s is ample |

In **Body**, type `@` wherever a value should go — the picker offers your agent variables and the call-context ones:

```json
{
  "id": "@Interaction ID",
  "phone": "@User Identifier",
  "name": "@lead_name",
  "company_name": "@lead_company",
  "email": "@lead_email",
  "address": "@lead_city",
  "comments": "@lead_requirement",
  "consent": "@lead_consent",
  "source": "voice_ai"
}
```

Press **Test** before saving. A success is `200` and the reply carries a `leadId`.

> **Why `on_end` rather than during the call.** The caller may give their e-mail after mentioning what they want, or correct their name at the last moment. Posting at the end means one lead with the final answers, instead of several partial ones. If you would rather the lead appear while the call is still going — so somebody can pick it up immediately — run the tool during the conversation instead and let the agent call it again at the end; the same `id` keeps it to one lead.

### 3 · Tell the agent what to ask

The variables only fill if the conversation covers them. In the agent's instructions, ask for them in an order that sounds natural and never block the call on an answer:

> Ask for the caller's name early. Find out what they are looking for and say it back to confirm. Ask which area they are in. Ask for an e-mail and read it back letter by letter. If they are calling for a business, ask the company name. Before ending, ask whether you may contact them on WhatsApp about the enquiry. If somebody does not want to answer something, move on — never ask twice.

## When something does not arrive

Open the connector's **Deliveries** tab. Every attempt is there with its payload and the exact error.

| What it says | What it means |
|---|---|
| **401** | The key is wrong or missing. The Setup tab shows the key only partly, as `Abcd…wxyz` — that is not the key. Use **Rotate secret** to issue one you can copy, then update the tool |
| **Lead needs at least a phone, WhatsApp number or email** | The body reached the endpoint with none of the three. Usually the number placeholder was not filled — check that `@User Identifier` is in the body |
| **202** | Accepted but not processed yet. It is retried automatically every 15 minutes; nothing to do |
| **429** | Too many at once. The tool should wait and try again |
| Lead arrives with empty columns | The agent did not collect them. Check the extraction prompts, and listen to the call recording to hear whether the question was actually asked |
| Two leads for one caller | The number arrived in different shapes on each call, so they did not match. Send the number as digits, and send `id` so retries do not duplicate |

## Any other voice platform

Nothing here is specific to Sarvam. Exotel, Vapi, Twilio, Ozonetel and the rest all work the same way: collect during the call, POST the same JSON to the same endpoint with the same header. Only the names of the console's fields change.
