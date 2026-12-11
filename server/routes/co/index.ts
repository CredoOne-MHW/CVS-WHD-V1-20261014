import { Router } from "express";
import { normaliseAsk, scoreWithReasons, WEIGHTS as ASK_WEIGHTS, MAX_FIT as ASK_MAX_FIT } from "@shared/scoring";
import { forgetAsk } from "../../lib/intake";
import { normalise as normaliseForm } from "@shared/formspec";
import multer from "multer";
import { ctxUpload } from "../../lib/context";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { z } from "zod";
import mongoose, { Types } from "mongoose";
import * as XLSX from "xlsx";
import { Lead, Connector, IntakeEvent, Job, Company, User, Webhook, Otp, AiAgent, AiAllocation, CompanyAgent, Role, Plan, AiProvider, AiUsage, Subscription, SubscriptionCycle, SubscriptionPlan, ConnectorKey, AiEndpoint, EndpointKey } from "../../models";
import { can, requireScope, tenant, invalidateAuth, permOf } from "../../middleware/auth";
import { h, parse, notFound, badRequest, forbidden, paging, dateRange, escapeRegex, HttpError } from "../../lib/http";
import { upsertLead, mapFields, runEvent, INTAKE_MAX_ATTEMPTS } from "../../lib/intake";
import { dispatch, fireEvent } from "../../lib/whatsapp";
import { parseSheet, leadTemplateBuffer, extractText, KB_EXTENSIONS } from "../../lib/files";
import { putObject, deleteObject, folderFor, companyFolder, relayoutCompany } from "../../lib/s3";
import { encrypt, decrypt, randomKey, sha256, maskSecret } from "../../lib/crypto";
import { chat, walletFor } from "../../lib/ai";
import { renewAllocations, billingAlert, enrichCycles, refreshIfStale } from "../../lib/billing";
import { currentDb } from "../../lib/context";
import { enqueue, pump, defineJob, jobView, saveFile, readFile, deleteFile } from "../../lib/jobs";
import { overview, recommendations, sendInsights } from "../../lib/insights";
import { splitKeywords } from "../../../shared/text";
import { assertPublicUrl } from "../../lib/net";
import { baseUrl, companyBaseUrl } from "../../lib/baseurl";
import { apolloEnrich, personToLead, istDay, spentToday } from "../../lib/apollo";
import { mcpSession } from "../../lib/mcp";
import { runPull, PULL_TYPES, wooBase } from "../../lib/pull";
import { suppress, fromProspecting } from "../../lib/suppress";
import { testProspect, runProspectNow, BLOCKED_SITES } from "../../lib/prospect";
import ssoRoutes from "./sso";
import chatRoutes from "./chat";
import campaignRoutes from "./campaigns";
import { disconnect as ssoDisconnect } from "../../lib/oauth";
import { isSsoType } from "../../../shared/sso";
import clientRoutes, { businessBody, applyBusiness, safeLead, assertServices, applyServiceLines, syncPlanLicenses, serviceLinesBody } from "./clients";
import { linesOf } from "../../../shared/clients";
import { promoteClients } from "../../lib/clients";
import { dpdpRoutes } from "../dpdp";
import { mobileRoutes } from "../mobile";
import { webhookRoutes, waLogRoutes, activityRoutes, roleRoutes } from "../shared";
import { reportRoutes } from "../reports";
import { assistantChat, assistantInfo, withAgentDb, endpointChat, testChat } from "../../lib/agentic";
import { companyTables, countTable } from "../../lib/reports";
import { rateLimit, invalidate, cached } from "../../lib/cache";
import { publicBranding, tenantUrls } from "../../lib/tenant";
import { LEAD_STATUSES, LOST_REASONS, LOST_STATUS, WON_STATUS, CONNECTOR_TYPES, normalizePhone } from "../../../shared/constants";

const r = Router();
r.use(requireScope("company"));
// connector edits must reach the public intake cache immediately
r.use("/integrations", (req, res, next) => {
  if (req.method !== "GET") res.on("finish", () => invalidate("conn:").catch(() => undefined));
  next();
});
// Vercel caps request bodies at ~4.5 MB; keep uploads under that.
r.use(clientRoutes); // Client module + service master
r.use(chatRoutes); // Chats: one-to-one, groups, notices, push devices
r.use(campaignRoutes); // Campaign: WhatsApp and phone
import homeRoutes from "./home";
r.use(ssoRoutes); // sign-in connectors (Facebook, Instagram, LinkedIn, Google Sheets)

const upload = ctxUpload(multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 10 } }));
const oid = (s: string) => new mongoose.Types.ObjectId(s);

/* ───────────── Dashboard ───────────── */
r.get("/dashboard", can("dashboard", "read"), h(async (req, res) => {
  const cid = oid(req.auth!.companyId!);
  const days = Math.min(365, parseInt(String(req.query.days)) || 30);
  const since = new Date(Date.now() - days * 86400_000);
  const base = { companyId: cid, deletedAt: null };
  const startToday = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00+05:30");
  const [funnel, sources, lost, trend, today, dueFollowups, total, recent] = await Promise.all([
    Lead.aggregate([{ $match: { ...base, createdAt: { $gte: since } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    Lead.aggregate([
      { $match: { ...base, createdAt: { $gte: since } } },
      { $group: { _id: "$source", n: { $sum: 1 }, won: { $sum: { $cond: [{ $eq: ["$status", WON_STATUS] }, 1, 0] } } } },
      { $sort: { n: -1 } },
    ]),
    Lead.aggregate([{ $match: { ...base, status: LOST_STATUS, updatedAt: { $gte: since } } }, { $group: { _id: "$lostReason", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Lead.aggregate([
      { $match: { ...base, createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } }, n: { $sum: 1 }, won: { $sum: { $cond: [{ $eq: ["$status", WON_STATUS] }, 1, 0] } } } },
      { $sort: { _id: 1 } },
    ]),
    Lead.countDocuments({ ...base, createdAt: { $gte: startToday } }),
    Lead.find({ ...base, $or: [{ status: "Follow-ups needed" }, { nextFollowUpAt: { $lte: new Date(Date.now() + 86400_000) } }], status: { $nin: [LOST_STATUS, WON_STATUS] } }).sort({ nextFollowUpAt: 1, updatedAt: 1 }).limit(8).select("name phone whatsapp status nextFollowUpAt source").lean(),
    Lead.countDocuments({ ...base, createdAt: { $gte: since } }),
    Lead.find(base).sort({ createdAt: -1 }).limit(6).select("name source status createdAt").lean(),
  ]);
  const won = funnel.find((f: any) => f._id === WON_STATUS)?.n || 0;
  const lostN = funnel.find((f: any) => f._id === LOST_STATUS)?.n || 0;
  const untouched = funnel.find((f: any) => f._id === "New")?.n || 0;
  res.json({ days, total, today, won, lost: lostN, untouched, conversion: total ? +((won / total) * 100).toFixed(1) : 0, funnel, sources, lostReasons: lost, trend, dueFollowups, recent });
}));

/** Intelligent dashboard: the whole organisation at a glance, compared with the previous period, with signals. */
r.get("/dashboard/overview", can("dashboard", "read"), h(async (req, res) => {
  const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  // the same numbers for 30 s: refreshes from several screens/tabs don't re-run every aggregation
  res.json(await cached(`dash:${req.auth!.companyId}:${days}`, 30, () => overview(req.auth!.companyId!, days)));
}));

/** AI recommendations from the live numbers (regenerated when the numbers change; rules if no AI model). */
r.post("/dashboard/insights", can("dashboard", "read"), h(async (req, res) => {
  const b = parse(z.object({ days: z.coerce.number().optional(), force: z.boolean().optional() }), req.body);
  const days = [7, 30, 90, 365].includes(Number(b.days)) ? Number(b.days) : 30;
  if (b.force && !(await rateLimit(`insights:${req.auth!.companyId}`, 12, 3600))) throw new HttpError(429, "Recommendations were regenerated many times this hour — try again later.");
  const o = await cached(`dash:${req.auth!.companyId}:${days}`, 30, () => overview(req.auth!.companyId!, days));
  res.json(await recommendations(req.auth!.companyId!, o, { force: b.force, userId: req.auth!.userId }));
}));

/** Share the snapshot + recommendations on WhatsApp now, through every active "AI insights" webhook. */
r.post("/dashboard/share", can("dashboard", "read"), h(async (req, res) => {
  const b = parse(z.object({ days: z.coerce.number().optional() }), req.body);
  const days = [7, 30, 90, 365].includes(Number(b.days)) ? Number(b.days) : 30;
  const r2 = await sendInsights(req.auth!.companyId!, days, { trigger: "manual", by: req.auth!.email });
  if (!r2.sent) throw new HttpError(424, r2.reason || "No active webhook for “AI insights & recommendations”. Create one in Settings › WhatsApp Webhook.");
  res.locals.action = "Share insights";
  res.json(r2);
}));

/* ───────────── Leads ───────────── */
const leadBody = z.object({
  name: z.string().max(150).optional().default(""),
  companyName: z.string().max(200).optional(),
  whatsapp: z.string().optional().or(z.literal("")),
  phone: z.string().optional().or(z.literal("")),
  email: z.string().email().optional().or(z.literal("")),
  address: z.string().max(500).optional(),
  comments: z.string().max(5000).optional(),
  source: z.string().max(60).optional(),
  campaign: z.string().max(120).optional(),
  medium: z.string().max(60).optional(),
  referral: z.string().max(500).optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  nextFollowUpAt: z.coerce.date().optional().nullable(),
  consentWhatsapp: z.boolean().optional(),
  services: z.array(z.string().max(80)).max(30).optional(),
  serviceLines: serviceLinesBody.optional(),
  business: businessBody.optional(),
});

const exportRow = (l: any) => ({
    Name: l.name || "NA", "Company Name": l.companyName || "NA", "WhatsApp No": l.whatsapp || "NA", "Phone No": l.phone || "NA", Email: l.email || "NA", Address: l.address || "NA", Comments: l.comments || "NA", Source: l.source, Campaign: l.campaign || "NA", Medium: l.medium || "NA", Referral: l.referral || "NA", "Profile / post": l.profileUrl || "NA", Status: l.status, "Lost reason": l.lostReasonOther || l.lostReason, Score: l.score, Service: linesOf(l).map((x) => `${x.service} × ${x.licenses}`).join(", ") || "NA", "Company GST": l.business?.gst || "NA", "Trade licence": l.business?.tradeLicence || "NA", "Company PAN": l.business?.pan || "NA", "Registered address": l.business?.registeredAddress || "NA", "Communication address": l.business?.communicationAddress || "NA", "Owner email": l.business?.ownerEmail || "NA", "Owner number": l.business?.ownerPhone || "NA", "Owner PAN": l.business?.ownerPan || "NA", "Owner Aadhaar": l.business?.ownerAadhaarLast4 ? `XXXX XXXX ${l.business.ownerAadhaarLast4}` : "NA", "Created (IST)": new Date(l.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
});

function leadQuery(req: any) {
  const q: any = { ...tenant(req), deletedAt: null, isClient: { $ne: true }, ...dateRange(req.query) }; // clients live in the Client module
  if (req.query.service) q.services = String(req.query.service);
  if (req.query.status) q.status = { $in: String(req.query.status).split(",") };
  if (req.query.source) q.source = { $in: String(req.query.source).split(",") };
  if (req.query.campaign) q.campaign = req.query.campaign;
  if (req.query.q) {
    const rx = { $regex: escapeRegex(String(req.query.q)), $options: "i" };
    q.$or = [{ name: rx }, { companyName: rx }, { phone: rx }, { whatsapp: rx }, { email: rx }, { comments: rx }, { address: rx }];
  }
  return q;
}

r.get("/leads/meta", can("leads", "read"), h(async (req, res) => {
  const sources = await Lead.distinct("source", { ...tenant(req), deletedAt: null });
  const campaigns = await Lead.distinct("campaign", { ...tenant(req), deletedAt: null });
  /**
   * `lostStatus` is additive, for the app.
   *
   * Knowing the list is not enough to behave correctly: one status in it demands a reason, and a client
   * that hardcodes *which* one has copied the rule even if it no longer copies the list. Naming it here
   * leaves the server the only place that knows, which is the whole point of this endpoint.
   */
  res.json({ statuses: LEAD_STATUSES, lostReasons: LOST_REASONS, lostStatus: LOST_STATUS, wonStatus: WON_STATUS, sources, campaigns: campaigns.filter(Boolean) });
}));

r.get("/leads", can("leads", "read"), h(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const q = leadQuery(req);
  const sort: any = req.query.sort === "score" ? { score: -1, _id: -1 } : req.query.sort === "updated" ? { updatedAt: -1, _id: -1 } : { createdAt: -1, _id: -1 }; // _id breaks ties → no repeated or skipped rows between pages
  const [items, total, counts] = await Promise.all([
    Lead.find(q).sort(sort).skip(skip).limit(limit).select("-attribution.raw -remarks -business.ownerAadhaarEnc").lean(),
    Lead.countDocuments(q),
    Lead.aggregate([{ $match: { companyId: oid(req.auth!.companyId!), deletedAt: null, isClient: { $ne: true } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  res.json({ items, total, page, limit, counts: Object.fromEntries(counts.map((c: any) => [c._id, c.n])) });
}));

r.get("/leads/template.:fmt", can("leads:import", "create"), (req, res) => {
  const fmt = req.params.fmt === "csv" ? "csv" : "xlsx";
  res.setHeader("Content-Disposition", `attachment; filename="lead-import-template.${fmt}"`);
  res.setHeader("Content-Type", fmt === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.send(leadTemplateBuffer(fmt));
});

r.get("/leads/export.csv", can("leads:export", "read"), h(async (req, res) => {
  const rows = await Lead.find(leadQuery(req)).sort({ createdAt: -1 }).limit(5_000).lean(); // larger exports: POST /leads/export (background job)
  const data = rows.map(exportRow);
  res.locals.logRead = true;
  res.locals.action = "Export";
  res.setHeader("Content-Disposition", `attachment; filename="leads-${Date.now()}.csv"`);
  res.setHeader("Content-Type", "text/csv");
  res.send(XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(data)));
}));

r.get("/leads/:id", can("leads", "read"), h(async (req, res) => {
  const lead = await Lead.findOne({ _id: req.params.id, ...tenant(req), deletedAt: null }).lean();
  if (!lead) throw notFound();
  res.json(safeLead(lead));
}));

r.post("/leads", can("leads", "create"), h(async (req, res) => {
  const b = parse(leadBody, req.body);
  const { business, services, serviceLines, ...rest } = b;
  const lines = serviceLines || services?.map((s) => ({ service: s, licenses: 1 }));
  if (lines) await assertServices(req.auth!.companyId, lines.map((l) => l.service)); // validate before saving anything
  const { lead, created } = await upsertLead(req.auth!.companyId!, { ...rest, source: b.source || "manual", consent: b.consentWhatsapp != null ? { whatsapp: b.consentWhatsapp, text: "Recorded by staff" } : undefined } as any, { by: req.auth!.name });
  if (business || lines) {
    if (lines) await applyServiceLines(lead, lines);
    applyBusiness(lead, business);
    await lead.save();
    if (lines) await syncPlanLicenses(lead);
  }
  const moved = lead.status === WON_STATUS ? await promoteClients(lead.companyId, [lead._id]) : [];
  res.locals.item = lead.name || lead.phone;
  res.status(created ? 201 : 200).json({ lead: safeLead(lead), created, client: moved[0] });
}));

/** Edit, including status change with mandatory lost reason + remark trail. */
r.put("/leads/:id", can("leads", "update"), h(async (req, res) => {
  const b = parse(leadBody.extend({ remark: z.string().max(2000).optional(), lostReason: z.enum(LOST_REASONS).optional(), lostReasonOther: z.string().max(500).optional() }), req.body);
  const lead = await Lead.findOne({ _id: req.params.id, ...tenant(req), deletedAt: null });
  if (!lead) throw notFound();
  const from = lead.status;
  if (b.status === LOST_STATUS) {
    if (!b.lostReason) throw badRequest("Select a lost reason");
    if (b.lostReason === "Other" && !b.lostReasonOther?.trim()) throw badRequest("Describe the reason");
  }
  const { remark, consentWhatsapp, business, services, serviceLines, ...fields } = b;
  // a partial update (e.g. the Status dropdown sends only { status }) must not blank fields it didn't send
  for (const k of Object.keys(fields)) if (!(k in (req.body || {}))) delete (fields as any)[k];
  if (fields.phone) fields.phone = normalizePhone(fields.phone);
  if (fields.whatsapp) fields.whatsapp = normalizePhone(fields.whatsapp);
  lead.set(fields);
  if (serviceLines) await applyServiceLines(lead, serviceLines);
  else if (services) await applyServiceLines(lead, services.map((sv) => ({ service: sv, licenses: linesOf(lead).find((l) => l.service.toLowerCase() === sv.toLowerCase())?.licenses || 1 })));
  applyBusiness(lead, business);
  if (b.status && b.status !== LOST_STATUS) lead.set({ lostReason: undefined, lostReasonOther: undefined });
  if (consentWhatsapp != null) lead.consent = { ...(lead.consent || {}), whatsapp: consentWhatsapp, text: "Updated by staff", capturedAt: new Date() };
  if (remark || (b.status && b.status !== from)) {
    lead.remarks.push({ by: req.auth!.name, text: remark || (b.status === LOST_STATUS ? `Lost: ${b.lostReason === "Other" ? b.lostReasonOther : b.lostReason}` : ""), statusFrom: b.status && b.status !== from ? from : undefined, statusTo: b.status && b.status !== from ? b.status : undefined });
  }
  await lead.save();
  if (serviceLines || services) await syncPlanLicenses(lead);
  res.locals.item = lead.name || lead.phone;
  if (b.status && b.status !== from && lead.whatsapp && lead.consent?.whatsapp !== false) { // never message someone who hasn't opted in
    const c = await Company.findById(lead.companyId).lean<any>();
    fireEvent("company", req.auth!.companyId, "lead_status_changed", { phone: lead.whatsapp, name: lead.name, company: c?.name, message: `Hi ${lead.name || ""}, your request with ${c?.name} is now: ${b.status}.`, params: { status: b.status, previous: from } }).catch(() => undefined);
  }
  // "Converted / Service Initiated" → the lead moves to the Client module with a Client ID
  const moved = b.status === WON_STATUS && !lead.isClient ? await promoteClients(lead.companyId, [lead._id]) : [];
  res.json({ ...safeLead(lead), ...(moved[0] ? { isClient: true, clientCode: moved[0].clientCode, movedToClients: true } : {}) });
}));

r.post("/leads/bulk-status", can("leads:bulk", "update"), h(async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.string()).min(1).max(500), status: z.enum(LEAD_STATUSES), lostReason: z.enum(LOST_REASONS).optional(), lostReasonOther: z.string().optional() }), req.body);
  if (b.status === LOST_STATUS && !b.lostReason) throw badRequest("Select a lost reason");
  const r2 = await Lead.updateMany(
    { _id: { $in: b.ids }, ...tenant(req), deletedAt: null },
    { $set: { status: b.status, lostReason: b.lostReason, lostReasonOther: b.lostReasonOther }, $push: { remarks: { at: new Date(), by: req.auth!.name, text: "Bulk status update", statusTo: b.status } } }
  );
  const moved = b.status === WON_STATUS ? await promoteClients(req.auth!.companyId, b.ids.filter((x) => mongoose.isValidObjectId(x))) : [];
  res.locals.item = `${r2.modifiedCount} leads`;
  res.json({ updated: r2.modifiedCount, movedToClients: moved.length });
}));

/**
 * Fill in what Apollo knows about one lead.
 *
 * **This spends one of the company's Apollo credits per press**, so it is a button somebody chooses to
 * press rather than anything automatic, and it counts against the same daily cap as the scheduled pull.
 * A company that has set a cap of fifty a day means fifty, however the credits are spent.
 *
 * What it writes is deliberately narrow: blanks are filled and custom fields are added, and **a value
 * already on the lead is never overwritten.** Somebody typed that, or a customer said it on a call;
 * a database's guess does not get to replace it.
 */
r.post("/leads/:id/enrich", can("leads", "update"), h(async (req, res) => {
  const lead = await Lead.findOne({ _id: req.params.id, ...tenant(req), deletedAt: null });
  if (!lead) throw notFound();

  const c = await Connector.findOne({ ...tenant(req), type: "apollo", active: true });
  if (!c) throw badRequest("Connect Apollo.io first — Integration › Apollo.io");
  const key = decrypt(c.secretEnc);
  if (!key) throw badRequest("Add your Apollo API key in Integration › Apollo.io");

  const o = c.config || {};
  const cap = Math.max(0, Number(o.dailyCap ?? 50));
  if (spentToday(o.spend) >= cap)
    throw badRequest(`Today's Apollo limit of ${cap} is used up. Raise it in Integration › Apollo.io, or try tomorrow.`);

  const domain = String(lead.email || "").split("@")[1];
  const ident = { email: lead.email || undefined, name: lead.name || undefined, domain: lead.companyName && !lead.email ? undefined : domain };
  if (!ident.email && !(ident.name && lead.companyName)) throw badRequest("Apollo needs an email, or a name and a company, to find somebody");

  /* counted before the call, so a crash cannot leave a credit spent and unrecorded */
  const day = istDay();
  const before = o.spend && o.spend.day === day ? Number(o.spend.enriched || 0) : 0;
  await Connector.updateOne({ _id: c._id }, { $set: { "config.spend": { day, enriched: before + 1 } } });

  const { person, organization } = await apolloEnrich(key, { ...ident, name: ident.email ? undefined : ident.name }, !!o.revealPersonalEmails);
  if (!person) {
    res.locals.action = "Enrich lead";
    res.locals.item = `${lead.name || lead.phone} · no match`;
    return res.json({ ok: false, matched: false, message: "Apollo has nobody matching this lead." });
  }

  const found = personToLead(person, organization, lead.source || "apollo");
  const filled: string[] = [];
  for (const f of ["email", "companyName", "address"] as const) {
    if (!String((lead as any)[f] || "").trim() && found[f]) {
      (lead as any)[f] = found[f];
      filled.push(f);
    }
  }
  const extras = Object.fromEntries(Object.entries(found.customFields).filter(([, v]) => v !== undefined));
  if (Object.keys(extras).length) {
    lead.customFields = { ...(lead.customFields || {}), ...extras };
    lead.markModified("customFields");
  }
  await lead.save();

  res.locals.action = "Enrich lead";
  res.locals.item = `${lead.name || lead.phone} · ${person.email_status || "matched"}`;
  res.json({ ok: true, matched: true, confidence: person.match_confidence, filled, fields: Object.keys(extras), creditsSpent: 1, capLeft: Math.max(0, cap - (before + 1)) });
}));

r.post("/leads/:id/reminder", can("leads", "update"), h(async (req, res) => {
  const b = parse(z.object({ message: z.string().min(1).max(4000), webhookId: z.string().optional(), nextFollowUpAt: z.coerce.date().optional() }), req.body);
  const lead = await Lead.findOne({ _id: req.params.id, ...tenant(req), deletedAt: null });
  if (!lead) throw notFound();
  const phone = lead.whatsapp || lead.phone;
  if (!phone) throw badRequest("Lead has no WhatsApp / phone number");
  const company = await Company.findById(lead.companyId).lean<any>();
  const ctx = { phone, name: lead.name, company: company?.name, message: b.message.replace(/\{\{\s*name\s*\}\}/g, lead.name || ""), params: { lead_id: String(lead._id), status: lead.status } };
  let result: any;
  if (b.webhookId) {
    const hook = await Webhook.findOne({ _id: b.webhookId, companyId: req.auth!.companyId, active: true }).lean();
    if (!hook) throw notFound("Webhook not found or inactive");
    result = { results: await dispatch(hook, ctx, { scope: "company", companyId: req.auth!.companyId, trigger: "manual", triggeredBy: req.auth!.email }) };
  } else result = await fireEvent("company", req.auth!.companyId, "lead_reminder", ctx, "manual", req.auth!.email);
  lead.remarks.push({ by: req.auth!.name, text: `WhatsApp reminder sent: ${b.message.slice(0, 200)}` });
  if (b.nextFollowUpAt) lead.nextFollowUpAt = b.nextFollowUpAt;
  await lead.save();
  res.locals.action = "Reminder";
  res.locals.item = lead.name || phone;
  res.json(result);
}));

/** Step 1 of WhatsApp-OTP delete: send a 6-digit code to the signed-in admin's WhatsApp. */
r.post("/leads/:id/delete-otp", can("leads", "delete"), h(async (req, res) => {
  const lead = await Lead.findOne({ _id: req.params.id, ...tenant(req), deletedAt: null }).lean<any>();
  if (!lead) throw notFound();
  const user = await User.findById(req.auth!.userId).lean<any>();
  const company = await Company.findById(req.auth!.companyId).lean<any>();
  const phone = user?.phone || company?.whatsapp;
  if (!phone) throw badRequest("Add your WhatsApp number to your profile to receive delete OTPs");
  const code = String(crypto.randomInt(100000, 1000000));
  await Otp.deleteMany({ userId: user._id, purpose: "lead_delete", target: String(lead._id) });
  await Otp.create({ userId: user._id, purpose: "lead_delete", target: String(lead._id), codeHash: sha256(`${code}:${user._id}`), expiresAt: new Date(Date.now() + 5 * 60_000) });
  const r2 = await fireEvent("company", req.auth!.companyId, "delete_otp", { phone, name: user.name, company: company?.name, message: `${code} is your OTP to delete lead "${lead.name || lead.phone}". Valid for 5 minutes. Do not share.`, params: { otp: code } }, "auto", req.auth!.email);
  if (!r2.sent) throw new HttpError(424, `Could not send OTP: ${r2.reason || "webhook failed"}. Create an active webhook for the "Delete OTP" event.`);
  res.locals.action = "Delete OTP sent";
  res.json({ sentTo: `••••••${String(phone).slice(-4)}`, expiresInSec: 300 });
}));

/** Step 2: verify OTP and soft-delete. */
r.post("/leads/:id/delete-confirm", can("leads", "delete"), h(async (req, res) => {
  const { otp } = parse(z.object({ otp: z.string().regex(/^\d{6}$/) }), req.body);
  const rec = await Otp.findOne({ userId: req.auth!.userId, purpose: "lead_delete", target: req.params.id, expiresAt: { $gt: new Date() } });
  if (!rec) throw badRequest("OTP expired. Request a new one.");
  if (rec.attempts >= 5) throw badRequest("Too many wrong attempts. Request a new OTP.");
  if (rec.codeHash !== sha256(`${otp}:${req.auth!.userId}`)) {
    rec.attempts += 1;
    await rec.save();
    throw badRequest("Incorrect OTP");
  }
  await rec.deleteOne();
  const lead = await Lead.findOneAndUpdate({ _id: req.params.id, ...tenant(req), deletedAt: null }, { deletedAt: new Date() });
  if (!lead) throw notFound();
  if (fromProspecting(lead)) await suppress(req.auth!.companyId, lead); // never collected again by Public Web Prospecting
  res.locals.action = "Delete (OTP verified)";
  res.locals.item = lead.name || lead.phone;
  res.json({ ok: true });
}));

/** Bulk import from .xlsx/.csv (Manual & Bulk connector). Dedupes against existing leads. */
/**
 * Bulk import runs as a background job (lib/jobs): the file is kept in the company's own database (GridFS), rows are
 * processed in time-boxed slices with a resumable cursor, and the screen polls the progress. Small files usually finish
 * inside the upload request itself (one slice runs straight away).
 */
r.post("/leads/import", can("leads:import", "create"), upload.single("file"), h(async (req, res) => {
  if (!req.file) throw badRequest("Attach a .xlsx or .csv file");
  if (!/\.(xlsx|csv)$/i.test(req.file.originalname)) throw badRequest("Only .xlsx or .csv (save .xls files as .xlsx)");
  const rows = await parseSheet(req.file.buffer, req.file.originalname).catch((e) => {
    throw badRequest(`Couldn't read the file: ${e.message}`);
  });
  if (!rows.length) throw badRequest("No rows found");
  if (rows.length > 5000) throw badRequest("Max 5,000 rows per file");
  const db = currentDb();
  const fileId = await saveFile(db, req.file.originalname, req.file.buffer, req.file.mimetype || "application/octet-stream");
  // the same file uploaded twice within a minute by the same user is one job (double-click / retry safe)
  const idem = `import:${req.auth!.companyId}:${req.auth!.userId}:${crypto.createHash("sha256").update(req.file.buffer).digest("hex").slice(0, 24)}:${Math.floor(Date.now() / 60_000)}`;
  const job: any = await enqueue("leads.import", { fileId, fileName: req.file.originalname, source: String(req.body.source || "bulk_import"), campaign: req.body.campaign ? String(req.body.campaign) : undefined, by: req.auth!.name, total: rows.length }, { companyId: req.auth!.companyId, idemKey: idem, createdBy: req.auth!.email });
  await pump({ budgetMs: 8_000, jobId: job._id, sliceMs: 7_000 });
  res.locals.action = "Import";
  res.locals.item = `${req.file.originalname} (${rows.length} rows)`;
  res.status(202).json(jobView(await Job.findById(job._id).lean()));
}));

/** Reads the template's "Service / product" and "Qty" columns: "A, B" with "2, 1" (or one number for all). */
function serviceLinesFromRow(row: any): { service: string; licenses: number }[] {
  const pick = (names: string[]) => {
    const key = Object.keys(row || {}).find((k) => names.includes(k.toLowerCase().replace(/[\s\-\/]+/g, "_").replace(/_+/g, "_")));
    return key ? String(row[key] ?? "").trim() : "";
  };
  const svc = pick(["service_product", "service", "services", "product", "service_or_product"]);
  if (!svc) return [];
  const lic = pick(["no_of_licenses", "licenses", "licences", "no_of_licences", "qty", "quantity"]);
  const counts = lic.split(/[,;|]/).map((x) => parseInt(x.trim(), 10));
  return svc
    .split(/[,;|]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((service, i) => ({ service, licenses: Math.max(1, Number.isFinite(counts[i]) ? counts[i] : Number.isFinite(counts[0]) ? counts[0] : 1) }));
}

defineJob("leads.import", async (p, st, ctx) => {
  const db = currentDb();
  const chunks: Buffer[] = [];
  for await (const c of readFile(db, p.fileId)) chunks.push(c as Buffer);
  const rows = await parseSheet(Buffer.concat(chunks), p.fileName);
  const s = st || { i: 0, created: 0, merged: 0, failed: 0, errors: [] as { row: number; error: string }[], batchId: randomKey(6) };
  const companyId = String(ctx.job.companyId);
  const one = async (i: number) => {
    try {
      const m = mapFields(rows[i]);
      // idempotent: upsertLead merges by phone/email, so a slice that is re-run never creates duplicates
      const r2 = await upsertLead(companyId, { ...m, source: m.source || p.source, campaign: m.campaign || p.campaign, customFields: { importBatch: s.batchId } }, { by: p.by, notify: false });
      r2.created ? s.created++ : s.merged++;
      // "Service / product" + "Qty" columns — the lead is kept even when a service name is unknown
      const lines = serviceLinesFromRow(rows[i]);
      if (lines.length) {
        try {
          await applyServiceLines(r2.lead, lines);
          await r2.lead.save();
          await syncPlanLicenses(r2.lead);
        } catch (e: any) {
          if (s.errors.length < 50) s.errors.push({ row: i + 2, error: `Lead saved, services skipped — ${e.message}` });
        }
      }
    } catch (e: any) {
      s.failed++;
      if (s.errors.length < 50) s.errors.push({ row: i + 2, error: e.message });
    }
  };
  // up to 6 rows at a time; rows sharing a phone / email never run together, so in-file duplicates still merge
  const keyOf = (r: any) => {
    const m = mapFields(r);
    return [normalizePhone(m.whatsapp || ""), normalizePhone(m.phone || ""), String(m.email || "").toLowerCase()].filter(Boolean);
  };
  while (s.i < rows.length && ctx.timeLeft() > 2500) {
    const batch: number[] = [];
    const keys = new Set<string>();
    for (let i = s.i; i < rows.length && batch.length < 6; i++) {
      const k = keyOf(rows[i]);
      if (k.some((x) => keys.has(x))) break;
      k.forEach((x) => keys.add(x));
      batch.push(i);
    }
    await Promise.all(batch.map(one));
    s.i += batch.length;
    if (Math.floor(s.i / 100) !== Math.floor((s.i - batch.length) / 100)) await ctx.progress(s.i, rows.length);
  }
  await ctx.progress(s.i, rows.length);
  if (s.i < rows.length) return { done: false, state: s };
  await deleteFile(db, p.fileId);
  return { done: true, result: { total: rows.length, created: s.created, merged: s.merged, failed: s.failed, errors: s.errors } };
}, { maxAttempts: 5 });

/** Large exports also run as a job: the CSV is written to the company's own database and downloaded from there. */
r.post("/leads/export", can("leads:export", "read"), h(async (req, res) => {
  const q = { ...req.query };
  const job: any = await enqueue("leads.export", { query: q, by: req.auth!.email }, { companyId: req.auth!.companyId, createdBy: req.auth!.email });
  await pump({ budgetMs: 8_000, jobId: job._id, sliceMs: 7_500 });
  res.locals.logRead = true;
  res.locals.action = "Export";
  res.status(202).json(jobView(await Job.findById(job._id).lean()));
}));

defineJob("leads.export", async (p, st, ctx) => {
  const filter = leadQuery({ query: p.query, auth: { companyId: String(ctx.job.companyId) } } as any);
  const s = st || { lastId: null as string | null, parts: [] as string[], n: 0, total: 0 };
  if (!s.total) s.total = Math.min(50_000, await Lead.countDocuments(filter));
  // page by _id (stable, index-friendly), 2,000 rows at a time, each page saved as one CSV part
  while (s.n < s.total && ctx.timeLeft() > 3000) {
    const page = await Lead.find({ ...filter, ...(s.lastId ? { _id: { $lt: new Types.ObjectId(s.lastId) } } : {}) }).sort({ _id: -1 }).limit(Math.min(2000, s.total - s.n)).lean<any[]>();
    if (!page.length) break;
    const csv = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(page.map(exportRow), { skipHeader: s.n > 0 }));
    s.parts.push(await saveFile(currentDb(), `part-${s.parts.length}.csv`, Buffer.from((s.n > 0 ? "\n" : "") + csv), "text/csv"));
    s.n += page.length;
    s.lastId = String(page[page.length - 1]._id);
    await ctx.progress(s.n, s.total);
    if (page.length < 2000) break;
  }
  if (s.n < s.total && ctx.timeLeft() <= 3000) return { done: false, state: s };
  // stitch the parts into one file
  const db = currentDb();
  const all: Buffer[] = [];
  for (const id of s.parts) {
    for await (const c of readFile(db, id)) all.push(c as Buffer);
    await deleteFile(db, id);
  }
  const fileId = await saveFile(db, `leads-${Date.now()}.csv`, Buffer.concat(all.length ? all : [Buffer.from("Name\n")]), "text/csv");
  return { done: true, result: { fileId, rows: s.n, fileName: `leads-${new Date().toISOString().slice(0, 10)}.csv` } };
}, { maxAttempts: 4 });

/** Job progress (and a nudge: one more slice runs while someone is watching). Only the company's own jobs. */
r.get("/jobs/:id", h(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound();
  const own = { _id: req.params.id, companyId: new Types.ObjectId(req.auth!.companyId!) };
  let j = await Job.findOne(own).lean<any>();
  if (!j) throw notFound();
  if (j.status === "queued" || (j.status === "running" && new Date(j.lockedUntil) < new Date())) {
    await pump({ budgetMs: 8_000, jobId: j._id, sliceMs: 7_000 });
    j = await Job.findOne(own).lean<any>();
  }
  res.json(jobView(j));
}));

r.get("/jobs/:id/download", h(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound();
  const j = await Job.findOne({ _id: req.params.id, companyId: new Types.ObjectId(req.auth!.companyId!), status: "done" }).lean<any>();
  if (!j?.result?.fileId) throw notFound();
  if (j.type === "leads.export" && !req.auth!.perms.leads?.read) throw forbidden();
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${j.result.fileName || "export.csv"}"`);
  res.locals.logRead = true;
  res.locals.action = "Download export";
  readFile(currentDb(), j.result.fileId).on("error", () => res.end()).pipe(res);
}));

/* ───────────── Integrations / Connectors ───────────── */
/** Platforms that can't sign or send headers get one self-authenticating Lead URL: …/intake/<key>/<token> */
const TOKEN_URL_TYPES = ["indiamart", "justdial", "sulekha", "shopify"];
const serializeConnector = (c: any, base: string) => ({
  ...c,
  secretEnc: undefined,
  prospectSeen: undefined,
  prospect: c.prospect ? { queued: c.prospect.queue?.length || 0, seededAt: c.prospect.seededAt, workedAt: c.prospect.workedAt, today: c.prospect.today, log: c.prospect.log || [] } : undefined,
  secretMasked: maskSecret(decrypt(c.secretEnc)),
  endpoint: `${base}/api/intake/${c.key}`,
  formUrl: c.type === "qr_campaign" ? `${base}/f/${c.key}` : undefined,
  configSecretEnc: undefined,
  // sign-in connectors: tokens never leave the server
  oauth: c.oauth ? { provider: c.oauth.provider, account: c.oauth.account, status: c.oauth.status, error: c.oauth.error, expiresAt: c.oauth.expiresAt, connectedAt: c.oauth.connectedAt, connectedBy: c.oauth.connectedBy, scopes: c.oauth.scopes } : undefined,
  sso: c.sso ? { ...c.sso, pages: (c.sso.pages || []).map((p: any) => ({ id: p.id, name: p.name, ig: p.ig, subscribed: p.subscribed, error: p.error })) } : undefined,
  platformKeyMasked: c.configSecretEnc ? maskSecret(decrypt(c.configSecretEnc)) : undefined,
  // push platforms (IndiaMART, JustDial, Sulekha) get one self-authenticating URL: …/intake/<key>/<token>
  pushUrlMasked: TOKEN_URL_TYPES.includes(c.type) ? `${base}/api/intake/${c.key}/${maskSecret(decrypt(c.secretEnc))}` : undefined,
});

r.get("/integrations", can("integrations", "read"), h(async (req, res) => {
  const [list, base] = await Promise.all([Connector.find(tenant(req)).sort({ createdAt: 1 }).lean(), companyBaseUrl(req)]);
  const failed = await IntakeEvent.aggregate([{ $match: { companyId: oid(req.auth!.companyId!), status: { $in: ["failed", "dead"] } } }, { $group: { _id: "$connectorId", n: { $sum: 1 } } }]);
  const f = Object.fromEntries(failed.map((x: any) => [String(x._id), x.n]));
  res.json({ types: CONNECTOR_TYPES, connectors: list.map((c: any) => ({ ...serializeConnector(c, base), pendingRetries: f[String(c._id)] || 0 })) });
}));

const connectorBody = z.object({
  type: z.enum(CONNECTOR_TYPES.map((t) => t.type) as [string, ...string[]]),
  name: z.string().min(2).max(100),
  defaultSource: z.string().max(60).optional(),
  defaultCampaign: z.string().max(120).optional(),
  defaultMedium: z.string().max(60).optional(),
  fieldMap: z.record(z.string()).optional(),
  secret: z.string().max(500).optional(), // our API key / push token, or Meta page token / Google key / MCP token; generated if blank
  platformKey: z.string().trim().max(500).optional(), // IndiaMART Pull API key / TradeIndia key (encrypted)
  active: z.boolean().optional(),
  authMode: z.literal("key").optional(), // older website-form / WhatsApp connectors: switch to API-key-only
  config: z.record(z.any()).optional(), // validated per type below
});

/** Per-type settings. Platform credentials go in `platformKey` (stored encrypted), never in `config`. */
const tradeIndiaCfg = z.object({ userId: z.string().trim().min(1).max(40), profileId: z.string().trim().min(1).max(40) });
const googleAdsCfg = z.object({
  // optional: show campaign names instead of numeric IDs on leads ({ "21456789012": "Home collection – Kolkata" })
  campaignNames: z.record(z.string().regex(/^\d{1,20}$/), z.string().trim().max(120)).default({}),
});
const shopEvents = z.array(z.enum(["checkouts", "customers", "orders"])).max(3).default(["checkouts", "customers", "orders"]);
const shopifyCfg = z.object({ events: shopEvents, ordersAsConverted: z.boolean().default(true) });
const wooCfg = z
  .object({
    siteUrl: z.string().trim().max(300).optional().or(z.literal("")),
    consumerKey: z.string().trim().regex(/^ck_[A-Za-z0-9]{20,80}$/, "Consumer key starts with ck_").optional().or(z.literal("")),
    events: z.array(z.enum(["customers", "orders"])).max(2).default(["customers", "orders"]),
    ordersAsConverted: z.boolean().default(true),
  })
  .refine((c) => !c.consumerKey || !!c.siteUrl, { message: "Enter your store URL to use the REST API keys", path: ["siteUrl"] });
const domain = z.string().trim().toLowerCase().regex(/^(?:www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter a domain like example.com");
const prospectCfg = z
  .object({
    keywords: z.array(z.string().trim().min(2).max(80)).min(1, "Add at least one keyword").max(20),
    location: z.string().trim().max(80).optional().or(z.literal("")),
    sources: z.object({ web: z.boolean().default(false), feeds: z.boolean().default(false), bluesky: z.boolean().default(false) }),
    searchProvider: z.enum(["brave", "serpapi"]).default("brave"),
    freshness: z.enum(["day", "week"]).default("day"),
    feedUrls: z.array(z.string().trim().url().max(500)).max(30).default([]),
    blueskyHandle: z.string().trim().transform((v) => v.replace(/^@/, "")).pipe(z.string().max(120)).optional().or(z.literal("")),
    excludeDomains: z.array(domain).max(50).default([]),
    aiAgentId: z.string().regex(/^[a-f0-9]{24}$/, "Choose the AI model"),
    minIntent: z.enum(["high", "medium", "low"]).default("medium"),
    maxPerRun: z.number().int().min(5).max(100).default(30),
    requireContact: z.boolean().default(false),
    retentionDays: z.number().int().min(0).max(730).default(90),
  })
  .refine((c) => c.sources.web || c.sources.feeds || c.sources.bluesky, { message: "Switch on at least one source", path: ["sources"] })
  .refine((c) => !c.sources.feeds || c.feedUrls.length > 0, { message: "Add at least one feed or page URL", path: ["feedUrls"] })
  .refine((c) => !c.sources.bluesky || !!c.blueskyHandle, { message: "Enter your Bluesky handle", path: ["blueskyHandle"] });
/**
 * Apollo.io.
 *
 * **The cap has a maximum and no way to switch it off**, because this is the only setting on the form
 * that stands between a broad search and somebody's Apollo bill. A blank search is refused for the same
 * reason: "everybody at any company anywhere" is not a prospecting list, it is an invoice.
 */
const apolloCfg = z
  .object({
    criteria: z
      .object({
        titles: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
        seniorities: z.array(z.string().trim().max(40)).max(15).default([]),
        personLocations: z.array(z.string().trim().min(2).max(80)).max(30).default([]),
        organizationLocations: z.array(z.string().trim().min(2).max(80)).max(30).default([]),
        industries: z.array(z.string().trim().min(2).max(80)).max(30).default([]),
        employeeRanges: z.array(z.string().trim().max(20)).max(15).default([]),
        domains: z.array(z.string().trim().max(120)).max(50).default([]),
        keywords: z.string().trim().max(200).optional().or(z.literal("")),
        emailStatus: z.array(z.string().trim().max(20)).max(5).default([]),
      })
      .default({}),
    dailyCap: z.number().int().min(1, "Set a daily limit of at least 1").max(2000, "2000 a day is the most this will allow").default(50),
    revealPersonalEmails: z.boolean().default(false),
    defaultSource: z.string().max(60).optional(),
    /* written by the runner, never by the browser */
    spend: z.any().optional(),
    page: z.any().optional(),
  })
  .refine(
    (c) =>
      !!(c.criteria.keywords || []).length ||
      [c.criteria.titles, c.criteria.seniorities, c.criteria.personLocations, c.criteria.industries, c.criteria.employeeRanges, c.criteria.domains].some((a) => a.length),
    { message: "Add at least one filter — an unfiltered Apollo search would spend credits on everybody", path: ["criteria"] }
  );

const mcpCfg = z.object({
  serverUrl: z.string().url().max(500),
  toolName: z.string().min(1).max(120),
  toolArgs: z.record(z.any()).default({}),
  itemsPath: z.string().max(120).optional(),
  defaultSource: z.string().max(60).optional(),
});
async function connectorConfig(type: string, cfg: any) {
  /*
   * The hosted form's own design. Normalised on the way in, so whatever a browser sends is stored in the
   * one shape the public page and the intake endpoint both read. Nothing saved means the original form.
   */
  if (type === "qr_campaign" || type === "website_form") return cfg?.form ? { form: normaliseForm(cfg.form) } : undefined;
  /*
   * Extra fields a REST sender wants kept on the lead.
   *
   * Only what is declared here is kept, so a sender cannot push arbitrary data onto a lead by adding keys
   * to its payload. Each one is stored under its label, which is also how it is shown.
   */
  if (type === "rest_api") {
    const fields = (Array.isArray(cfg?.fields) ? cfg.fields : [])
      .map((f: any) => ({ key: String(f?.key || "").trim(), label: String(f?.label || "").trim() || String(f?.key || "").trim() }))
      .filter((f: any, i: number, all: any[]) => f.key && all.findIndex((x) => x.key === f.key) === i)
      .slice(0, 30);
    return fields.length ? { fields } : undefined;
  }
  if (type === "tradeindia") return parse(tradeIndiaCfg, cfg || {});
  if (type === "google_ads") return cfg ? parse(googleAdsCfg, cfg) : undefined;
  if (type === "shopify") return parse(shopifyCfg, cfg || {});
  if (type === "web_prospect") {
    const c = parse(prospectCfg, cfg || {});
    for (const u of c.feedUrls || []) {
      if (BLOCKED_SITES.some((d) => new URL(u).hostname.toLowerCase().replace(/^www\./, "").endsWith(d))) throw badRequest(`${new URL(u).hostname} doesn't allow automated collection — remove it`);
      await assertPublicUrl(u);
    }
    return c;
  }
  if (type === "woocommerce") {
    const c = parse(wooCfg, cfg || {});
    if (c.siteUrl) {
      c.siteUrl = wooBase(/^https?:\/\//i.test(c.siteUrl) ? c.siteUrl : `https://${c.siteUrl}`);
      await assertPublicUrl(c.siteUrl);
    }
    return c;
  }
  if (type === "mcp") {
    const c = parse(mcpCfg, cfg || {});
    await assertPublicUrl(c.serverUrl);
    return c;
  }
  if (type === "apollo") {
    const c: any = parse(apolloCfg, cfg || {});
    /* the running total and the page cursor belong to the runner; a browser does not get to reset either */
    delete c.spend;
    delete c.page;
    return c;
  }
  return undefined;
}
const PULL: string[] = [...PULL_TYPES];
/** REST API / webhook connectors: every delivery carries the API key or an HMAC signature. */
const REST_TYPES = ["rest_api", "website_form", "whatsapp"];

r.post("/integrations", can("integrations", "create"), h(async (req, res) => {
  const b = parse(connectorBody, req.body);
  if (isSsoType(b.type)) throw badRequest("Use Connect — this channel is connected by signing in on the platform");
  if (CONNECTOR_TYPES.find((t) => t.type === b.type)?.hidden) throw badRequest("This setup is retired — use the Facebook or Instagram sign-in connector instead");
  if (b.type === "tradeindia" && !b.platformKey) throw badRequest("Enter your TradeIndia Key (My Inquiry API)");
  const config = await connectorConfig(b.type, b.config);
  if (b.type === "web_prospect") await assertModelAllocated(req, b.config?.aiAgentId);
  const secret = b.secret || (["mcp", "web_prospect"].includes(b.type) ? "" : randomKey(24));
  const doc = await Connector.create({ ...b, config, secret: undefined, platformKey: undefined, configSecretEnc: b.platformKey ? encrypt(b.platformKey) : undefined, ...tenant(req), key: `${b.type.slice(0, 3)}_${randomKey(10)}`, secretEnc: secret ? encrypt(secret) : undefined, verifyToken: b.type === "meta_leads" ? randomKey(12) : undefined, authMode: REST_TYPES.includes(b.type) ? "key" : undefined });
  await ConnectorKey.create({ key: doc.key, companyId: doc.companyId, db: currentDb(), type: doc.type, active: doc.active !== false });
  res.locals.item = doc.name;
  const base = await companyBaseUrl(req);
  // the full secret is shown once, on creation
  res.status(201).json({ ...serializeConnector(doc.toObject(), base), secret, pushUrl: TOKEN_URL_TYPES.includes(doc.type) ? `${base}/api/intake/${doc.key}/${secret}` : undefined });
}));

r.put("/integrations/:id", can("integrations", "update"), h(async (req, res) => {
  const b = parse(connectorBody.partial().omit({ type: true }), req.body);
  const cur = await Connector.findOne({ _id: req.params.id, ...tenant(req) }).select("type").lean<any>();
  if (!cur) throw notFound();
  const set: any = { ...b };
  delete set.secret;
  delete set.platformKey;
  if (b.secret) set.secretEnc = encrypt(b.secret);
  if (b.platformKey) {
    set.configSecretEnc = encrypt(b.platformKey);
    set.lastRun = null; // new credentials → fresh status
  }
  if (b.config !== undefined) {
    set.config = await connectorConfig(cur.type, b.config);
    /**
     * Saving the form replaces `config` wholesale, which would take the runner's own bookkeeping with it.
     * For Apollo that is not a cosmetic loss: `spend` is today's credit count, so raising the cap at noon
     * would zero the morning's spend and the cap would stop being a cap. Those two keys belong to the
     * runner and are carried across every edit.
     */
    if (set.config && cur.type === "apollo") {
      if (cur.config?.spend !== undefined) set.config.spend = cur.config.spend;
      if (cur.config?.page !== undefined) set.config.page = cur.config.page;
    }
  }
  if (cur.type === "web_prospect" && set.config) await assertModelAllocated(req, set.config.aiAgentId);
  const doc = await Connector.findOneAndUpdate({ _id: req.params.id, ...tenant(req) }, { $set: set }, { new: true }).lean<any>();
  if (!doc) throw notFound();
  if (b.active !== undefined) await ConnectorKey.updateOne({ key: doc.key }, { $set: { active: b.active } });
  await invalidate(`conn:${doc.key}`);
  res.locals.item = (doc as any).name;
  res.json(serializeConnector(doc, await companyBaseUrl(req)));
}));

r.post("/integrations/:id/rotate", can("integrations", "update"), h(async (req, res) => {
  const secret = randomKey(24);
  const doc = await Connector.findOneAndUpdate({ _id: req.params.id, ...tenant(req) }, { secretEnc: encrypt(secret) }, { new: true }).lean();
  if (!doc) throw notFound();
  res.locals.action = "Rotate secret";
  await invalidate(`conn:${(doc as any).key}`);
  const base = await companyBaseUrl(req);
  res.json({ ...serializeConnector(doc, base), secret, pushUrl: TOKEN_URL_TYPES.includes((doc as any).type) ? `${base}/api/intake/${(doc as any).key}/${secret}` : undefined });
}));

r.delete("/integrations/:id", can("integrations", "delete"), h(async (req, res) => {
  const cur = await Connector.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (cur && isSsoType(cur.type) && cur.oauth?.status !== "revoked") await ssoDisconnect(cur, req.auth!.email); // withdraw consent first: unsubscribe Pages, delete tokens
  const d = await Connector.findOneAndDelete({ _id: req.params.id, ...tenant(req) });
  if (!d) throw notFound();
  await ConnectorKey.deleteOne({ key: d.key });
  await invalidate(`conn:${d.key}`);
  res.locals.item = d.name;
  res.json({ ok: true });
}));

async function assertModelAllocated(req: any, agentId?: string) {
  if (!agentId) throw badRequest("Choose the AI model");
  const ok = await AiAllocation.exists({ companyId: req.auth!.companyId, agentId, allocated: { $ne: false } });
  if (!ok) throw badRequest("That AI model isn't allocated to your company");
}

/** Public Web Prospecting — Test Now: dry run on a few pages/posts; nothing is saved. */
r.post("/integrations/:id/test", can("integrations", "update"), h(async (req, res) => {
  const c = await Connector.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (!c) throw notFound();
  if (c.type !== "web_prospect") throw badRequest("Test Now is for Public Web Prospecting connectors");
  if (!(await rateLimit(`ptest:${c._id}`, 5, 600))) throw new HttpError(429, "Up to 5 tests every 10 minutes — please wait a little");
  res.locals.action = "Test now";
  res.locals.item = c.name;
  res.json(await testProspect(c));
}));

/** Pull connectors: run now (otherwise daily at 02:00 IST). */
r.post("/integrations/:id/run", can("integrations", "update"), h(async (req, res) => {
  const c = await Connector.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (!c) throw notFound();
  if (c.type === "web_prospect") {
    if (!(await rateLimit(`pull:${c._id}`, 1, 120))) throw new HttpError(429, "Please wait two minutes before running again");
    res.locals.action = "Run now";
    res.locals.item = c.name;
    return res.json(await runProspectNow(c));
  }
  if (isSsoType(c.type)) {
    if (!(await rateLimit(`pull:${c._id}`, 1, 60))) throw new HttpError(429, "Please wait a minute before fetching again");
    if (c.oauth?.status === "revoked") throw badRequest("Disconnected — connect again to receive leads");
    res.locals.action = "Fetch now";
    res.locals.item = c.name;
    return res.json(await runPull(c));
  }
  if (!PULL.includes(c.type)) throw badRequest("This connector receives leads by push — nothing to run");
  // IndiaMART allows one Pull call per 5 minutes per key
  if (!(await rateLimit(`pull:${c._id}`, 1, c.type === "indiamart" ? 300 : 60))) throw new HttpError(429, c.type === "indiamart" ? "IndiaMART allows one fetch every 5 minutes — try again shortly" : "Please wait a minute before running again");
  res.locals.action = "Run now";
  res.locals.item = c.name;
  res.json(await runPull(c));
}));

/** MCP setup helper: connect to a server and list its tools (nothing is saved). */
r.post("/integrations/mcp/tools", can("integrations", "create"), h(async (req, res) => {
  const b = parse(z.object({ serverUrl: z.string().url().max(500), token: z.string().max(2000).optional(), connectorId: z.string().optional() }), req.body);
  let token = b.token;
  if (!token && b.connectorId) {
    const c = await Connector.findOne({ _id: b.connectorId, ...tenant(req) }).select("secretEnc").lean<any>();
    token = c ? decrypt(c.secretEnc) : undefined;
  }
  const s = await mcpSession(b.serverUrl, token || undefined);
  const tools = await s.listTools();
  res.json({ server: s.server, tools: tools.map((t: any) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
}));

r.get("/integrations/:id/events", can("integrations", "read"), h(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const q: any = { connectorId: req.params.id, ...tenant(req) };
  if (req.query.status) q.status = req.query.status;
  const [items, total] = await Promise.all([IntakeEvent.find(q).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(), IntakeEvent.countDocuments(q)]);
  res.json({ items, total, page, limit });
}));

/** Deliveries that could not be stored as leads, across every connector — nothing is lost silently. */
r.get("/integrations/failures", can("integrations", "read"), h(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const q = { ...tenant(req), status: { $in: ["failed", "dead"] }, dismissedAt: null };
  const [items, total, retrying, stopped, conns] = await Promise.all([
    IntakeEvent.find(q).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean<any[]>(),
    IntakeEvent.countDocuments(q),
    IntakeEvent.countDocuments({ ...tenant(req), status: "failed", dismissedAt: null }),
    IntakeEvent.countDocuments({ ...tenant(req), status: "dead", dismissedAt: null }),
    Connector.find(tenant(req)).select("name type").lean<any[]>(),
  ]);
  const by = new Map(conns.map((c) => [String(c._id), c]));
  res.json({
    items: items.map((e) => ({ _id: e._id, status: e.status, attempts: e.attempts, error: e.error, createdAt: e.createdAt, nextAttemptAt: e.nextAttemptAt, connectorId: e.connectorId, connector: by.get(String(e.connectorId))?.name, type: by.get(String(e.connectorId))?.type })),
    total,
    page,
    limit,
    counts: { failed: retrying, dead: stopped },
  });
}));

/** Retry every stuck delivery at once (bounded per call, so the request stays fast). */
r.post("/integrations/failures/retry-all", can("integrations", "update"), h(async (req, res) => {
  const evs = await IntakeEvent.find({ ...tenant(req), status: { $in: ["failed", "dead"] }, dismissedAt: null }).sort({ createdAt: 1 }).limit(50).lean<any[]>();
  let ok = 0;
  for (const ev of evs) {
    const c = await Connector.findById(ev.connectorId).lean();
    if (!c) continue;
    const r2: any = await runEvent(c, ev._id, ev.payload);
    if (r2.ok) ok++;
  }
  res.locals.action = "Retry stuck deliveries";
  res.locals.item = `${evs.length} delivery(ies)`;
  res.json({ tried: evs.length, ok, left: await IntakeEvent.countDocuments({ ...tenant(req), status: { $in: ["failed", "dead"] }, dismissedAt: null }) });
}));

/**
 * Set a stuck delivery aside.
 *
 * Deliberately not a delete. Some deliveries are never going to become leads — a test call, a malformed
 * body — and leaving them in the panel trains people to ignore a warning that is supposed to mean
 * something. Discarding clears it from the panel and leaves everything else untouched: the delivery, its
 * payload and its error are all still on the connector's Deliveries tab, and Retry there still works.
 */
r.post("/integrations/events/:eventId/dismiss", can("integrations", "update"), h(async (req, res) => {
  const ev = await IntakeEvent.findOneAndUpdate(
    { _id: req.params.eventId, ...tenant(req) },
    { dismissedAt: new Date(), dismissedBy: req.auth!.name || req.auth!.userId },
    { new: true }
  ).lean<any>();
  if (!ev) throw notFound();
  res.locals.action = "Discard delivery";
  res.locals.item = String(ev._id);
  res.json({ ok: true });
}));

/** The same for everything currently in the panel. */
r.post("/integrations/failures/dismiss-all", can("integrations", "update"), h(async (req, res) => {
  const q = { ...tenant(req), status: { $in: ["failed", "dead"] }, dismissedAt: null };
  const n = await IntakeEvent.countDocuments(q);
  await IntakeEvent.updateMany(q, { dismissedAt: new Date(), dismissedBy: req.auth!.name || req.auth!.userId });
  res.locals.action = "Discard stuck deliveries";
  res.locals.item = `${n} delivery(ies)`;
  res.json({ ok: true, discarded: n });
}));

r.post("/integrations/events/:eventId/retry", can("integrations", "update"), h(async (req, res) => {
  const ev = await IntakeEvent.findOne({ _id: req.params.eventId, ...tenant(req) }).lean<any>();
  if (!ev) throw notFound();
  const connector = await Connector.findById(ev.connectorId).lean();
  if (!connector) throw notFound("Connector deleted");
  await IntakeEvent.updateOne({ _id: ev._id }, { status: "failed", attempts: Math.min(ev.attempts, INTAKE_MAX_ATTEMPTS - 1), $unset: { dismissedAt: 1, dismissedBy: 1 } });
  res.locals.action = "Retry intake";
  res.json(await runEvent(connector, ev._id, ev.payload));
}));

/* ───────────── Users (assigned roles) ───────────── */

/**
 * Names to pick from when tying a customer's sign-in to the record they already exist as.
 *
 * Clients and leads both live in the Lead collection — a client is a lead that converted — so one search
 * covers both and says which is which. It answers to a few letters of a name, a phone number, an e-mail
 * address or a client code, capped at 20, because this feeds a dropdown somebody is typing into: it has to
 * come back inside a keystroke, and a list longer than a screenful is no more useful than a short one.
 */
/* ───────────── Business Ask — what the opportunity score is measured against ───────────── */

r.get("/business-ask", can("business_ask", "read"), h(async (req, res) => {
  const c = await Company.findById(req.auth!.companyId).select("businessAsk").lean<any>();
  res.json({ ask: normaliseAsk(c?.businessAsk), weights: ASK_WEIGHTS, maxFit: ASK_MAX_FIT });
}));

r.put("/business-ask", can("business_ask", "update"), h(async (req, res) => {
  const ask = normaliseAsk(req.body?.ask);
  await Company.updateOne({ _id: req.auth!.companyId }, { businessAsk: ask });
  forgetAsk(String(req.auth!.companyId)); // the cache would otherwise serve the old terms for a minute
  res.locals.action = "Update Business Ask";
  res.locals.item = `${ask.offerings.length + ask.accounts.length + ask.regions.length} terms`;
  res.json({ ask });
}));

/**
 * Score the leads that are already here against the terms as they stand now.
 *
 * Without this the setting looks broken: terms are saved, nothing visibly changes, because a lead is
 * scored only when it is created or touched. Done in one pass with a ceiling rather than as a background
 * job, so whoever pressed it sees the result and knows it has finished.
 */
r.post("/business-ask/rescore", can("business_ask", "update"), h(async (req, res) => {
  const ask = normaliseAsk((await Company.findById(req.auth!.companyId).select("businessAsk").lean<any>())?.businessAsk);
  const leads = await Lead.find({ ...tenant(req), deletedAt: null })
    .select("name companyName address comments campaign medium referral customFields phone whatsapp email consent source status score")
    .limit(5000);
  let changed = 0;
  for (const l of leads) {
    const { score, reasons } = scoreWithReasons(l, LEAD_STATUSES.indexOf(l.status), ask);
    if (l.score === score) continue;
    l.score = score;
    l.scoreReasons = reasons;
    await l.save();
    changed++;
  }
  res.locals.action = "Rescore leads";
  res.locals.item = `${changed} of ${leads.length}`;
  res.json({ looked: leads.length, changed, capped: leads.length >= 5000 });
}));

r.get("/people-lookup", can("roles:users", "read"), h(async (req, res) => {
  /**
   * Never a customer, whatever permissions their role happens to carry.
   *
   * This searches the company's clients and leads — its book of business. A role grid is configured by
   * hand, so a company could tick Users on their customer role without realising it opens this; the
   * refusal is here rather than left to that configuration being right.
   */
  if (req.auth!.kind === "customer") throw forbidden("Not available to customer sign-ins");
  const q = String(req.query.q || "").trim();
  const find: any = { ...tenant(req), deletedAt: null };
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    find.$or = [{ name: rx }, { companyName: rx }, { phone: rx }, { whatsapp: rx }, { email: rx }, { clientCode: rx }];
  }
  const rows = await Lead.find(find).select("name companyName phone whatsapp email isClient clientCode").sort({ isClient: -1, updatedAt: -1 }).limit(20).lean<any[]>();
  res.json({
    results: rows.map((l) => ({
      id: String(l._id),
      kind: l.isClient ? "client" : "lead",
      label: l.name || l.companyName || l.clientCode || l.phone || "Unnamed",
      sub: [l.isClient ? l.clientCode : null, l.companyName && l.companyName !== l.name ? l.companyName : null, l.phone || l.whatsapp, l.email].filter(Boolean).join(" · "),
    })),
  });
}));

/**
 * Just the roles' names, for the one question "which role does this person get?".
 *
 * `/co/roles` carries the whole permission grid and is gated on Role Management › Roles. Somebody who may
 * add users but not edit roles does not have that, which left them able to open the Users screen and unable
 * to create anybody — the role list it needs was behind a permission they were never given. This answers
 * the narrower question under the narrower permission, and exposes no grid.
 */
r.get("/assignable-roles", can("roles:users", "read"), h(async (req, res) => {
  res.json({ roles: await Role.find({ companyId: req.auth!.companyId }).select("name").sort({ name: 1 }).lean() });
}));

r.get("/users", can("roles:users", "read"), h(async (req, res) => {
  const list = await User.find({ companyId: req.auth!.companyId }).select("name email phone roleId isOwner active lastLoginAt kind clientId leadId").sort({ isOwner: -1, name: 1 }).lean<any[]>();
  /**
   * The name of whatever each customer is mapped to, resolved here rather than in the browser.
   *
   * Otherwise the users table would fire one request per customer row to show a name it could have been
   * given with the list — the kind of thing that turns a fast page into a slow one as a company grows.
   */
  const ids = list.map((u) => u.clientId || u.leadId).filter(Boolean);
  const names = new Map(
    ids.length ? (await Lead.find({ _id: { $in: ids }, ...tenant(req) }).select("name companyName clientCode").lean<any[]>()).map((l: any) => [String(l._id), l.name || l.companyName || l.clientCode || "—"]) : []
  );
  res.json(list.map((u) => ({ ...u, mappedTo: names.get(String(u.clientId || u.leadId)) || null })));
}));

/** The mapping a customer sign-in may carry. Optional — a customer with no record yet still gets to talk. */
const mapping = z.object({
  kind: z.enum(["staff", "customer"]).optional(),
  clientId: z.string().regex(/^[a-f0-9]{24}$/).optional().or(z.literal("")),
  leadId: z.string().regex(/^[a-f0-9]{24}$/).optional().or(z.literal("")),
});

/** Checks a mapping belongs to this company, and keeps a client in clientId and a lead in leadId. */
async function resolveMapping(req: any, b: { kind?: string; clientId?: string; leadId?: string }) {
  const id = b.clientId || b.leadId;
  if (!id) return { kind: b.kind || "staff", clientId: undefined, leadId: undefined };
  const row = await Lead.findOne({ _id: id, ...tenant(req), deletedAt: null }).select("isClient name").lean<any>();
  if (!row) throw badRequest("That client or lead is not in this company");
  return { kind: "customer", clientId: row.isClient ? row._id : undefined, leadId: row.isClient ? undefined : row._id };
}

r.post("/users", can("roles:users", "create"), h(async (req, res) => {
  const b = parse(z.object({ name: z.string().min(2), email: z.string().email(), phone: z.string().regex(/^\d{10}$/).optional().or(z.literal("")), password: z.string().min(8), roleId: z.string() }).merge(mapping), req.body);
  const plan = await Plan.findOne({ name: req.auth!.plan }).lean<any>();
  if (plan?.userLimit && (await User.countDocuments({ companyId: req.auth!.companyId })) >= plan.userLimit) throw new HttpError(402, `Your plan allows ${plan.userLimit} users`);
  if (!(await Role.exists({ _id: b.roleId, companyId: req.auth!.companyId }))) throw badRequest("Unknown role");
  const map = await resolveMapping(req, b);
  const u = await User.create({ scope: "company", companyId: req.auth!.companyId, name: b.name, email: b.email.toLowerCase(), phone: b.phone || undefined, passwordHash: await bcrypt.hash(b.password, 12), roleId: b.roleId, ...map });
  if (u.phone) {
    // welcome with the login address (never the password)
    const [co, role] = await Promise.all([Company.findById(req.auth!.companyId).select("name slug customDomain").lean<any>(), Role.findById(b.roleId).select("name").lean<any>()]);
    const urls = tenantUrls(co || {});
    const login = urls.customUrl || urls.platformUrl || "";
    fireEvent("company", req.auth!.companyId, "user_created", { phone: u.phone, name: u.name, company: co?.name, message: `Hi ${u.name}, you have been added to ${co?.name || "the team"}${role?.name ? ` as ${role.name}` : ""}. Sign in${login ? ` at ${login}` : ""} with ${u.email}.`, params: { email: u.email, role: role?.name || "", login_url: login } }).catch(() => undefined);
  }
  res.locals.item = u.email;
  res.status(201).json({ _id: u._id, name: u.name, email: u.email });
}));
r.put("/users/:id", can("roles:users", "update"), h(async (req, res) => {
  const b = parse(z.object({ name: z.string().optional(), phone: z.string().optional(), roleId: z.string().optional(), active: z.boolean().optional(), password: z.string().min(8).optional() }).merge(mapping), req.body);
  const u = await User.findOne({ _id: req.params.id, companyId: req.auth!.companyId });
  if (!u) throw notFound();
  if (u.isOwner && (b.roleId || b.active === false)) throw forbidden("The company owner always keeps full access");
  const { password, kind, clientId, leadId, ...rest } = b;
  u.set(rest);
  // the mapping is only touched when the form actually sent one, so an edit of a name cannot silently unlink
  if (kind !== undefined || clientId !== undefined || leadId !== undefined) {
    const map = await resolveMapping(req, { kind, clientId, leadId });
    u.set({ kind: map.kind, clientId: map.clientId ?? null, leadId: map.leadId ?? null });
  }
  if (password) {
    u.passwordHash = await bcrypt.hash(password, 12);
    u.tokenVersion += 1;
  }
  if (b.active === false) u.tokenVersion += 1;
  await u.save();
  await invalidateAuth();
  res.locals.item = u.email;
  res.json({ ok: true });
}));

/* ───────────── WhatsApp → Post (broadcast) ───────────── */
r.post("/wa-post", can("wa_webhooks:post", "create"), upload.single("file"), h(async (req, res) => {
  const body = typeof req.body.data === "string" ? JSON.parse(req.body.data) : req.body;
  const b = parse(z.object({ webhookId: z.string(), message: z.string().min(1).max(4000), leadIds: z.array(z.string()).max(1000).optional(), saveAsLeads: z.boolean().optional() }), body);
  const hook = await Webhook.findOne({ _id: b.webhookId, companyId: req.auth!.companyId, active: true }).lean<any>();
  if (!hook) throw notFound("Select an active webhook");
  const company = await Company.findById(req.auth!.companyId).lean<any>();

  type Rcpt = { phone: string; name?: string; leadId?: string };
  let recipients: Rcpt[] = [];
  if (b.leadIds?.length) {
    const leads = await Lead.find({ _id: { $in: b.leadIds }, ...tenant(req), deletedAt: null }).select("name whatsapp phone").lean();
    recipients = leads.map((l: any) => ({ phone: l.whatsapp || l.phone, name: l.name, leadId: String(l._id) })).filter((x) => x.phone);
  }
  if (req.file) {
    const rows = (await parseSheet(req.file.buffer, req.file.originalname)).map((r2) => mapFields(r2));
    for (const row of rows) {
      const phone = row.whatsapp || row.phone;
      if (!phone) continue;
      let leadId;
      if (b.saveAsLeads) leadId = String((await upsertLead(req.auth!.companyId!, { ...row, source: row.source || "whatsapp_post" }, { by: req.auth!.name, notify: false })).lead._id);
      recipients.push({ phone, name: row.name, leadId });
    }
  }
  const seen = new Set<string>();
  recipients = recipients.filter((r2) => {
    const p = normalizePhone(r2.phone);
    if (p.length !== 10 || seen.has(p)) return false;
    seen.add(p);
    return true;
  });
  if (!recipients.length) throw badRequest("No valid recipients");
  if (recipients.length > 300) throw badRequest("Max 300 recipients per post on serverless. Split into batches.");

  let ok = 0;
  let failed = 0;
  // small concurrency pool so one slow endpoint doesn't time the function out
  const queue = [...recipients];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let rc = queue.shift(); rc; rc = queue.shift()) {
        const results = await dispatch(hook, { phone: rc.phone, name: rc.name, company: company?.name, message: b.message.replace(/\{\{\s*name\s*\}\}/g, rc.name || ""), params: { lead_id: rc.leadId } }, { scope: "company", companyId: req.auth!.companyId, trigger: "bulk", triggeredBy: req.auth!.email });
        results.every((x) => x.ok) ? ok++ : failed++;
      }
    })
  );
  res.locals.action = "Post";
  res.locals.item = `${hook.name} → ${recipients.length}`;
  res.json({ recipients: recipients.length, ok, failed });
}));

/* ───────────── AI Agents (company) ───────────── */
/** Where this company's files live in S3 (shown on the AI Agent screen). */
r.get("/storage", can("ai_agents:models", "read"), h(async (req, res) => {
  const company = await Company.findById(req.auth!.companyId).select("name code s3Folder s3Enabled").lean<any>();
  if (company?.s3Enabled === false) return res.json({ enabled: false });
  const folder = companyFolder(company?.code || "company");
  res.json({ folder, logo: `${folder}/logo`, banner: `${folder}/banner`, brain: `${folder}/brain` });
}));

/** Models Super Admin allocated to this company (AI Agents › Allocation), with charges, credits and renewal date. */
r.get("/ai-agents/models", can("ai_agents:models", "read"), h(async (req, res) => {
  const cid = new Types.ObjectId(req.auth!.companyId!);
  await renewAllocations(new Date(), { companyId: cid }); // apply any renewal that is due before showing credits
  const allocs = await AiAllocation.find({ companyId: cid, allocated: { $ne: false } }).lean<any[]>();
  const agents = await AiAgent.find({ _id: { $in: allocs.map((x) => x.agentId) }, active: true }).select("name llmVersion provider companyRate tokenWeights credits").sort({ name: 1 }).lean<any[]>();
  const [wallets, providers, spend] = await Promise.all([
    agents.map((a) => allocs.find((x) => String(x.agentId) === String(a._id))),
    AiProvider.find().select("key name").lean<any[]>(),
    AiUsage.aggregate([{ $match: { companyId: cid } }, { $group: { _id: "$agentId", billed: { $sum: "$billed" }, calls: { $sum: 1 } } }]),
  ]);
  res.json(
    agents.map((a, i) => {
      const w: any = wallets[i];
      const s = spend.find((x: any) => String(x._id) === String(a._id));
      return {
        _id: a._id,
        name: a.name,
        llmVersion: a.llmVersion,
        provider: a.provider,
        providerName: providers.find((p) => p.key === a.provider)?.name || a.provider,
        companyRate: a.companyRate || 0,
        tokenWeights: { input: a.tokenWeights?.input ?? 1, output: a.tokenWeights?.output ?? 3 },
        credits: w?.credits || 0,
        used: +(w?.used || 0).toFixed(3),
        remaining: +((w?.credits || 0) - (w?.used || 0)).toFixed(3),
        spent: +(s?.billed || 0).toFixed(2),
        calls: s?.calls || 0,
        frequency: w?.frequency,
        renewalDate: w?.renewalDate,
      };
    })
  );
}));

/**
 * Data tables an AI agent of THIS company can be given (Edit AI agent › Data access), with live record counts.
 * Only the signed-in company's own tables — counted in its own database, filtered by its companyId — never another company's.
 */
r.get("/ai-agents/data-tables", can("ai_agents:models", "read"), h(async (req, res) => {
  const cid = req.auth!.companyId!;
  const tables = companyTables(req.auth!);
  const counts = await Promise.all(tables.map((t) => countTable(cid, t.key).catch(() => null)));
  res.json(tables.map((t, i) => ({ ...t, count: counts[i] })));
}));
/** Keep only tables this company (and this user) can actually grant; anything else is refused. */
function checkDataAccess(req: any, keys?: string[]) {
  if (keys === undefined) return undefined;
  const allowed = new Set(companyTables(req.auth!).map((t) => t.key));
  const bad = keys.filter((k) => !allowed.has(k));
  if (bad.length) throw badRequest(`These data tables aren't available to your company: ${bad.join(", ")}`);
  return [...new Set(keys)];
}

// Endpoint › create picks an agent, so Endpoint access may list agents too.
r.get("/ai-agents", can("ai_agents", "read"), h(async (req, res) => {
  if (!permOf(req.auth?.perms, "ai_agents:models")?.read && !permOf(req.auth?.perms, "ai_agents:endpoint")?.read) throw forbidden("No read access to ai_agents › models");
  res.json(await CompanyAgent.find(tenant(req)).populate("agentId", "name llmVersion provider").sort({ createdAt: -1 }).lean());
}));

const caBody = z.object({
  agentId: z.string().nullish().transform((v) => v || null),
  name: z.string().min(2).max(80),
  purpose: z.string().max(500).optional(),
  systemPrompt: z.string().max(8000).optional(),
  prompts: z.array(z.object({ title: z.string().max(80), text: z.string().max(4000) })).max(20).optional(),
  active: z.boolean().optional(),
  isAssistant: z.boolean().optional(),
  dataAccess: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(30).optional(),
});
/** Only one agent per company is the floating assistant. */
async function claimAssistant(companyId: string, id: any, on?: boolean) {
  if (on) await CompanyAgent.updateMany({ companyId, _id: { $ne: id } }, { $set: { isAssistant: false } });
}

/** Knowledge base files → <Company-Name>/brain/…, extracted text → <Company-Name>/brain/_extracted/… */
async function ingest(companyId: string, files: Express.Multer.File[]) {
  if (!files.length) return [];
  await relayoutCompany(companyId).catch(() => undefined); // older files → <Company Name>/…
  const company = await Company.findById(companyId);
  const brain = `${await folderFor(company)}/brain`;
  const out = [];
  for (const f of files) {
    const ext = f.originalname.toLowerCase().split(".").pop() || "";
    if (!KB_EXTENSIONS.includes(ext)) throw badRequest(`Unsupported file: ${f.originalname}`);
    const stored = await putObject(brain, f.originalname, f.buffer, f.mimetype);
    const text = await extractText(f.buffer, f.originalname).catch(() => "");
    const extracted = text ? await putObject(`${brain}/_extracted`, `${f.originalname}.txt`, text, "text/plain; charset=utf-8") : undefined;
    out.push({ fileName: f.originalname, key: stored.key, url: stored.url, size: f.size, mime: f.mimetype, chars: text.length, extractedKey: extracted?.key });
  }
  return out;
}

r.post("/ai-agents", can("ai_agents:models", "create"), upload.array("files", 10), h(async (req, res) => {
  const b = parse(caBody, typeof req.body.data === "string" ? JSON.parse(req.body.data) : req.body);
  if (b.agentId && !(await AiAllocation.exists({ ...tenant(req), agentId: b.agentId, allocated: { $ne: false } }))) throw badRequest("This AI model is not allocated to your company");
  const dataAccess = checkDataAccess(req, b.dataAccess);
  const knowledge = await ingest(req.auth!.companyId!, (req.files as Express.Multer.File[]) || []);
  const doc = await CompanyAgent.create({ ...b, dataAccess, ...tenant(req), knowledge });
  await claimAssistant(req.auth!.companyId!, doc._id, b.isAssistant);
  res.locals.item = doc.name;
  res.status(201).json(doc);
}));

r.put("/ai-agents/:id", can("ai_agents:models", "update"), upload.array("files", 10), h(async (req, res) => {
  const data = typeof req.body.data === "string" ? JSON.parse(req.body.data) : req.body;
  const b = parse(caBody.partial().extend({ removeKeys: z.array(z.string()).optional() }), data);
  const doc = await CompanyAgent.findOne({ _id: req.params.id, ...tenant(req) });
  if (!doc) throw notFound();
  const { removeKeys, ...rest } = b;
  if (rest.agentId && !(await AiAllocation.exists({ ...tenant(req), agentId: rest.agentId, allocated: { $ne: false } }))) throw badRequest("This AI model is not allocated to your company");
  if (rest.dataAccess !== undefined) rest.dataAccess = checkDataAccess(req, rest.dataAccess);
  doc.set(rest);
  if (removeKeys?.length) {
    for (const k of doc.knowledge.filter((x: any) => removeKeys.includes(x.key))) {
      await deleteObject(k.key);
      if (k.extractedKey) await deleteObject(k.extractedKey);
    }
    doc.knowledge = doc.knowledge.filter((x: any) => !removeKeys.includes(x.key));
  }
  doc.knowledge.push(...(await ingest(req.auth!.companyId!, (req.files as Express.Multer.File[]) || [])));
  await doc.save();
  await claimAssistant(req.auth!.companyId!, doc._id, b.isAssistant);
  res.locals.item = doc.name;
  res.json(doc);
}));

/** Usage history of one company agent: totals, daily trend, by purpose, and the latest calls (paged). */
r.get("/ai-agents/:id/usage", can("ai_agents:models", "read"), h(async (req, res) => {
  const cid = new Types.ObjectId(req.auth!.companyId!);
  const ca = await CompanyAgent.findOne({ _id: req.params.id, companyId: cid }).populate("agentId", "name llmVersion provider companyRate tokenWeights credits active").lean<any>();
  if (!ca) throw notFound();
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 25;
  const match = { companyId: cid, companyAgentId: ca._id };
  const since = new Date(Date.now() - 29 * 86400_000);
  since.setHours(0, 0, 0, 0);
  const model: any = ca.agentId;
  const [totals, byPurpose, daily, rows, total, wallet] = await Promise.all([
    AiUsage.aggregate([{ $match: match }, { $group: { _id: null, calls: { $sum: 1 }, inputTokens: { $sum: "$inputTokens" }, outputTokens: { $sum: "$outputTokens" }, credits: { $sum: "$credits" }, billed: { $sum: "$billed" }, first: { $min: "$createdAt" }, last: { $max: "$createdAt" } } }]),
    AiUsage.aggregate([{ $match: match }, { $group: { _id: "$purpose", calls: { $sum: 1 }, credits: { $sum: "$credits" }, billed: { $sum: "$billed" } } }, { $sort: { billed: -1 } }]),
    AiUsage.aggregate([
      { $match: { ...match, createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } }, calls: { $sum: 1 }, credits: { $sum: "$credits" }, billed: { $sum: "$billed" } } },
      { $sort: { _id: 1 } },
    ]),
    AiUsage.find(match).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).select("-cost").lean<any[]>(),
    AiUsage.countDocuments(match),
    model?._id ? walletFor(cid, model) : null,
  ]);
  const users = await User.find({ _id: { $in: [...new Set(rows.map((r) => String(r.userId)).filter(Boolean))] } }).select("name email").lean<any[]>();
  const t = totals[0] || { calls: 0, inputTokens: 0, outputTokens: 0, credits: 0, billed: 0 };
  res.json({
    agent: { _id: ca._id, name: ca.name, isAssistant: !!ca.isAssistant },
    model: model ? { name: model.name, llmVersion: model.llmVersion, companyRate: model.companyRate || 0, tokenWeights: model.tokenWeights || { input: 1, output: 3 } } : null,
    wallet: wallet ? { credits: wallet.credits || 0, used: +(wallet.used || 0).toFixed(3), remaining: +((wallet.credits || 0) - (wallet.used || 0)).toFixed(3) } : null,
    totals: { calls: t.calls, inputTokens: t.inputTokens, outputTokens: t.outputTokens, credits: +t.credits.toFixed(3), billed: +t.billed.toFixed(2), first: t.first, last: t.last },
    byPurpose: byPurpose.map((x: any) => ({ purpose: x._id || "chat", calls: x.calls, credits: +x.credits.toFixed(3), billed: +x.billed.toFixed(2) })),
    daily: daily.map((x: any) => ({ day: x._id, calls: x.calls, credits: +x.credits.toFixed(3), billed: +x.billed.toFixed(2) })),
    rows: rows.map((r) => ({ _id: r._id, at: r.createdAt, purpose: r.purpose || "chat", user: users.find((u) => String(u._id) === String(r.userId))?.name || "—", inputTokens: r.inputTokens || 0, outputTokens: r.outputTokens || 0, credits: +(r.credits || 0).toFixed(3), billed: +(r.billed || 0).toFixed(2) })),
    page,
    limit,
    total,
  });
}));

r.delete("/ai-agents/:id", can("ai_agents:models", "delete"), h(async (req, res) => {
  const d = await CompanyAgent.findOneAndDelete({ _id: req.params.id, ...tenant(req) });
  if (!d) throw notFound();
  for (const k of d.knowledge) {
    await deleteObject(k.key);
    if (k.extractedKey) await deleteObject(k.extractedKey);
  }
  res.locals.item = d.name;
  res.json({ ok: true });
}));

r.post("/ai-agents/:id/chat", can("ai_agents:models", "read"), h(async (req, res) => {
  const b = parse(z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) })).min(1).max(30) }), req.body);
  const ca = await CompanyAgent.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (!ca) throw notFound();
  if (!ca.agentId) throw badRequest("Pick an AI model for this agent first (allocated by your Super Admin).");
  const agent = await AiAgent.findOne({ _id: ca.agentId, active: true }).lean<any>();
  if (!agent) throw badRequest("Underlying AI model is unavailable");
  res.locals.logRead = true;
  res.locals.action = "AI chat";
  res.locals.item = ca.name;
  res.json(await withAgentDb(req.auth!.companyId!, agent._id, () => testChat(req.auth!, ca, agent, b.messages)));
}));

/* ───────────── AI Agent › Endpoint (external systems ask questions over HTTPS) ───────────── */
const epBody = z.object({
  name: z.string().trim().min(2).max(80),
  mode: z.enum(["agent", "model"]),
  companyAgentId: z.string().regex(/^[a-f0-9]{24}$/).nullish(),
  agentId: z.string().regex(/^[a-f0-9]{24}$/).nullish(),
  instructions: z.string().max(4000).optional(),
  dataAccess: z.enum(["none", "aggregate", "full"]).default("aggregate"),
  allowedOrigins: z.array(z.string().trim().regex(/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i, "Origins look like https://www.example.com")).max(20).default([]),
  rateLimitPerMin: z.coerce.number().int().min(1).max(600).default(60),
  active: z.boolean().default(true),
});
const epUrl = (req: any) => `${baseUrl(req)}/api/ai/v1/chat`;
const epOut = (e: any, req: any) => ({ ...e, url: epUrl(req) });

async function checkEndpointTarget(req: any, b: any) {
  if (b.mode === "agent") {
    if (!b.companyAgentId || !(await CompanyAgent.exists({ _id: b.companyAgentId, ...tenant(req) }))) throw badRequest("Pick one of your AI agents");
  } else if (!b.agentId || !(await AiAllocation.exists({ ...tenant(req), agentId: b.agentId, allocated: { $ne: false } }))) throw badRequest("Pick a model allocated to your company");
}
const newEpKey = () => `ep_live_${randomKey(32)}`;

r.get("/ai-endpoints", can("ai_agents:endpoint", "read"), h(async (req, res) => {
  const list = await AiEndpoint.find(tenant(req)).sort({ createdAt: -1 }).lean<any[]>();
  const [agents, models] = await Promise.all([
    CompanyAgent.find(tenant(req)).select("name agentId").lean<any[]>(),
    AiAgent.find({ _id: { $in: list.map((e) => e.agentId).filter(Boolean) } }).select("name llmVersion").lean<any[]>(),
  ]);
  res.json({ db: currentDb(), items: list.map((e) => ({ ...epOut(e, req), agentName: agents.find((a) => String(a._id) === String(e.companyAgentId))?.name, modelName: models.find((m) => String(m._id) === String(e.agentId))?.name })) });
}));

r.post("/ai-endpoints", can("ai_agents:endpoint", "create"), h(async (req, res) => {
  const b = parse(epBody, req.body);
  await checkEndpointTarget(req, b);
  const key = newEpKey();
  const doc = await AiEndpoint.create({ ...b, ...tenant(req), keyPrefix: key.slice(0, 14) });
  await EndpointKey.create({ keyHash: sha256(key), companyId: doc.companyId, db: currentDb(), endpointId: doc._id });
  res.locals.item = doc.name;
  res.status(201).json({ ...epOut(doc.toObject(), req), key }); // the key is shown once
}));

r.put("/ai-endpoints/:id", can("ai_agents:endpoint", "update"), h(async (req, res) => {
  const b = parse(epBody.partial(), req.body);
  const cur = await AiEndpoint.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (!cur) throw notFound();
  await checkEndpointTarget(req, { ...cur, ...b });
  const doc = await AiEndpoint.findOneAndUpdate({ _id: cur._id }, { $set: b }, { new: true }).lean();
  await invalidate(`ep:`);
  res.locals.item = cur.name;
  res.json(epOut(doc, req));
}));

r.post("/ai-endpoints/:id/rotate", can("ai_agents:endpoint", "update"), h(async (req, res) => {
  const ep = await AiEndpoint.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (!ep) throw notFound();
  const key = newEpKey();
  await EndpointKey.deleteMany({ endpointId: ep._id });
  await EndpointKey.create({ keyHash: sha256(key), companyId: ep.companyId, db: currentDb(), endpointId: ep._id });
  await AiEndpoint.updateOne({ _id: ep._id }, { $set: { keyPrefix: key.slice(0, 14) } });
  await invalidate(`ep:`);
  res.locals.action = "Rotate key";
  res.locals.item = ep.name;
  res.json({ key });
}));

r.delete("/ai-endpoints/:id", can("ai_agents:endpoint", "delete"), h(async (req, res) => {
  const ep = await AiEndpoint.findOneAndDelete({ _id: req.params.id, ...tenant(req) });
  if (!ep) throw notFound();
  await EndpointKey.deleteMany({ endpointId: ep._id });
  await invalidate(`ep:`);
  res.locals.item = ep.name;
  res.json({ ok: true });
}));

/** Console test: same engine as the public endpoint, without needing the key. */
r.post("/ai-endpoints/:id/test", can("ai_agents:endpoint", "read"), h(async (req, res) => {
  const b = parse(z.object({ question: z.string().trim().min(1).max(4000), history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) })).max(20).optional() }), req.body);
  const ep = await AiEndpoint.findOne({ _id: req.params.id, ...tenant(req) }).lean<any>();
  if (!ep) throw notFound();
  if (!(await rateLimit(`eptest:${req.auth!.userId}`, 20, 60))) throw new HttpError(429, "Too many test questions — wait a moment");
  const out: any = await endpointChat(ep, { _id: req.auth!.companyId, name: req.auth!.companyName || "" }, [...(b.history || []), { role: "user", content: b.question }]);
  await AiEndpoint.updateOne({ _id: ep._id }, { $inc: { "stats.calls": 1, "stats.credits": out.usage?.credits || 0 }, $set: { "stats.lastAt": new Date() } });
  res.locals.logRead = true;
  res.locals.action = "Endpoint test";
  res.locals.item = ep.name;
  res.json({ answer: out.text, usage: out.usage });
}));

/* ───────────── Floating AI assistant (read-only) ───────────── */
r.get("/assistant", h(async (req, res) => {
  const info = await assistantInfo(req.auth!.companyId!);
  const company = await Company.findById(req.auth!.companyId).lean<any>();
  const b = company ? publicBranding(company) : null;
  res.json({ ...info, name: info.name || `${b?.shortName || company?.name || "Company"} Assistant`, logoUrl: b?.logoUrl, canSetup: !!req.auth!.perms?.ai_agents?.create });
}));
r.post("/assistant/chat", h(async (req, res) => {
  const b = parse(z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) })).min(1).max(30) }), req.body);
  if (!(await rateLimit(`assistant:${req.auth!.userId}`, 30, 60))) throw new HttpError(429, "You're asking very fast — give it a few seconds");
  res.locals.module = "assistant";
  res.locals.logRead = true;
  res.locals.action = "Assistant question";
  res.locals.item = b.messages[b.messages.length - 1].content.slice(0, 80);
  res.json(await assistantChat(req.auth!, b.messages));
}));

/* ───────────── Settings › Subscription (read-only for the company) ───────────── */
r.get("/subscription", can("subscription", "read"), h(async (req, res) => {
  await refreshIfStale();
  const cid = new Types.ObjectId(req.auth!.companyId!);
  const sub = await Subscription.findOne({ companyId: cid, active: true }).sort({ createdAt: -1 }).lean<any>();
  const now = new Date();
  const [current, plan, allocs, unpaid] = await Promise.all([
    sub ? SubscriptionCycle.findOne({ subscriptionId: sub._id, periodStart: { $lte: now } }).sort({ periodStart: -1 }).lean<any>() : null,
    sub ? SubscriptionPlan.findById(sub.subscriptionPlanId).select("reminderDays notifyWebApp notifyWhatsApp").lean<any>() : null,
    AiAllocation.find({ companyId: cid, allocated: { $ne: false } }).lean<any[]>(),
    SubscriptionCycle.find({ companyId: cid, status: { $in: ["unpaid", "overdue", "expired"] } }).sort({ periodEnd: 1 }).limit(24).lean<any[]>(),
  ]);
  const models = await AiAgent.find({ _id: { $in: allocs.map((a) => a.agentId) } }).select("name llmVersion companyRate").lean<any[]>();
  const [cur] = current ? await enrichCycles([current]) : [null];
  const dues = await enrichCycles(unpaid);
  res.json({
    subscription: sub ? { planName: sub.planName, amount: sub.amount, frequency: sub.frequency, startDate: sub.startDate, discountType: sub.discountType, discountValue: sub.discountValue } : null,
    reminders: plan ? { days: plan.reminderDays, webApp: plan.notifyWebApp, whatsApp: plan.notifyWhatsApp } : null,
    current: cur,
    outstanding: { count: dues.filter((d) => d.status !== "paid").length, amount: Math.round(dues.reduce((s, d) => s + (d.status === "paid" ? 0 : d.total), 0) * 100) / 100 },
    aiAllocations: allocs.map((a) => {
      const m = models.find((x) => String(x._id) === String(a.agentId));
      return { model: m?.name, llmVersion: m?.llmVersion, rate: m?.companyRate, credits: a.credits, used: Math.round(a.used * 1000) / 1000, remaining: Math.round((a.credits - a.used) * 1000) / 1000, frequency: a.frequency, renewalDate: a.renewalDate };
    }),
  });
}));

r.get("/subscription/history", can("subscription", "read"), h(async (req, res) => {
  const q: any = { companyId: new Types.ObjectId(req.auth!.companyId!) };
  if (typeof req.query.status === "string" && ["paid", "unpaid", "overdue", "expired"].includes(req.query.status)) q.status = req.query.status;
  const { page, limit, skip } = paging(req.query);
  const [rows, total] = await Promise.all([SubscriptionCycle.find(q).sort({ periodStart: -1, _id: -1 }).skip(skip).limit(limit).select("-remindersSent -overdueNotifiedAt -expiredNotifiedAt -statusChangedBy").lean<any[]>(), SubscriptionCycle.countDocuments(q)]);
  res.json({ items: await enrichCycles(rows), page, limit, total });
}));

r.get("/billing-alert", h(async (req, res) => {
  res.json(await billingAlert(req.auth!.companyId!));
}));

r.use("/reports", reportRoutes("company"));
r.use(dpdpRoutes("company")); // Settings › DPDP: the notice, acceptance log, cookie consent, reports
r.use(mobileRoutes("company")); // Settings > Mobile App: download the apps
r.use("/roles", roleRoutes("company"));
r.use("/activity-logs", activityRoutes("company"));
r.use("/webhooks", webhookRoutes("company"));
r.use("/wa-logs", waLogRoutes("company"));
r.use(homeRoutes); // the phone's home screen, and a customer's own support tickets

export default r;
