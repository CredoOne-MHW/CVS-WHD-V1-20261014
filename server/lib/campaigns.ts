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
 * `agent_variables` carries what the agent needs to know before it speaks. The empty ones are sent as
 * empty strings on purpose: they are the variables the agent fills in *during* the call and hands back
 * through the webhook, and Sarvam expects the keys to exist.
 *
 * `webhook_config.url` is where the result comes back. Pointed at this company's own REST connector it
 * closes the loop — the call happens, and what the agent collected arrives as a lead with the campaign's
 * own id attached.
 */
function sarvamRequest(campaign: any, rec: any) {
  const a = campaign.api || {};
  const url = `https://apps.sarvam.ai/api/outbounds/v1/orgs/${encodeURIComponent(a.orgId)}/workspaces/${encodeURIComponent(a.workspaceId)}/outbounds`;
  const body: any = {
    app_config: {
      app_id: a.appId,
      app_version: Number(a.appVersion) || 1,
      app_type: a.appType || "agent",
      connection_config: { connection_id: a.connectionId, agent_phone_number: a.agentPhoneNumber },
      agent_variables: {
        Call_transcript: "",
        apikey: "",
        call_length: "",
        call_start: "",
        call_transcript: "",
        callback_outcome: "",
        caller_phone: rec.phone,
        lead_name: rec.name || "",
        lead_requirement: a.context || "",
        summary: "",
        user_name: rec.name || "",
      },
    },
    user_config: { user_phone_number: `+91${rec.phone}` },
  };
  if (a.initialBotMessage || a.initialStateName)
    body.app_config.app_overrides = {
      ...(a.initialBotMessage ? { initial_bot_message: String(a.initialBotMessage).replace(/\{\{\s*name\s*\}\}/gi, rec.name || "") } : {}),
      ...(a.initialStateName ? { initial_state_name: a.initialStateName } : {}),
    };
  if (a.webhookUrl) body.webhook_config = { url: a.webhookUrl, metadata: { lead_id: String(rec._id), campaign_id: String(campaign._id) } };
  return { url, body };
}

/** One phone recipient: a single request to the company's own voice API. */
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
      return { ok: false, error: `HTTP ${r.status} · ${(await r.text().catch(() => "")).slice(0, 300)}` };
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
      { campaignId: campaign._id, status: "pending" },
      { status: "skipped", $inc: { attempts: 1 } }, // claimed first, so two workers cannot take the same person
      { sort: { _id: 1 }, new: true }
    );
    if (!rec) break;

    const r = campaign.kind === "whatsapp" ? await sendWhatsApp(campaign, hook, rec, company, media.filter((m) => m.url)) : await sendPhone(campaign, rec);
    rec.set({ status: r.ok ? "sent" : "failed", error: r.ok ? undefined : r.error, sentAt: r.ok ? new Date() : undefined });
    await rec.save();
    r.ok ? sent++ : failed++;
  }

  const left = await CampaignRecipient.countDocuments({ campaignId: campaign._id, status: "pending" });
  const totals = {
    sent: await CampaignRecipient.countDocuments({ campaignId: campaign._id, status: "sent" }),
    failed: await CampaignRecipient.countDocuments({ campaignId: campaign._id, status: "failed" }),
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
