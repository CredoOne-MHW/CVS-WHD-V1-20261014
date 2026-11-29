/**
 * Campaign — WhatsApp and phone.
 *
 * Two rules shape every route here.
 *
 * **Sending is a separate permission.** Drafting a campaign and firing it at ten thousand people are not
 * the same act, so `campaigns:send` is a strict tick that no existing role gains by accident. Everything
 * that actually reaches a person — Send now, Schedule, Test — checks it.
 *
 * **Recipients are never silently dropped.** A spreadsheet always has rows that are not numbers: a header
 * that was not detected, a landline, an empty cell. Every one of those comes back to the person who
 * uploaded it with the reason, rather than quietly shortening the count.
 */
import { Router } from "express";
import multer from "multer";
import { Campaign, CampaignRecipient, Company, Connector, Webhook } from "../../models";
import { can, tenant } from "../../middleware/auth";
import { h, badRequest, notFound, HttpError } from "../../lib/http";
const me = (req: any) => ({ id: String(req.auth.userId), name: req.auth.name as string, companyId: req.auth.companyId });
import { encrypt, decrypt, maskSecret } from "../../lib/crypto";
import { putAt, signedUrl } from "../../lib/s3";
import { s3Area } from "../../../shared/platform";
import { parsePasted, parseRecipients, runCampaign, sendTest, sarvamAgents, normalisePhone, validPhone } from "../../lib/campaigns";
import { SARVAM_LANGUAGES } from "../../../shared/sarvam";
import { randomUUID } from "crypto";
import { companyBaseUrl } from "../../lib/baseurl";

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

const MEDIA: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};
const kindOf = (mime: string) => (mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : "document");

/** Never let the encrypted key or anything else private leave the server. */
const publicCampaign = (c: any) => ({
  _id: c._id,
  kind: c.kind,
  name: c.name,
  status: c.status,
  webhookId: c.webhookId,
  text: c.text,
  attachments: (c.attachments || []).map((a: any) => ({ kind: a.kind, name: a.name, key: a.key, mime: a.mime })),
  carouselTemplate: c.carouselTemplate,
  api: c.api ? { provider: c.api.provider || "generic", orgId: c.api.orgId, workspaceId: c.api.workspaceId, appId: c.api.appId, appVersion: c.api.appVersion, appType: c.api.appType, connectionId: c.api.connectionId, agentPhoneNumber: c.api.agentPhoneNumber, initialBotMessage: c.api.initialBotMessage, initialStateName: c.api.initialStateName, initialLanguage: c.api.initialLanguage, agentVariables: (c.api.agentVariables || []).map((v: any) => ({ name: v.name, value: v.value })), webhookUrl: c.api.webhookUrl, url: c.api.url, method: c.api.method, keyHeader: c.api.keyHeader, context: c.api.context, language: c.api.language, keyMasked: c.api.keyEnc ? maskSecret("configured-key-hidden") : undefined, hasKey: !!c.api.keyEnc } : undefined,
  scheduledAt: c.scheduledAt,
  counts: c.counts,
  startedAt: c.startedAt,
  finishedAt: c.finishedAt,
  lastError: c.lastError,
  createdAt: c.createdAt,
  createdBy: c.createdBy,
});

const mine = async (req: any) => {
  const c = await Campaign.findOne({ _id: req.params.id, ...tenant(req) });
  if (!c) throw notFound("Campaign not found");
  return c;
};
/** A campaign that is on its way must be paused before it is changed. */
const mustBeEditable = (c: any) => {
  if (["sending", "done"].includes(c.status)) throw badRequest(`This campaign is ${c.status === "done" ? "finished" : "sending"} — pause it first if you want to change it`);
};

/* ───────────── the list ───────────── */

r.get("/campaigns", can("campaigns", "read"), h(async (req, res) => {
  const kind = String(req.query.kind || "whatsapp");
  if (!["whatsapp", "phone"].includes(kind)) throw badRequest("kind must be whatsapp or phone");
  const items = await Campaign.find({ ...tenant(req), kind }).sort({ createdAt: -1 }).limit(200).lean<any[]>();
  res.json({ items: items.map(publicCampaign) });
}));

/** The company's WhatsApp webhooks, so a campaign can pick one. */
r.get("/campaigns/webhooks", can("campaigns", "read"), h(async (req, res) => {
  const items = await Webhook.find({ scope: "company", companyId: req.auth!.companyId, active: true }).select("name event url templateName").sort({ name: 1 }).lean<any[]>();
  res.json({ items: items.map((w) => ({ _id: w._id, name: w.name, event: w.event, templateName: w.templateName, host: (() => { try { return new URL(w.url).host; } catch { return ""; } })() })) });
}));

/**
 * Add a webhook without leaving this screen.
 *
 * Asked for directly: "for new one only need a place to add WhatsApp Webhook". It creates an ordinary
 * company webhook — the same record the WhatsApp settings screen makes — so anything created here is
 * visible and editable there too, rather than a second private list.
 */
r.post("/campaigns/webhooks", can("campaigns", "create"), h(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || "").trim();
  const url = String(b.url || "").trim();
  if (!name) throw badRequest("Give the webhook a name");
  if (!/^https:\/\/.+/i.test(url)) throw badRequest("The address must start with https://");
  let headersEnc: string | undefined;
  if (b.headers) {
    try {
      const parsed = typeof b.headers === "string" ? JSON.parse(b.headers) : b.headers;
      if (parsed && typeof parsed === "object") headersEnc = encrypt(JSON.stringify(parsed));
    } catch {
      throw badRequest("Headers must be valid JSON, for example {\"Authorization\":\"Bearer …\"}");
    }
  }
  const w = await Webhook.create({
    scope: "company",
    companyId: req.auth!.companyId,
    name,
    event: "campaign",
    description: "Added from Campaign",
    url,
    method: b.method === "PUT" || b.method === "PATCH" ? b.method : "POST",
    headersEnc,
    templateName: String(b.templateName || "").trim() || undefined,
    payloadTemplate: typeof b.payloadTemplate === "string" && b.payloadTemplate.trim() ? b.payloadTemplate : undefined,
    active: true,
  });
  res.locals.action = "Add WhatsApp webhook";
  res.locals.item = name;
  res.status(201).json({ _id: w._id, name: w.name });
}));

/**
 * This company's REST connectors, so a phone campaign's webhook can point back at one.
 *
 * Pointing Sarvam's webhook at an intake endpoint is what closes the loop: the call happens, and what the
 * agent collected arrives here as a lead. Typing that address by hand is the step people get wrong.
 */
/**
 * The agents this campaign's Sarvam workspace has.
 *
 * It reads the organisation, workspace and key already saved on the campaign, so the key is never sent to
 * the browser and never travels back. Anything Sarvam refuses comes through the same translator the call
 * itself uses, so a wrong workspace or a stale key reads the same here as it does on a failed recipient.
 */
r.get("/campaigns/:id/sarvam/agents", can("campaigns", "read"), h(async (req, res) => {
  const c = await mine(req);
  const a = c.api || {};
  const missing = [!a.orgId && "organisation id", !a.workspaceId && "workspace id", !a.keyEnc && "API key"].filter(Boolean);
  if (missing.length) throw badRequest(`Save the ${missing.join(" and ")} first, then the agents can be listed`);
  try {
    res.json({ items: await sarvamAgents(a, decrypt(a.keyEnc)) });
  } catch (e: any) {
    throw badRequest(String(e?.message || e).slice(0, 600));
  }
}));

r.get("/campaigns/intake-urls", can("campaigns", "read"), h(async (req, res) => {
  const items = await Connector.find({ ...tenant(req), type: "rest_api", status: { $ne: "deleted" } }).select("name key").lean<any[]>();
  const base = await companyBaseUrl(req);
  res.json({ items: items.map((c) => ({ _id: c._id, name: c.name, url: `${base}/api/intake/${c.key}` })) });
}));

/* ───────────── create, change, remove ───────────── */

function applyBody(c: any, b: any) {
  if (b.name !== undefined) c.name = String(b.name).trim().slice(0, 120);
  if (b.text !== undefined) c.text = String(b.text).slice(0, 4000);
  if (b.webhookId !== undefined) c.webhookId = b.webhookId || undefined;
  if (b.carouselTemplate !== undefined) c.carouselTemplate = String(b.carouselTemplate || "").trim() || undefined;
  if (b.scheduledAt !== undefined) c.scheduledAt = b.scheduledAt ? new Date(b.scheduledAt) : undefined;
  if (b.api) {
    const a = c.api || {};
    const str = (k: string, max = 200) => (b.api[k] !== undefined ? String(b.api[k]).trim().slice(0, max) : a[k]);
    c.api = {
      ...a,
      provider: b.api.provider === "sarvam" ? "sarvam" : b.api.provider === "generic" ? "generic" : a.provider || "generic",
      orgId: str("orgId"),
      workspaceId: str("workspaceId"),
      appId: str("appId"),
      appVersion: b.api.appVersion !== undefined ? Number(b.api.appVersion) || undefined : a.appVersion,
      appType: str("appType", 40) || "agent",
      connectionId: str("connectionId"),
      agentPhoneNumber: str("agentPhoneNumber", 20),
      initialBotMessage: str("initialBotMessage", 500),
      initialStateName: str("initialStateName", 80),
      initialLanguage: (SARVAM_LANGUAGES as readonly string[]).includes(b.api.initialLanguage) ? b.api.initialLanguage : b.api.initialLanguage === "" ? undefined : a.initialLanguage,
      /**
       * Names are kept exactly as typed apart from trimming: Sarvam matches them literally, and
       * `Call_transcript` and `call_transcript` are two different variables in their own example.
       */
      agentVariables: Array.isArray(b.api.agentVariables)
        ? b.api.agentVariables
            .map((v: any) => ({ name: String(v?.name ?? "").trim().slice(0, 80), value: String(v?.value ?? "").slice(0, 2000) }))
            .filter((v: any) => v.name)
            .slice(0, 50)
        : a.agentVariables,
      webhookUrl: str("webhookUrl", 500),
      url: b.api.url !== undefined ? String(b.api.url).trim() : a.url,
      method: ["POST", "PUT", "GET"].includes(b.api.method) ? b.api.method : a.method || "POST",
      keyHeader: b.api.keyHeader !== undefined ? String(b.api.keyHeader).trim() || "x-api-key" : a.keyHeader || "x-api-key",
      context: b.api.context !== undefined ? String(b.api.context).slice(0, 4000) : a.context,
      language: b.api.language !== undefined ? String(b.api.language).trim().slice(0, 40) : a.language,
      /**
       * An empty string clears the key; undefined leaves whatever is stored alone.
       *
       * **Trimmed, like every other field here.** A key is pasted, and a paste out of a console, a mail or
       * a chat routinely carries a trailing newline or a leading space. It is invisible in a password box,
       * it survives into the `X-API-Key` header, and the provider answers 401 — which reads as a wrong key
       * rather than a whitespace character nobody can see.
       */
      keyEnc: b.api.key === undefined ? a.keyEnc : !String(b.api.key).trim() ? undefined : encrypt(String(b.api.key).trim()),
    };
  }
}

r.post("/campaigns", can("campaigns", "create"), h(async (req, res) => {
  const b = req.body || {};
  const kind = b.kind === "phone" ? "phone" : "whatsapp";
  if (!String(b.name || "").trim()) throw badRequest("Give the campaign a name");
  const c = new Campaign({ companyId: req.auth!.companyId, kind, status: "draft", createdBy: me(req).name || me(req).id });
  applyBody(c, b);
  await c.save();
  res.locals.action = "Create campaign";
  res.locals.item = c.name;
  res.status(201).json(publicCampaign(c));
}));

r.put("/campaigns/:id", can("campaigns", "update"), h(async (req, res) => {
  const c = await mine(req);
  mustBeEditable(c);
  applyBody(c, req.body || {});
  if (c.status === "scheduled" && !c.scheduledAt) c.status = "draft";
  await c.save();
  res.locals.action = "Update campaign";
  res.locals.item = c.name;
  res.json(publicCampaign(c));
}));

r.delete("/campaigns/:id", can("campaigns", "delete"), h(async (req, res) => {
  const c = await mine(req);
  if (c.status === "sending") throw badRequest("Pause it before deleting, so nothing is half-sent");
  await CampaignRecipient.deleteMany({ campaignId: c._id });
  await Campaign.deleteOne({ _id: c._id });
  res.locals.action = "Delete campaign";
  res.locals.item = c.name;
  res.json({ ok: true });
}));

/* ───────────── attachments ───────────── */

r.post("/campaigns/:id/attachments", can("campaigns", "update"), upload.single("file"), h(async (req, res) => {
  const c = await mine(req);
  mustBeEditable(c);
  const f = (req as any).file;
  if (!f) throw badRequest("No file was sent");
  const ext = MEDIA[String(f.mimetype).toLowerCase()];
  if (!ext) throw badRequest(`${f.originalname} is not a kind of file WhatsApp takes. Images, MP4 video, PDF, Word and Excel are fine.`);

  const company = await Company.findById(req.auth!.companyId).select("code s3Enabled").lean<any>();
  if (!company?.s3Enabled) throw badRequest("File storage is switched off for this company, so attachments cannot be kept.");

  const key = `${s3Area(company.code, "campaign", String(c._id))}/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  await putAt(key, f.buffer, f.mimetype);
  c.attachments = [...(c.attachments || []), { kind: kindOf(f.mimetype), key, name: f.originalname, mime: f.mimetype }].slice(0, 10);
  await c.save();
  res.locals.action = "Attach to campaign";
  res.locals.item = `${c.name} · ${f.originalname}`;
  res.status(201).json(publicCampaign(c));
}));

r.delete("/campaigns/:id/attachments/:idx", can("campaigns", "update"), h(async (req, res) => {
  const c = await mine(req);
  mustBeEditable(c);
  const i = Number(req.params.idx);
  if (!Number.isInteger(i) || i < 0 || i >= (c.attachments || []).length) throw notFound("No such attachment");
  /* the object itself is left in storage: it costs nothing and a campaign already sent still refers to it */
  c.attachments = (c.attachments || []).filter((_: any, n: number) => n !== i);
  await c.save();
  res.json(publicCampaign(c));
}));

r.get("/campaigns/:id/attachments/:idx/url", can("campaigns", "read"), h(async (req, res) => {
  const c = await mine(req);
  const a = (c.attachments || [])[Number(req.params.idx)];
  if (!a) throw notFound("No such attachment");
  res.json({ url: await signedUrl(a.key, 300, a.name), name: a.name });
}));

/* ───────────── recipients ───────────── */

r.get("/campaigns/:id/recipients", can("campaigns", "read"), h(async (req, res) => {
  const c = await mine(req);
  const q: any = { campaignId: c._id };
  if (req.query.status) q.status = String(req.query.status);
  const [items, total] = await Promise.all([
    CampaignRecipient.find(q).sort({ _id: 1 }).limit(Math.min(Number(req.query.limit) || 200, 1000)).lean<any[]>(),
    CampaignRecipient.countDocuments({ campaignId: c._id }),
  ]);
  res.json({ items, total, counts: c.counts });
}));

/** Numbers typed or pasted in. */
r.post("/campaigns/:id/recipients", can("campaigns", "update"), h(async (req, res) => {
  const c = await mine(req);
  mustBeEditable(c);
  const b = req.body || {};
  const parsed = b.text ? parsePasted(String(b.text)) : parseRecipients(Array.isArray(b.rows) ? b.rows : []);
  const added = await addRecipients(c, parsed.ok);
  res.locals.action = "Add campaign recipients";
  res.locals.item = `${c.name} · ${added} added`;
  res.json({ added, duplicates: parsed.ok.length - added, rejected: parsed.bad, total: c.counts.total });
}));

/** A spreadsheet with a Name column and a Phone column. */
r.post("/campaigns/:id/recipients/upload", can("campaigns", "update"), upload.single("file"), h(async (req, res) => {
  const c = await mine(req);
  mustBeEditable(c);
  const f = (req as any).file;
  if (!f) throw badRequest("No file was sent");

  const rows = await sheetRows(f);
  if (!rows.length) throw badRequest("That file has no rows this can read. It needs a Name column and a Phone column.");
  const parsed = parseRecipients(rows);
  if (!parsed.ok.length) throw badRequest(`None of the ${rows.length} rows had a usable mobile number. Check that one column is named Phone, Mobile or Number.`);

  const added = await addRecipients(c, parsed.ok);
  res.locals.action = "Upload campaign recipients";
  res.locals.item = `${c.name} · ${added} added`;
  res.json({ read: rows.length, added, duplicates: parsed.ok.length - added, rejected: parsed.bad.slice(0, 50), rejectedTotal: parsed.bad.length, total: c.counts.total });
}));

r.delete("/campaigns/:id/recipients", can("campaigns", "update"), h(async (req, res) => {
  const c = await mine(req);
  mustBeEditable(c);
  const one = req.query.phone ? normalisePhone(req.query.phone) : null;
  const q = one ? { campaignId: c._id, phone: one } : { campaignId: c._id };
  const { deletedCount } = await CampaignRecipient.deleteMany(q);
  c.counts.total = await CampaignRecipient.countDocuments({ campaignId: c._id, isTest: { $ne: true } }); // a test row is not a recipient
  await c.save();
  res.locals.action = "Remove campaign recipients";
  res.json({ removed: deletedCount || 0, total: c.counts.total });
}));

/**
 * Reads a sheet into rows of { name, phone }.
 *
 * Column names are matched loosely, because the file comes from whoever had the list — "Mobile No",
 * "Contact Number", "phone". If no header matches, the first two columns are used in order, which is what
 * a list exported from a phone looks like.
 */
async function sheetRows(f: any): Promise<{ name?: any; phone?: any }[]> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(f.buffer, { type: "buffer", raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return [];
  const raw = XLSX.utils.sheet_to_json<any>(sheet, { defval: "" });
  if (!raw.length) return [];

  const keys = Object.keys(raw[0]);
  const find = (re: RegExp) => keys.find((k) => re.test(k.trim().toLowerCase()));
  const phoneKey = find(/^(phone|mobile|number|contact|whatsapp|phone ?no|mobile ?no|contact ?(no|number))$/) || find(/(phone|mobile|whatsapp|contact|number)/);
  const nameKey = find(/^(name|full ?name|customer|client|person)$/) || find(/name/);

  if (!phoneKey) return raw.map((row) => ({ name: row[keys[0]], phone: row[keys[1]] }));
  return raw.map((row) => ({ name: nameKey ? row[nameKey] : "", phone: row[phoneKey] }));
}

/** Inserts, ignoring anybody already on this campaign. Returns how many were actually new. */
async function addRecipients(c: any, people: { name: string; phone: string }[]) {
  if (!people.length) return 0;
  const docs = people.map((p) => ({ companyId: c.companyId, campaignId: c._id, name: p.name, phone: p.phone }));
  const out = await CampaignRecipient.insertMany(docs, { ordered: false }).catch((e: any) => e?.insertedDocs || []);
  c.counts.total = await CampaignRecipient.countDocuments({ campaignId: c._id, isTest: { $ne: true } }); // a test row is not a recipient
  await c.save();
  return Array.isArray(out) ? out.length : 0;
}

/* ───────────── sending ───────────── */

/** Everything below reaches a real person, so it needs the separate send tick. */
const canSend = can("campaigns:send", "update");

/**
 * Can this campaign reach anybody at all?
 *
 * **One function, because there used to be two.** Send checked the provider properly while Test kept its
 * own shorter copy that only knew about a plain API address — so a Sarvam campaign, which builds its
 * address from the organisation and workspace and therefore has no `url`, was told to "Add the API
 * address first" with every field on screen correctly filled in.
 *
 * Two places deciding the same thing is how that happens: one of them learns about a new provider and
 * the other does not. Both callers now ask here.
 */
export function assertCanReach(c: any) {
  if (c.kind === "whatsapp") {
    if (!c.webhookId) throw badRequest("Choose the WhatsApp webhook this should go through");
    if (!String(c.text || "").trim() && !(c.attachments || []).length) throw badRequest("Write the message, or attach something to send");
    return;
  }
  if (c.api?.provider === "sarvam") {
    const miss = [
      !c.api.orgId && "organisation id",
      !c.api.workspaceId && "workspace id",
      !c.api.appId && "app id",
      !c.api.connectionId && "connection id",
      !c.api.agentPhoneNumber && "agent phone number",
      !c.api.keyEnc && "API key",
    ].filter(Boolean);
    if (miss.length) throw badRequest(`Sarvam needs the ${miss.join(", ")} before this can call anybody`);
    return;
  }
  if (!String(c.api?.url || "").trim()) throw badRequest("Add the API address that places the calls");
}

/** Everything above, plus somebody to send it to. Sending needs a list; a test brings its own number. */
function assertReady(c: any) {
  if (!c.counts?.total) throw badRequest("Add some recipients first");
  assertCanReach(c);
}

r.post("/campaigns/:id/send", canSend, h(async (req, res) => {
  const c = await mine(req);
  if (c.status === "sending") throw badRequest("It is already sending");
  if (c.status === "done") throw badRequest("This one has finished. Copy it if you want to send it again.");
  assertReady(c);
  c.set({ status: "scheduled", scheduledAt: new Date(), lastError: undefined });
  await c.save();
  res.locals.action = "Send campaign";
  res.locals.item = c.name;
  /* the first slice runs now so something visibly happens; the worker carries on from there */
  const r2 = await runCampaign(c._id, 8_000);
  res.json({ ok: true, ...r2 });
}));

r.post("/campaigns/:id/schedule", canSend, h(async (req, res) => {
  const c = await mine(req);
  const at = new Date(req.body?.at);
  if (!req.body?.at || Number.isNaN(at.getTime())) throw badRequest("Pick a date and time");
  if (at.getTime() < Date.now() - 60_000) throw badRequest("That time has passed — pick a later one");
  assertReady(c);
  c.set({ status: "scheduled", scheduledAt: at, lastError: undefined });
  await c.save();
  res.locals.action = "Schedule campaign";
  res.locals.item = `${c.name} · ${at.toISOString()}`;
  res.json(publicCampaign(c));
}));

r.post("/campaigns/:id/pause", canSend, h(async (req, res) => {
  const c = await mine(req);
  if (!["scheduled", "sending"].includes(c.status)) throw badRequest(`Nothing to pause — this campaign is ${c.status}`);
  c.set({ status: "paused" });
  await c.save();
  res.locals.action = "Pause campaign";
  res.locals.item = c.name;
  res.json(publicCampaign(c));
}));

r.post("/campaigns/:id/resume", canSend, h(async (req, res) => {
  const c = await mine(req);
  if (c.status !== "paused") throw badRequest("Only a paused campaign can be resumed");
  assertReady(c);
  c.set({ status: "scheduled", scheduledAt: c.scheduledAt && c.scheduledAt > new Date() ? c.scheduledAt : new Date() });
  await c.save();
  res.locals.action = "Resume campaign";
  res.locals.item = c.name;
  res.json(publicCampaign(c));
}));

/**
 * One message to one number, to see what actually arrives.
 *
 * Worth having for its own sake: the whole point of a campaign is that it goes to everybody at once, which
 * is the worst possible time to discover the template was wrong.
 */
r.post("/campaigns/:id/test", canSend, h(async (req, res) => {
  const c = await mine(req);
  const phone = normalisePhone(req.body?.phone);
  if (!validPhone(phone)) throw badRequest("Give a 10-digit mobile number to test with");
  assertCanReach(c);

  /**
   * A test sends to this one number and to nobody else, and the campaign is left exactly as it was.
   *
   * It used to flip the campaign to `sending` and hand the whole thing to the real worker. See `sendTest`
   * for what that cost. Nothing here writes to `c`: no status, no counts, no `finishedAt`.
   */
  const existing = await CampaignRecipient.findOne({ campaignId: c._id, phone, companyId: c.companyId }).lean<any>();
  if (existing && !existing.isTest)
    throw badRequest("That number is already on this campaign's recipient list — test with a different number, or send the campaign");

  const rec = await CampaignRecipient.findOneAndUpdate(
    { campaignId: c._id, phone, companyId: c.companyId },
    { $set: { name: String(req.body?.name || "Test").slice(0, 80), isTest: true, status: "pending", error: undefined }, $inc: { attempts: 1 } },
    { upsert: true, new: true }
  );

  const r = await sendTest(c, rec);
  rec.set({ status: r.ok ? "sent" : "failed", error: r.ok ? undefined : r.error, sentAt: r.ok ? new Date() : undefined });
  await rec.save();

  res.locals.action = "Test campaign";
  res.locals.item = `${c.name} · ${phone} · ${r.ok ? "sent" : "failed"}`;
  res.json({ ok: r.ok, status: rec.status, error: r.error, sent: r.ok ? 1 : 0, failed: r.ok ? 0 : 1, left: 0 });
}));

export default r;
