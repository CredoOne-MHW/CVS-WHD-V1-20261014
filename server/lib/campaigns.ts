/**
 * Sending a campaign.
 *
 * The whole design is that **this file sends nothing itself.**
 *
 * A WhatsApp campaign goes out through `dispatch()` — the same path a lead notification takes — so it
 * inherits the webhook's URL, its encrypted headers, its payload template, its idempotency key, its
 * retries and its entry in the WhatsApp log. A new way of sending WhatsApp would have been a second thing
 * to keep working, and a second place for a message to go missing.
 *
 * A phone campaign posts to whatever API the company configures. That one has no existing machinery to
 * borrow, so it is kept deliberately small: one request per recipient, the outcome recorded, no retries
 * beyond the one the worker makes on its next pass.
 *
 * Work is done in slices. The worker is a cron job with a time budget; it sends what it can, writes down
 * where it got to, and the next run continues. A campaign of ten thousand numbers is therefore never one
 * long request that can die halfway with nothing recorded.
 */
import { Campaign, CampaignRecipient, Company, Webhook } from "../models";
import { dispatch } from "./whatsapp";
import { decrypt } from "./crypto";
import { signedUrl } from "./s3";
import { inCompanyDb } from "./tenantdb";
import { normalisePhone, validPhone, parseRecipients, parsePasted } from "../../shared/recipients";

export { normalisePhone, validPhone, parseRecipients, parsePasted };

/** How many recipients one pass will attempt, and how long it may spend doing it. */
const SLICE = 200;
const BUDGET_MS = 25_000;

/**
 * One WhatsApp recipient.
 *
 * Attachment addresses travel in `params` because that is what a webhook's payload template can read.
 * **Whether a file is actually delivered depends on that template and on the provider behind it** — this
 * hands over a signed address and the provider's own template decides what to do with it. Nothing here
 * can make a provider send a picture it was not asked to send.
 */
async function sendWhatsApp(campaign: any, hook: any, rec: any, company: any, media: { url: string; kind: string; name: string }[]) {
  const first = media[0];
  const results = await dispatch(
    hook,
    {
      phone: rec.phone,
      name: rec.name || "",
      company: company?.name,
      message: campaign.text || "",
      params: {
        campaign: campaign.name,
        campaign_id: String(campaign._id),
        ...(first ? { media_url: first.url, media_type: first.kind, media_name: first.name } : {}),
        ...(media.length > 1 ? { media: media } : {}),
        ...(campaign.carouselTemplate ? { carousel_template: campaign.carouselTemplate } : {}),
      },
    },
    { scope: "company", companyId: String(campaign.companyId), trigger: "campaign" as any, triggeredBy: campaign.createdBy }
  );
  const ok = results.some((r: any) => r.ok);
  return { ok, error: ok ? undefined : results.map((r: any) => r.detail || r.error).filter(Boolean).join("; ") || "The webhook refused it" };
}

/**
 * Sarvam's outbound call request.
 *
 * Built to the shape their API documents rather than left as a free-form body, because every field here
 * is one somebody would otherwise have to hand-write per campaign and get wrong once.
 *
 * `agent_variables` carries what the agent needs to know before it speaks, and **the names must be the
 * ones the app itself declares**. v1.20.0 hardcoded the eleven in Sarvam's example request; that example
 * is a template, not an inventory, and an app that declares three of them rejects the call outright with
 * HTTP 422. There is no documented way to ask Sarvam what an app declares, so the list is configured on
 * the campaign and this builds the request from it. Variables the agent fills in *during* the call are
 * configured with an empty value, which is what Sarvam expects.
 *
 * `webhook_config.url` is where the result comes back. Pointed at this company's own REST connector it
 * closes the loop — the call happens, and what the agent collected arrives as a lead with the campaign's
 * own id attached.
 */
/**
 * The variables Sarvam's example request lists.
 *
 * Kept only as what the editor offers on a campaign that has never been configured, so the names are in
 * front of the person rather than in documentation. **It is not a default that gets sent** — an
 * unconfigured Sarvam campaign sends no variables at all, because sending a name the app does not declare
 * fails the entire call, while sending none is accepted.
 */
export const SARVAM_EXAMPLE_VARIABLES = [
  { name: "caller_phone", value: "{{phone}}" },
  { name: "lead_name", value: "{{name}}" },
  { name: "user_name", value: "{{name}}" },
  { name: "lead_requirement", value: "{{context}}" },
  { name: "summary", value: "" },
  { name: "call_start", value: "" },
  { name: "call_length", value: "" },
  { name: "call_transcript", value: "" },
  { name: "Call_transcript", value: "" },
  { name: "callback_outcome", value: "" },
  { name: "apikey", value: "" },
];

/** Substitute per recipient. An unknown token is left as written rather than silently blanked. */
export function agentVariables(a: any, rec: any): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of (a.agentVariables || []) as any[]) {
    const name = String(v?.name || "").trim();
    if (!name) continue;
    out[name] = String(v?.value ?? "")
      .replace(/\{\{\s*name\s*\}\}/gi, rec.name || "")
      .replace(/\{\{\s*phone\s*\}\}/gi, rec.phone || "")
      .replace(/\{\{\s*context\s*\}\}/gi, a.context || "");
  }
  return out;
}

/**
 * The agents (deployments) this workspace has, so one can be chosen rather than transcribed.
 *
 * In Sarvam's own console an agent is picked by name and version — "Visakha", "v10" — while this platform
 * asked for `app_id` and `app_version` as free text, which is the same thing written in the form a machine
 * uses. `Conversatio-000a81e0-f073` typed by hand is a wrong character nobody can see, and the symptom is
 * an HTTP 422 three screens away.
 *
 * `GET /api/app-authoring/v1/orgs/{org}/workspaces/{ws}/deployments` returns a record per deployment with
 * `app_id`, `app_version`, `name`, `status` and `phone_numbers`. One app with several versions appears as
 * several records, which is why the caller groups them.
 *
 * The key never leaves the server: the page asks this platform, and this platform asks Sarvam.
 */
export async function sarvamAgents(a: any, key: string) {
  const url = `https://apps.sarvam.ai/api/app-authoring/v1/orgs/${encodeURIComponent(a.orgId)}/workspaces/${encodeURIComponent(a.workspaceId)}/deployments?limit=100`;
  const r = await fetch(url, { headers: { "X-API-Key": key }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(sarvamError(r.status, await r.text().catch(() => ""), a, key));
  const body: any = await r.json().catch(() => null);
  const items = Array.isArray(body?.items) ? body.items : [];
  return items.map((d: any) => ({
    appId: d.app_id,
    appVersion: Number(d.app_version),
    name: d.name || d.app_id,
    status: d.status || undefined,
    deploymentId: d.deployment_id,
    phoneNumbers: Array.isArray(d.phone_numbers) ? d.phone_numbers : [],
    direction: d.channel_direction || undefined,
  }));
}

function sarvamRequest(campaign: any, rec: any) {
  const a = campaign.api || {};
  const url = `https://apps.sarvam.ai/api/outbounds/v1/orgs/${encodeURIComponent(a.orgId)}/workspaces/${encodeURIComponent(a.workspaceId)}/outbounds`;
  const body: any = {
    app_config: {
      app_id: a.appId,
      app_version: Number(a.appVersion) || 1,
      app_type: a.appType || "agent",
      connection_config: { connection_id: a.connectionId, agent_phone_number: a.agentPhoneNumber },
      agent_variables: agentVariables(a, rec),
    },
    user_config: { user_phone_number: `+91${rec.phone}` },
  };
  /**
   * `initial_language_name` is the third override Sarvam's schema accepts, beside the opening line and
   * the entry state, and this platform was not sending it: the Language box existed only on the generic
   * provider. An agent that opens in the wrong language is the same class of problem as one that opens
   * with the wrong sentence.
   *
   * **The voice itself cannot be set from here.** There is no voice field anywhere in this request — the
   * voice belongs to the app version in Sarvam, so a male voice on an agent called Visakha is a property
   * of the app version being called, not of anything this platform sends.
   */
  if (a.initialBotMessage || a.initialStateName || a.initialLanguage)
    body.app_config.app_overrides = {
      ...(a.initialBotMessage ? { initial_bot_message: String(a.initialBotMessage).replace(/\{\{\s*name\s*\}\}/gi, rec.name || "") } : {}),
      ...(a.initialStateName ? { initial_state_name: a.initialStateName } : {}),
      ...(a.initialLanguage ? { initial_language_name: a.initialLanguage } : {}),
    };
  if (a.webhookUrl) body.webhook_config = { url: a.webhookUrl, metadata: { lead_id: String(rec._id), campaign_id: String(campaign._id) } };
  return { url, body };
}

/** One phone recipient: a single request to the company's own voice API. */
/**
 * Turn a refusal from Sarvam into something that can be acted on.
 *
 * `HTTP 401 · {"error":{"message":"(401) Unauthoriz` — the real message from the first attempt — says the
 * call was refused and nothing about which of six configured values was wrong. Sarvam does not document
 * what it distinguishes, so this does not pretend to know: it states what was refused, repeats Sarvam's own
 * words in full, and lists the things that produce this status, in the order worth checking.
 *
 * The key's length and last four characters are included because that is what distinguishes "the key did
 * not save", "the key has a stray character" and "the key is for another workspace" — and comparing it
 * against the console needs no more than that. The key itself is never written anywhere.
 */
export function sarvamError(status: number, body: string, a: any, key: string) {
  const said = (body || "").trim().slice(0, 400);
  const fingerprint = `the key saved here is ${key.length} characters ending ${key.slice(-4)}`;
  if (status === 401 || status === 403)
    return [
      `Sarvam refused the API key (HTTP ${status}).`,
      said && `It said: ${said}`,
      `X-API-Key must be the **workspace** key for workspace ${a.workspaceId || "(not set)"} in organisation ${a.orgId || "(not set)"} — a key from another workspace, or an organisation-level key, is refused exactly like a wrong one.`,
      `Check, in this order: that the key is this workspace's; that it was pasted whole, with no space or line break (${fingerprint}); and that it has not been rotated or revoked in the Sarvam console.`,
    ]
      .filter(Boolean)
      .join(" ");
  if (status === 404)
    return `Sarvam has no such organisation or workspace (HTTP 404) — check the organisation id ${a.orgId || "(not set)"} and workspace id ${a.workspaceId || "(not set)"}.${said ? ` It said: ${said}` : ""}`;
  if (status === 422) {
    /**
     * Sarvam names the offending variables inside a Python set literal in a nested `details` string:
     *   "Agent variables '{'summary', 'lead_name'}' not found in agent variables of app 'Conversatio-…'"
     * That sentence is the answer, so it is lifted out and turned into the instruction it implies rather
     * than left for somebody to read out of a wall of JSON.
     */
    const m = said.match(/Agent variables\s*'?\{([^}]*)\}'?\s*not found/i);
    if (m) {
      const names = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
      if (names.length)
        return `Your Sarvam app does not have ${names.length === 1 ? "this agent variable" : "these agent variables"}: ${names.join(", ")}. Remove ${names.length === 1 ? "it" : "them"} under Agent variables on the Call tab — a name the app has not declared fails the whole call. Keep only the names the app itself defines.`;
    }
    return `Sarvam rejected the request's contents (HTTP 422) — usually an agent variable the app does not declare, or the app id, app version or connection id.${said ? ` It said: ${said}` : ""}`;
  }
  return `HTTP ${status}${said ? ` · ${said}` : ""}`;
}

async function sendPhone(campaign: any, rec: any) {
  const a = campaign.api || {};

  if (a.provider === "sarvam") {
    const key = decrypt(a.keyEnc);
    if (!a.orgId || !a.workspaceId) return { ok: false, error: "The Sarvam organisation and workspace ids are missing" };
    if (!a.appId || !a.connectionId || !a.agentPhoneNumber) return { ok: false, error: "The Sarvam app id, connection id or agent number is missing" };
    if (!key) return { ok: false, error: "The Sarvam API key is missing" };
    const { url, body } = sarvamRequest(campaign, rec);
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (r.ok) return { ok: true };
      return { ok: false, error: sarvamError(r.status, await r.text().catch(() => ""), a, key) };
    } catch (e: any) {
      return { ok: false, error: e?.name === "TimeoutError" ? "Sarvam did not answer within 20 seconds" : String(e?.message || e).slice(0, 200) };
    }
  }

  if (!a.url) return { ok: false, error: "No API address is set on this campaign" };
  const key = decrypt(a.keyEnc);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers[a.keyHeader || "x-api-key"] = key;

  const body = {
    phone: rec.phone,
    name: rec.name || "",
    context: a.context || "",
    language: a.language || "",
    campaign: campaign.name,
    campaign_id: String(campaign._id),
  };
  try {
    const method = a.method || "POST";
    const url = method === "GET" ? `${a.url}${a.url.includes("?") ? "&" : "?"}${new URLSearchParams(body as any)}` : a.url;
    const r = await fetch(url, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    if (r.ok) return { ok: true };
    return { ok: false, error: `HTTP ${r.status} · ${(await r.text().catch(() => "")).slice(0, 200)}` };
  } catch (e: any) {
    return { ok: false, error: e?.name === "TimeoutError" ? "The API did not answer within 20 seconds" : String(e?.message || e).slice(0, 200) };
  }
}

/**
 * Sends one slice of one campaign. Returns what it got through.
 *
 * Safe to call again at any point: it only ever looks at recipients still marked pending, and each one is
 * marked before the next is attempted, so a run that dies halfway resumes rather than repeats.
 */
export async function runCampaign(campaignId: any, budgetMs = BUDGET_MS) {
  const campaign = await Campaign.findById(campaignId);
  if (!campaign) return { sent: 0, failed: 0, left: 0, reason: "Campaign no longer exists" };
  if (!["scheduled", "sending"].includes(campaign.status)) return { sent: 0, failed: 0, left: 0, reason: `Campaign is ${campaign.status}` };

  const company = await Company.findById(campaign.companyId).select("name code").lean<any>();
  let hook: any = null;
  if (campaign.kind === "whatsapp") {
    hook = campaign.webhookId ? await Webhook.findById(campaign.webhookId).lean() : null;
    if (!hook) {
      campaign.set({ status: "paused", lastError: "The WhatsApp webhook this campaign uses no longer exists" });
      await campaign.save();
      return { sent: 0, failed: 0, left: 0, reason: campaign.lastError };
    }
  }

  /* attachment addresses are signed once for the whole slice rather than per recipient */
  const media = await Promise.all(
    ((campaign.attachments || []) as any[]).map(async (f) => ({ url: (await signedUrl(f.key, 60 * 60 * 6)) || "", kind: f.kind, name: f.name }))
  );

  if (campaign.status !== "sending") campaign.set({ status: "sending", startedAt: campaign.startedAt || new Date() });
  await campaign.save();

  const until = Date.now() + budgetMs;
  let sent = 0;
  let failed = 0;

  while (Date.now() < until) {
    const rec = await CampaignRecipient.findOneAndUpdate(
      { campaignId: campaign._id, status: "pending", isTest: { $ne: true } },
      { status: "skipped", $inc: { attempts: 1 } }, // claimed first, so two workers cannot take the same person
      { sort: { _id: 1 }, new: true }
    );
    if (!rec) break;

    const r = campaign.kind === "whatsapp" ? await sendWhatsApp(campaign, hook, rec, company, media.filter((m) => m.url)) : await sendPhone(campaign, rec);
    rec.set({ status: r.ok ? "sent" : "failed", error: r.ok ? undefined : r.error, sentAt: r.ok ? new Date() : undefined });
    await rec.save();
    r.ok ? sent++ : failed++;
  }

  /* test rows are not part of the campaign: they neither hold it open nor count towards what it sent */
  const real = { campaignId: campaign._id, isTest: { $ne: true } };
  const left = await CampaignRecipient.countDocuments({ ...real, status: "pending" });
  const totals = {
    sent: await CampaignRecipient.countDocuments({ ...real, status: "sent" }),
    failed: await CampaignRecipient.countDocuments({ ...real, status: "failed" }),
  };
  campaign.set({
    "counts.sent": totals.sent,
    "counts.failed": totals.failed,
    ...(left === 0 ? { status: "done", finishedAt: new Date() } : {}),
  });
  await campaign.save();
  return { sent, failed, left };
}

/** The cron job: every campaign of this company whose time has come. */
/**
 * Send to exactly one number, and to nobody else.
 *
 * **Why this exists.** Before v1.20.2 the Test button flipped the campaign to `sending` and called
 * `runCampaign`, the real worker. That had three consequences, and only the first was visible:
 *
 *   1. The worker found no pending recipients left, so it marked the campaign **done** and the screen said
 *      "This campaign has finished, so it can no longer be changed" — on a campaign that had never been sent.
 *   2. On a campaign with a list loaded, the worker would have spent its whole budget dialling **real
 *      recipients**. Pressing Test on a list of two thousand people was a live send.
 *   3. The test number was written into the recipient list and counted with the rest.
 *
 * A test now goes straight to the provider with the one number, touches no other recipient, and leaves the
 * campaign's status and counts exactly as it found them. The row it writes is marked `isTest` so the
 * worker skips it for ever after.
 */
export async function sendTest(campaign: any, rec: any) {
  if (campaign.kind === "whatsapp") {
    const hook = campaign.webhookId ? await Webhook.findById(campaign.webhookId).lean() : null;
    /* the same refusal the worker gives, rather than whatever dispatch() does when handed nothing */
    if (!hook) return { ok: false, error: "The WhatsApp webhook this campaign uses no longer exists" };
    return sendWhatsApp(
      campaign,
      hook,
      rec,
      await Company.findById(campaign.companyId).select("name code").lean<any>(),
      (
        await Promise.all(
          ((campaign.attachments || []) as any[]).map(async (f) => ({ url: (await signedUrl(f.key, 60 * 60 * 6)) || "", kind: f.kind, name: f.name }))
        )
      ).filter((m) => m.url)
    );
  }
  return sendPhone(campaign, rec);
}

export async function runDueCampaigns(company: any) {
  return inCompanyDb(String(company._id), async () => {
    const due = await Campaign.find({
      companyId: company._id,
      $or: [{ status: "sending" }, { status: "scheduled", scheduledAt: { $lte: new Date() } }],
    })
      .sort({ scheduledAt: 1 })
      .limit(5)
      .select("_id")
      .lean<any[]>();

    let sent = 0;
    let failed = 0;
    for (const c of due) {
      const r = await runCampaign(c._id, Math.floor(BUDGET_MS / Math.max(due.length, 1)));
      sent += r.sent;
      failed += r.failed;
    }
    return { campaigns: due.length, sent, failed };
  });
}

export { SLICE };
