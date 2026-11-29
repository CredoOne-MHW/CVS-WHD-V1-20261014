import mongoose, { Schema, model, models, type Model } from "mongoose";
import { currentDb } from "../lib/context";
import { LOGIN_TEMPLATE_KEYS } from "../../shared/constants";

const { ObjectId, Mixed } = Schema.Types;
const ts = { timestamps: true };

// Models are typed loosely on purpose: mongoose schema inference is very slow to typecheck.
function m<T = any>(name: string, schema: Schema): Model<T> {
  return (models[name] as Model<T>) || (model(name, schema) as unknown as Model<T>);
}

/**
 * Company-owned data lives in the company's own database (named after its company code).
 * A tenant model resolves, on every call, to the database bound to the current request
 * (see lib/context.ts) — or to the main database when none is bound. One connection pool serves all
 * databases (useDb + useCache), so this adds no connections and no latency.
 */
export const TENANT_MODELS: { name: string; schema: Schema }[] = [];
const tenantCache = new Map<string, Model<any>>();
export function tenantModelFor<T = any>(name: string, db: string | null): Model<T> {
  const base = m<T>(name, TENANT_MODELS.find((x) => x.name === name)!.schema);
  if (!db) return base;
  const k = `${db}\u0000${name}`;
  let M = tenantCache.get(k);
  if (!M) {
    const conn = mongoose.connection.useDb(db, { useCache: true });
    // indexes are created once when the database is provisioned — not on every cold start
    if ((conn as any).get?.("autoIndex") !== false) (conn as any).set?.("autoIndex", false);
    M = (conn.models[name] as Model<any>) || conn.model(name, base.schema);
    tenantCache.set(k, M);
  }
  return M as Model<T>;
}
function tm<T = any>(name: string, schema: Schema): Model<T> {
  TENANT_MODELS.push({ name, schema });
  m(name, schema); // main-database model (Super Admin records + legacy data)
  const resolve = () => tenantModelFor<T>(name, currentDb());
  return new Proxy(function () {} as any, {
    get(_t, prop) {
      const M: any = resolve();
      const v = M[prop];
      return typeof v === "function" ? v.bind(M) : v;
    },
    construct(_t, args) {
      const M: any = resolve();
      return new M(...args);
    },
  }) as Model<T>;
}

/* ───────────────────────── Identity ───────────────────────── */

const UserSchema = new Schema(
  {
    scope: { type: String, enum: ["super", "company"], required: true, index: true },
    companyId: { type: ObjectId, ref: "Company", index: true },
    name: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: String,
    passwordHash: { type: String, required: true },
    roleId: { type: ObjectId, ref: "Role" }, // null = owner/full access within plan
    isOwner: { type: Boolean, default: false },
    /**
     * A customer who signs in to talk to the company, rather than someone who works there.
     *
     * The same User row either way — one sign-in, one password policy, one place to deactivate — but a
     * customer is shown as a customer, is kept out of staff listings, and is optionally tied to the Client
     * or Lead record they already exist as elsewhere, so a conversation sits next to their history instead
     * of beside it.
     */
    kind: { type: String, enum: ["staff", "customer"], default: "staff", index: true },
    clientId: { type: ObjectId, index: true, sparse: true },
    leadId: { type: ObjectId, index: true, sparse: true },
    active: { type: Boolean, default: true },
    lastLoginAt: Date,
    tokenVersion: { type: Number, default: 0 }, // bump to revoke all sessions
  },
  ts
);
UserSchema.index({ email: 1 }, { unique: true });
export const User = m<any>("User", UserSchema);

const CompanySchema = new Schema(
  {
    name: { type: String, required: true },
    code: { type: String, required: true, uppercase: true, trim: true, unique: true },
    contactPerson: String,
    phone: String,
    whatsapp: String, // 10 digits, no +91
    email: { type: String, required: true, lowercase: true },
    plan: { type: String, default: "Trial", index: true }, // name of a Plan document
    gstin: String,
    address: String,
    /* Company details tab */
    legalName: String, // "M/S. …" — the name on invoices
    businessType: String, // from BUSINESS_TYPES
    city: String,
    state: String,
    pin: String,
    contactEmail: String, // where the platform writes to, when different from `email`
    /* DPDP: who answers a data-protection request, named in the notice */
    dpdpOfficer: String,
    dpdpOfficerEmail: String,
    /* Website builder (Super Admin › Company › Website) — see shared/site.ts */
    site: { type: Mixed, default: {} },
    /* The company's Android / iOS apps (Super Admin › Company › Mobile App) — see shared/mobile.ts */
    mobile: { type: Mixed, default: {} },
    status: { type: String, enum: ["active", "inactive"], default: "active", index: true },
    trialEndsAt: Date,
    deletedAt: Date,

    /* White-label: <slug>.<APP_BASE_DOMAIN> and an optional own domain */
    slug: { type: String, lowercase: true, trim: true, unique: true, sparse: true }, // "short name" — from the company name
    slugAliases: { type: [String], default: undefined, index: true }, // earlier short names: old <slug>.<base> links keep working
    customDomain: { type: String, lowercase: true, trim: true, unique: true, sparse: true },
    s3Folder: String, // "<base>/<Company Code>" — logo/, banner/, brain/, <Client Code>/<Attachment Type>/ live under it
    s3Enabled: { type: Boolean, default: true }, // Super Admin › "S3 storage required"; off = no S3 folder, uploads refused
    // Super Admin › Company › Modules: per-company override of the plan, per module or sub-module ("clients:invoice").
    // { [key]: { mode: "custom", perm: {create,read,update,delete} } | { mode: "paused" } } — absent = follow the plan
    moduleAccess: { type: Mixed, default: {} },
    /* Super Admin › Company › Mobile Modules: which modules (and sub-modules) the company's apps may use.
       Absent = every module the company has. Who may open one still follows the plan, moduleAccess and roles. */
    mobileModules: { type: [String], default: undefined },
    /* Super Admin › Company › White label — see shared/platform.ts WhiteLabel */
    whiteLabel: { type: Mixed, default: {} },
    /**
     * What this company is actually looking for — the terms the opportunity score is measured against.
     * Empty means the score is exactly what it always was.
     */
    businessAsk: { offerings: [String], accounts: [String], regions: [String] },
    /* Super Admin › Company › Cron Jobs: { [job key]: { on, unit, every, at } } — absent = the platform default */
    cron: { type: Mixed, default: {} },
    /* Super Admin › Company › Retention Policy: { [log kind]: days } — 0 = keep for ever, absent = the default */
    retention: { type: Mixed, default: {} },
    /* Super Admin › Company › Notifications: { [notification key]: { mobile, desktop, sound } } */
    notify: { type: Mixed, default: {} },
    notifySound: String, // one sound for all, overriding each row
    s3CreatedAt: Date, // when the S3 folder tree was created
    dbName: String, // the company's own MongoDB database (= company code at creation; never changes)
    dbReadyAt: Date, // set once the database exists and the company's data lives there
    branding: {
      shortName: String, // display short name, e.g. "Wellness Hive"
      tagline: String, // e.g. "Diagnostic Centre · Polyclinic · Elder Care"
      headline: String, // login hero headline
      subheadline: String, // login hero paragraph
      footerText: String,
      themeColor: { type: String, default: "#2f5c24" },
      accentColor: { type: String, default: "#d9b52a" },
      logoKey: String,
      bannerKey: String,
      faviconKey: String,
      loginLayout: { type: String, enum: ["split", "banner", "centered"], default: "split" },
      loginTemplate: { type: String, enum: [...LOGIN_TEMPLATE_KEYS] }, // one of 10 designs; unset = derived from loginLayout
      supportEmail: String,
      supportPhone: String,
      /* Login page colours — each part may override the design's own colour ("" / absent = Auto) */
      loginColors: { type: Mixed, default: undefined },
      /* Per-app look: { web: {...}, mobile: { theme, useThemeColors, posterKey, iconKey } } */
      appTheme: { type: Mixed, default: undefined },
      /** Custom notification sounds uploaded for this company: { key, name, format, size } */
      sounds: { type: [Mixed], default: undefined },
      updatedAt: Date,
    },
    domain: {
      verifyToken: String, // unique TXT value for _credoone-verify.<domain>
      ownershipVerified: Boolean,
      vercelAdded: Boolean,
      verified: Boolean, // ownership verified on Vercel (or no challenge needed)
      configured: Boolean, // DNS points to us and TLS can be issued
      verification: { type: [{ type: { type: String }, domain: String, value: String, reason: String }], default: undefined },
      recommendedIPv4: String,
      recommendedCNAME: String,
      lastCheckedAt: Date,
      lastError: String,
    },
  },
  ts
);
export const Company = m<any>("Company", CompanySchema);

/**
 * One run of a background job — for the Cron Jobs tab (last run, how long it took, what it did) and so a
 * per-company schedule can be honoured: a job only works for a company when its own interval has elapsed.
 * `companyId` is absent for platform-wide jobs.
 */
const CronRunSchema = new Schema(
  {
    job: { type: String, required: true }, // CRON_JOBS key
    companyId: { type: ObjectId, default: null },
    startedAt: { type: Date, required: true },
    ms: Number,
    ok: { type: Boolean, default: true },
    result: Mixed, // whatever the job returned (counts)
    error: String,
    by: String, // "cron" or the Super Admin who pressed Run now
  },
  ts
);
CronRunSchema.index({ job: 1, companyId: 1, startedAt: -1 });
CronRunSchema.index({ startedAt: 1 });
export const CronRun = m<any>("CronRun", CronRunSchema);

/**
 * One build of a company's app. Created when Build is pressed, updated by the GitHub workflow as it runs,
 * and finished with the key of the signed file in the company's own S3 folder. Rows are kept, so a company
 * can always go back to an earlier build — and Android needs every build signed with the same key.
 */
const MobileBuildSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    companyCode: String,
    platform: { type: String, enum: ["android", "ios"], required: true },
    version: { type: String, required: true }, // <base>.<n>
    buildNumber: Number, // n
    bundleId: String,
    appName: String,
    status: { type: String, enum: ["queued", "building", "ready", "failed", "cancelled", "paused"], default: "queued", index: true },
    runId: String, // the GitHub Actions run
    runUrl: String,
    /**
     * How far along, 0–100, and the plain sentence under the bar.
     *
     * The workflow reports these as it passes each step, so they are what actually happened rather than a
     * timer pretending to be progress. `phase` is the step's own words — "Waiting for a build machine",
     * "Bundling the app" — because a bar with no words says only that something is happening.
     */
    progress: { type: Number, default: 0 },
    phase: String,
    /** Paused builds remember who stopped them and where, so Resume can say what it is resuming. */
    pausedBy: String,
    pausedAt: Date,
    resumeCount: { type: Number, default: 0 },
    fileKey: String, // <CODE>/app/<platform>/<version>/<file>
    fileName: String,
    fileSize: Number,
    sha256: String,
    target: { type: String, enum: ["test", "store"], default: "test" }, // direct install, or for the stores
    store: {
      // only a store build fills this in
      uploaded: Boolean,
      track: String, // "internal" on Play, "TestFlight" on Apple
      at: Date,
      message: String,
    },
    signedBy: { type: String, enum: ["platform", "github", "none"] }, // which key this build was signed with
    signingFingerprint: String,
    trigger: { type: String, enum: ["manual", "push", "auto"], default: "manual" }, // what started it
    notes: String,
    error: String,
    startedBy: String,
    startedAt: Date,
    finishedAt: Date,
    downloads: { type: Number, default: 0 },
  },
  ts
);
MobileBuildSchema.index({ companyId: 1, platform: 1, createdAt: -1 });
MobileBuildSchema.index({ status: 1, createdAt: -1 }); // the all-company release console
MobileBuildSchema.index({ companyId: 1, status: 1 });
export const MobileBuild = m<any>("MobileBuild", MobileBuildSchema);

/**
 * The Android signing key of one company's app. Android refuses an update signed with a different key, so
 * this is made once and kept for the life of the app. The keystore and both passwords are stored encrypted
 * (AES-256-GCM, under MOBILE_SIGNING_SECRET) — see server/lib/signing.ts. Nothing here reaches a browser.
 */
const MobileSigningKeySchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, unique: true }, // one key per company, enforced here
    companyCode: String,
    platform: { type: String, default: "android" },
    alias: String,
    keystore: String, // encrypted
    storePass: String, // encrypted
    keyPass: String, // encrypted
    fingerprint: String, // SHA-256 of the certificate — safe to show
    createdBy: String,
  },
  ts
);
export const MobileSigningKey = m<any>("MobileSigningKey", MobileSigningKeySchema);

/** One document per plan tier: which company modules + CRUD scope are allowed. */
const PlanSchema = new Schema(
  {
    name: { type: String, required: true, unique: true },
    description: String,
    priceMonthly: { type: Number, default: 0 },
    leadLimit: { type: Number, default: 0 }, // 0 = unlimited
    userLimit: { type: Number, default: 0 },
    permissions: { type: Mixed, default: {} }, // PermMap
    active: { type: Boolean, default: true },
  },
  ts
);
export const Plan = m<any>("Plan", PlanSchema);

/** Roles: scope=super → SA staff roles; scope=company → roles inside one company (capped by plan). */
const RoleSchema = new Schema(
  {
    scope: { type: String, enum: ["super", "company"], required: true },
    companyId: { type: ObjectId, ref: "Company", index: true },
    name: { type: String, required: true },
    plan: String, // SA-side role templates are defined per plan
    permissions: { type: Mixed, default: {} },
  },
  ts
);
export const Role = tm<any>("Role", RoleSchema);

/* ───────────────────────── Leads ───────────────────────── */

const AttributionSchema = new Schema(
  {
    at: { type: Date, default: Date.now },
    source: String,
    connectorId: { type: ObjectId, ref: "Connector" },
    campaign: String,
    medium: String,
    referral: String,
    utm: { type: Mixed },
    raw: { type: Mixed },
  },
  { _id: false }
);

const LeadSchema = new Schema(
  {
    companyId: { type: ObjectId, ref: "Company", required: true, index: true },
    name: { type: String, default: "" },
    companyName: { type: String, default: "" }, // business the lead represents (B2B); shown on Lead and carried to Client
    whatsapp: { type: String, index: true },
    phone: { type: String, index: true },
    email: { type: String, lowercase: true },
    address: String,
    comments: String,
    source: { type: String, default: "manual", index: true },
    campaign: String,
    medium: String,
    referral: String,
    profileUrl: String, // public profile / post link (Public Web Prospecting leads without phone or email)
    status: { type: String, default: "New", index: true },
    lostReason: String,
    lostReasonOther: String,
    score: { type: Number, default: 0 },
    /** Why the score is what it is, as it was when the lead was last scored. */
    scoreReasons: [{ label: String, points: Number }],
    nextFollowUpAt: { type: Date, index: true },
    assignedTo: { type: ObjectId, ref: "User" },
    consent: {
      whatsapp: Boolean,
      email: Boolean,
      text: String,
      capturedAt: Date,
      ip: String,
    },
    attribution: { type: [AttributionSchema], default: [] }, // full history, first touch = [0]
    remarks: {
      type: [{ at: { type: Date, default: Date.now }, by: String, text: String, statusFrom: String, statusTo: String }],
      default: [],
    },
    customFields: { type: Mixed, default: {} },
    services: { type: [String], default: undefined }, // from the company's Service master (names; kept in sync with serviceLines)
    serviceLines: { type: [{ _id: false, service: String, licenses: Number }], default: undefined }, // service / product + No of Licenses
    business: {
      gst: String,
      tradeLicence: String,
      pan: String,
      registeredAddress: String,
      communicationAddress: String,
      commSameAsRegistered: Boolean,
      ownerEmail: String,
      ownerPhone: String,
      ownerPan: String,
      ownerAadhaarEnc: String, // AES-256-GCM; only the last 4 digits are ever shown
      ownerAadhaarLast4: String,
    },
    // Client module: a lead becomes a client when its status turns "Converted / Service Initiated"
    isClient: Boolean,
    clientCode: String, // e.g. WHD-C0001 — what the client types on the support page
    clientSince: Date,
    serviceStage: String, // Kanban column id
    stageAt: Date,
    deletedAt: Date,
  },
  ts
);
LeadSchema.index({ companyId: 1, createdAt: -1 });
LeadSchema.index({ companyId: 1, isClient: 1, createdAt: -1 });
LeadSchema.index({ companyId: 1, isClient: 1, serviceStage: 1, stageAt: -1 });
LeadSchema.index({ companyId: 1, status: 1, isClient: 1 });
LeadSchema.index({ companyId: 1, clientCode: 1 }, { unique: true, partialFilterExpression: { clientCode: { $type: "string" } } });
LeadSchema.index({ companyId: 1, profileUrl: 1 }, { partialFilterExpression: { profileUrl: { $type: "string" } } });
LeadSchema.index({ companyId: 1, status: 1, updatedAt: -1 });
// dashboard + list sorts (performance): follow-ups due, score sort, recently updated
LeadSchema.index({ companyId: 1, nextFollowUpAt: 1 }, { partialFilterExpression: { nextFollowUpAt: { $type: "date" } } });
LeadSchema.index({ companyId: 1, score: -1 });
LeadSchema.index({ companyId: 1, updatedAt: -1 });
LeadSchema.index({ name: "text", email: "text", phone: "text", whatsapp: "text", comments: "text" });
export const Lead = tm<any>("Lead", LeadSchema);

/* ───────────────────────── Integrations ───────────────────────── */

const ConnectorSchema = new Schema(
  {
    companyId: { type: ObjectId, ref: "Company", required: true, index: true },
    type: { type: String, required: true },
    name: { type: String, required: true },
    key: { type: String, required: true, unique: true }, // public id used in the intake URL
    secretEnc: String, // HMAC / API key (encrypted)
    verifyToken: String, // Meta verify token
    // "key": REST API / webhook — every call must carry the API key (x-api-key, ?key=) or an HMAC signature.
    // Website-form and WhatsApp connectors created before this existed have no value and keep their older checks.
    authMode: String,
    defaultSource: String,
    defaultCampaign: String,
    defaultMedium: String,
    fieldMap: { type: Mixed, default: {} }, // { name: "full_name", phone: "data.mobile" }
    config: { type: Mixed, default: {} }, // non-secret settings (Google Search keywords, MCP server URL / tool …)
    configSecretEnc: String, // encrypted JSON of secrets (search API key, MCP bearer token …)
    // Sign-in (SSO) connectors — Facebook, Instagram, LinkedIn, Google Sheets. Tokens are encrypted; never returned to the browser.
    // { provider, account: {id,name}, tokenEnc, refreshEnc, expiresAt, scopes, status, error, connectedAt, connectedBy }
    oauth: Mixed,
    // What the company picked after signing in: { pages:[{id,name,tokenEnc,ig?}], adAccounts:[{id,name}], organizations:[{id,name}], sheet:{id,title,tab,row} }
    sso: Mixed,
    consent: Mixed, // DPDP Act consent: { version, purposes, all, by, at, ip, withdrawnAt }
    lastRunAt: Date, // pull connectors (Google Search, MCP): last scheduled / manual run
    lastRun: Mixed, // { ok, found, created, duplicates, error }
    pullCursor: Date, // IndiaMART / TradeIndia: end of the last successfully pulled window
    prospect: Mixed, // Public Web Prospecting: { queue, seededAt, workedAt, today, log, lockUntil }
    prospectSeen: { type: [String], default: undefined }, // hashes of pages/posts already read (last 3000)
    active: { type: Boolean, default: true },
    stats: { received: { type: Number, default: 0 }, created: { type: Number, default: 0 }, duplicates: { type: Number, default: 0 }, failed: { type: Number, default: 0 }, ignored: { type: Number, default: 0 }, lastAt: Date },
  },
  ts
);
export const Connector = tm<any>("Connector", ConnectorSchema);

/** Every inbound delivery. Unique (connectorId, idemKey) gives idempotency; failed rows are retried by cron. */
const IntakeEventSchema = new Schema(
  {
    companyId: { type: ObjectId, index: true },
    connectorId: { type: ObjectId, index: true },
    idemKey: { type: String, required: true },
    status: { type: String, enum: ["processing", "created", "merged", "failed", "dead"], default: "processing", index: true },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: Date,
    leadId: ObjectId,
    error: String,
    payload: Mixed,
    /** keys the sender posted that did not reach the lead — shown on the Deliveries tab */
    unused: [String],
    /** set when somebody decides a stuck delivery is not worth saving: it leaves the panel, the payload stays */
    dismissedAt: Date,
    dismissedBy: String,
  },
  ts
);
IntakeEventSchema.index({ connectorId: 1, idemKey: 1 }, { unique: true });
IntakeEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });
IntakeEventSchema.index({ companyId: 1, status: 1, createdAt: -1 }); // Integration › Needs attention
IntakeEventSchema.index({ status: 1, nextAttemptAt: 1 }); // retry cron
export const IntakeEvent = tm<any>("IntakeEvent", IntakeEventSchema);

/** People removed from Leads who must not be collected again by Public Web Prospecting. Only one-way hashes are kept. */
const SuppressionSchema = new Schema({ hash: { type: String, required: true }, at: { type: Date, default: Date.now } });
SuppressionSchema.index({ hash: 1 }, { unique: true });
export const Suppression = tm<any>("Suppression", SuppressionSchema);

/* ───────────────────────── Clients (Client module) ───────────────────────── */

/** Atomic per-company sequences (client codes, ticket numbers). */
const CounterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } });
export const Counter = tm<any>("Counter", CounterSchema);

/** Service master: one list per company, used by Leads (Service) and client payments (Service Type). */
const ServiceTypeSchema = new Schema({ companyId: { type: ObjectId, required: true }, name: { type: String, required: true }, key: { type: String, required: true } }, ts);
ServiceTypeSchema.index({ companyId: 1, key: 1 }, { unique: true });
export const ServiceType = tm<any>("ServiceType", ServiceTypeSchema);

/** Kanban columns for the client service journey (editable; one document per company). */
const ClientBoardSchema = new Schema(
  { companyId: { type: ObjectId, required: true }, columns: { type: [{ id: String, name: String, color: String }], default: [] } },
  ts
);
ClientBoardSchema.index({ companyId: 1 }, { unique: true });
export const ClientBoard = tm<any>("ClientBoard", ClientBoardSchema);

export const TICKET_STATUSES = ["Open", "In Progress", "On Hold", "Resolved", "Closed"] as const;
const SupportTicketSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true },
    ticketNo: { type: String, required: true }, // e.g. T-000123
    clientId: { type: ObjectId, required: true }, // the client's lead id
    clientCode: String,
    clientName: String,
    category: { type: String, enum: ["Support", "Request", "Grievance"], required: true },
    description: { type: String, required: true },
    status: { type: String, enum: [...TICKET_STATUSES], default: "Open" },
    via: { type: String, enum: ["portal", "staff"], default: "portal" },
    history: { type: [{ at: { type: Date, default: Date.now }, by: String, from: String, to: String, note: String, notified: Boolean }], default: [] },
    closedAt: Date,
  },
  ts
);
SupportTicketSchema.index({ companyId: 1, ticketNo: 1 }, { unique: true });
SupportTicketSchema.index({ companyId: 1, status: 1, updatedAt: -1 });
SupportTicketSchema.index({ companyId: 1, clientId: 1, createdAt: -1 });
export const SupportTicket = tm<any>("SupportTicket", SupportTicketSchema);

/** Payment Details: what a client pays for which service, recurring (with frequency) or on-demand (price mapping). */
const ClientPlanSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true },
    clientId: { type: ObjectId, required: true },
    clientCode: String,
    clientName: String,
    serviceType: { type: String, required: true },
    rate: Number, // per licence (₹); amount = rate × licenses
    licenses: Number, // from the client's service lines (kept in sync when the client is edited)
    amount: { type: Number, required: true, min: 0 },
    type: { type: String, enum: ["recurring", "on_demand"], required: true },
    frequency: { type: String, enum: ["on_demand", "weekly", "monthly", "quarterly", "half_yearly", "yearly"], required: true },
    startDate: Date, // recurring: first due date
    active: { type: Boolean, default: true },
    lastReminderAt: Date,
  },
  ts
);
ClientPlanSchema.index({ companyId: 1, createdAt: -1 });
ClientPlanSchema.index({ companyId: 1, clientId: 1, createdAt: -1 }); // Sales Order grouped by client
ClientPlanSchema.index({ companyId: 1, clientId: 1, serviceType: 1 });
ClientPlanSchema.index({ companyId: 1, type: 1, active: 1 });
export const ClientPlan = tm<any>("ClientPlan", ClientPlanSchema);

/** One payment due / received. Recurring dues are generated from Payment Details; on-demand ones are created by staff. */
const ClientPaymentSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true },
    kind: { type: String, enum: ["recurring", "on_demand"], required: true },
    planId: ObjectId,
    clientId: { type: ObjectId, required: true },
    clientCode: String,
    clientName: String,
    services: { type: [String], default: [] },
    dueDate: { type: Date, required: true },
    amount: { type: Number, required: true, min: 0 },
    discountType: { type: String, enum: ["fixed", "percent"], default: "fixed" },
    discountValue: { type: Number, default: 0 },
    discountAmount: { type: Number, default: 0 },
    gross: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ["unpaid", "overdue", "paid"], default: "unpaid" },
    paidAt: Date,
    mode: { type: String, enum: ["NEFT", "CASH", "UPI", "Card", "RTGS"] },
    txnId: String,
    remarks: String,
    lastReminderAt: Date,
    // proof of payment etc. — S3: <base>/<Company Code>/<Client Code>/Payment/<file>
    attachments: { type: [{ type: { type: String }, key: String, fileName: String, size: Number, mime: String, at: { type: Date, default: Date.now }, by: String }], default: undefined },
  },
  ts
);
ClientPaymentSchema.index({ companyId: 1, kind: 1, status: 1, dueDate: 1 });
ClientPaymentSchema.index({ companyId: 1, status: 1, paidAt: -1 });
ClientPaymentSchema.index({ companyId: 1, clientId: 1, dueDate: -1 });
ClientPaymentSchema.index({ companyId: 1, status: 1, dueDate: 1 }); // Outstanding (due till today) vs Upcoming
ClientPaymentSchema.index({ planId: 1, dueDate: 1 }, { unique: true, partialFilterExpression: { planId: { $type: "objectId" } } });
export const ClientPayment = tm<any>("ClientPayment", ClientPaymentSchema);

/* ───────────────────────── Chat and notices ─────────────────────────
 * Everything here lives in the company's own database. A member's phone number and e-mail address are never
 * copied into a thread: the name is denormalised so a list can be drawn in one read, and nothing else is.
 */

const ChatThreadSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    kind: { type: String, enum: ["direct", "group"], required: true },
    name: String, // groups only
    iconKey: String, // groups only
    about: String,
    /** direct threads: the two user ids, sorted, joined with ":" — makes a second thread impossible */
    pairKey: { type: String, index: true, sparse: true },
    members: { type: [{ userId: ObjectId, name: String, role: String, isAdmin: Boolean, joinedAt: Date, mutedUntil: Date }], default: [] },
    memberIds: { type: [ObjectId], default: [], index: true }, // for "my threads" in one query
    createdBy: String,
    /** `byId` is what lets the conversation list show a tick on your own last message, as a phone does. */
    lastMessage: { text: String, by: String, byId: ObjectId, at: Date, kind: String },
    archivedAt: Date,
  },
  ts
);
ChatThreadSchema.index({ companyId: 1, memberIds: 1, "lastMessage.at": -1 });
ChatThreadSchema.index({ companyId: 1, pairKey: 1 }, { unique: true, sparse: true });
export const ChatThread = tm<any>("ChatThread", ChatThreadSchema);

const ChatMessageSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    threadId: { type: ObjectId, required: true, index: true },
    kind: { type: String, enum: ["text", "system", "file"], default: "text" },
    // a file message still carries text — the caption, or the file name when there is none
    text: { type: String, required: true },
    /** Set only on a file message. The bytes live in the company's own S3 folder, never in the database. */
    file: {
      key: String, // the S3 object key
      name: String,
      size: Number,
      mime: String,
      width: Number, // images only, so a thumbnail can hold its shape before it loads
      height: Number,
    },
    byId: ObjectId,
    byName: String,
    /** who has read it — ids only, so a read receipt costs nothing to send */
    readBy: { type: [ObjectId], default: [] },
    editedAt: Date,
    deletedAt: Date,
  },
  ts
);
ChatMessageSchema.index({ companyId: 1, threadId: 1, createdAt: -1 });
export const ChatMessage = tm<any>("ChatMessage", ChatMessageSchema);

/** A phone that may be sent a push. One row per device per user; the token is replaced when it changes. */
const PushDeviceSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    userId: { type: ObjectId, required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, enum: ["android", "ios", "web"], default: "android" },
    appVersion: String,
    lastSeenAt: Date,
    failures: { type: Number, default: 0 },
  },
  ts
);
export const PushDevice = tm<any>("PushDevice", PushDeviceSchema);

/** The scrolling notice an administrator puts across the top of every screen in the apps. */
const AnnouncementSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    text: { type: String, required: true },
    tone: { type: String, enum: ["info", "warning", "success"], default: "info" },
    active: { type: Boolean, default: true, index: true },
    push: { type: Boolean, default: false }, // also send it as a push notification
    startsAt: Date,
    endsAt: Date,
    createdBy: String,
    seenBy: { type: Number, default: 0 },
  },
  ts
);
AnnouncementSchema.index({ companyId: 1, active: 1, endsAt: 1 });
export const Announcement = tm<any>("Announcement", AnnouncementSchema);

/* ───────────────────────── DPDP consent ───────────────────────── */

/**
 * The notice a company shows before collecting personal data. One row per published version, so an older
 * acceptance always points at the exact text that was accepted. `companyId: null` is the platform's default,
 * which a company starts from. Lives in the main database, beside the Company it belongs to.
 */
const DpdpDocumentSchema = new Schema(
  {
    companyId: { type: ObjectId, default: null, index: true },
    title: { type: String, required: true },
    version: { type: Number, default: 1 },
    source: { type: String, enum: ["builtin", "upload"], default: "builtin" },
    markdown: String, // the written document (source: builtin)
    html: String, // what the consent screen shows — rendered from markdown, or extracted from the upload
    fileKey: String, // the original PDF / Word file in S3 (source: upload), offered as a download
    fileName: String,
    fileType: String,
    words: Number,
    active: { type: Boolean, default: false, index: true },
    publishedAt: Date,
    publishedBy: String,
    notes: String,
  },
  ts
);
DpdpDocumentSchema.index({ companyId: 1, active: 1 });
DpdpDocumentSchema.index({ companyId: 1, version: -1 });
export const DpdpDocument = m<any>("DpdpDocument", DpdpDocumentSchema);

/**
 * One person's acceptance, with the evidence that they read it: how far they scrolled, how long they had the
 * notice open, when they reached the end and when they pressed Accept. Kept in the company's own database.
 */
const DpdpConsentSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    documentId: { type: ObjectId, required: true },
    documentVersion: Number,
    subjectKind: { type: String, enum: ["visitor", "lead", "client", "user"], default: "visitor" },
    subjectId: String, // lead / client / user id when known
    visitorId: { type: String, index: true }, // browser id for someone not signed in
    name: String,
    email: String,
    phone: String,
    purposes: { type: [String], default: [] },
    source: { type: String, enum: ["website", "app", "crm", "form", "import"], default: "website" },
    page: String, // where the notice was opened from
    openedAt: Date,
    readSeconds: Number,
    scrollPct: Number,
    reachedEndAt: Date,
    acceptedAt: Date,
    withdrawnAt: Date,
    withdrawnBy: String,
    ip: String,
    userAgent: String,
  },
  ts
);
DpdpConsentSchema.index({ companyId: 1, acceptedAt: -1 });
DpdpConsentSchema.index({ companyId: 1, email: 1 });
DpdpConsentSchema.index({ companyId: 1, phone: 1 });
export const DpdpConsent = tm<any>("DpdpConsent", DpdpConsentSchema);

/** What a visitor chose in the cookie banner. One current row per browser, with its history kept by version. */
const CookieConsentSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    visitorId: { type: String, required: true },
    categories: { type: Mixed, default: {} }, // { necessary: true, preferences, analytics, marketing }
    policyVersion: Number,
    choice: { type: String, enum: ["all", "necessary", "custom"], default: "custom" },
    page: String,
    ip: String,
    userAgent: String,
    decidedAt: Date,
  },
  ts
);
CookieConsentSchema.index({ companyId: 1, decidedAt: -1 });
CookieConsentSchema.index({ companyId: 1, visitorId: 1 });
export const CookieConsent = tm<any>("CookieConsent", CookieConsentSchema);

/**
 * A deleted client, kept whole. Deleting a client (Client › Clients › Delete, WhatsApp-OTP verified) takes a full
 * snapshot — profile, sales orders, invoices, pay-ins and tickets — before the live rows are removed, so the books
 * can always be reconstructed and nothing is silently lost. S3 attachments are left untouched.
 */
const ClientArchiveSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true },
    clientId: { type: ObjectId, required: true },
    clientCode: String,
    clientName: String,
    deletedBy: String,
    reason: String,
    counts: { plans: Number, invoices: Number, payins: Number, tickets: Number, invoiceAmount: Number, payinAmount: Number },
    snapshot: Schema.Types.Mixed, // { client, plans, payments, tickets }
  },
  ts
);
ClientArchiveSchema.index({ companyId: 1, createdAt: -1 });
ClientArchiveSchema.index({ companyId: 1, clientId: 1 });
export const ClientArchive = tm<any>("ClientArchive", ClientArchiveSchema);

/* ───────────────────────── WhatsApp ───────────────────────── */

const WebhookSchema = new Schema(
  {
    scope: { type: String, enum: ["super", "company"], required: true },
    companyId: { type: ObjectId, ref: "Company", index: true },
    name: { type: String, required: true },
    event: { type: String, required: true, index: true },
    description: String,
    url: { type: String, required: true },
    method: { type: String, enum: ["POST", "PUT", "PATCH", "GET"], default: "POST" },
    headersEnc: String, // encrypted JSON
    templateName: String,
    singleLine: { type: Boolean, default: true },
    lineSeparator: { type: String, default: " | " },
    maxChars: { type: Number, default: 800 },
    // extra 10-digit numbers that get a copy of every message this webhook sends (e.g. owner, manager)
    extraNumbers: { type: [String], default: undefined },
    // "AI insights" event only: when to send the digest automatically (IST)
    schedule: { freq: { type: String, enum: ["off", "daily", "weekly"] }, hour: Number, weekday: Number, days: Number },
    lastScheduledKey: String, // idempotency: one scheduled send per day/week
    payloadTemplate: { type: String, required: true },
    active: { type: Boolean, default: true },
  },
  ts
);
export const Webhook = tm<any>("Webhook", WebhookSchema);

/* ───────────── Campaigns ───────────── */

/**
 * One campaign: what to send, who to, and when.
 *
 * Recipients live in their own collection rather than in an array here, because a list is uploaded from a
 * spreadsheet and can be long, and because each one needs its own outcome. Keeping them separate means a
 * campaign of ten thousand numbers is still one small document, and a retry touches one row.
 *
 * Nothing is ever sent from this record directly. The worker reads it, and every send goes out through the
 * machinery that already exists — a WhatsApp webhook, with its own retries and its own log.
 */
const CampaignSchema = new Schema(
  {
    companyId: { type: ObjectId, ref: "Company", index: true },
    kind: { type: String, enum: ["whatsapp", "phone"], required: true, index: true },
    name: { type: String, required: true },
    status: { type: String, enum: ["draft", "scheduled", "sending", "paused", "done", "cancelled"], default: "draft", index: true },

    /* WhatsApp */
    webhookId: ObjectId, // an existing company webhook — its URL, headers and template are used as they are
    text: String,
    /** Images, video and documents already uploaded. The URL reaches the webhook template as a parameter. */
    attachments: [{ kind: String, key: String, name: String, mime: String }],
    /** Carousel cards. Only sendable once Meta has approved a carousel template, so this stays empty for now. */
    carouselTemplate: String,

    /* Phone */
    api: {
      /** "generic" is the plain HTTP call shipped in v1.19.0; "sarvam" builds Sarvam's outbound request. */
      provider: { type: String, enum: ["generic", "sarvam"], default: "generic" },
      /* Sarvam */
      orgId: String,
      workspaceId: String,
      appId: String,
      appVersion: Number,
      appType: { type: String, default: "agent" },
      connectionId: String,
      agentPhoneNumber: String,
      initialBotMessage: String,
      initialStateName: String,
      /** One of Sarvam's thirteen `initial_language_name` values; the language the agent opens in. */
      initialLanguage: String,
      /**
       * The agent variables to send, as the app defines them.
       *
       * **Every Sarvam app declares its own variables, and sending one it has not declared fails the whole
       * call.** v1.20.0 hardcoded the eleven names from the example request in Sarvam's documentation,
       * which is a template rather than a list of what exists; app `Conversatio-…` declares three of them
       * and answered HTTP 422 naming the other eight. There is no documented endpoint that returns an
       * app's variables, so they cannot be discovered — they have to be configured.
       *
       * `value` may contain {{name}}, {{phone}} and {{context}}, substituted per recipient. A variable the
       * agent fills in during the call is listed with an empty value, which is what Sarvam expects.
       */
      agentVariables: [{ _id: false, name: String, value: String }],
      webhookUrl: String,
      url: String,
      method: { type: String, enum: ["POST", "PUT", "GET"], default: "POST" },
      keyEnc: String, // encrypted; optional, as some providers authenticate in the URL
      keyHeader: { type: String, default: "x-api-key" },
      context: String, // what the voice agent should say or work from
      language: String,
    },

    /** When it should go. Empty means it waits for Send now. */
    scheduledAt: { type: Date, index: true },
    counts: { total: { type: Number, default: 0 }, sent: { type: Number, default: 0 }, failed: { type: Number, default: 0 } },
    startedAt: Date,
    finishedAt: Date,
    createdBy: String,
    lastError: String,
  },
  { timestamps: true }
);
CampaignSchema.index({ companyId: 1, kind: 1, createdAt: -1 });
CampaignSchema.index({ status: 1, scheduledAt: 1 }); // the worker's own query

/**
 * One person on one campaign, with their own outcome.
 *
 * `phone` is stored normalised so the same number cannot be added twice by arriving in two shapes, which
 * is the ordinary result of pasting one list and uploading another.
 */
const CampaignRecipientSchema = new Schema(
  {
    companyId: { type: ObjectId, ref: "Company", index: true },
    campaignId: { type: ObjectId, ref: "Campaign", required: true, index: true },
    name: String,
    phone: { type: String, required: true },
    status: { type: String, enum: ["pending", "sent", "failed", "skipped"], default: "pending", index: true },
    error: String,
    sentAt: Date,
    attempts: { type: Number, default: 0 },
    /**
     * A row created by **Test on this number**, not by the recipient list.
     *
     * It exists so the result is visible on the Recipients tab, and it is excluded from everything the
     * campaign itself does: the worker never claims it, and it is not counted in sent or failed. Before
     * v1.20.2 a test wrote an ordinary row and then ran the real campaign worker over the whole queue,
     * which finished the campaign and could have dialled the actual list.
     */
    isTest: { type: Boolean, default: false },
  },
  { timestamps: true }
);
CampaignRecipientSchema.index({ campaignId: 1, phone: 1 }, { unique: true });
CampaignRecipientSchema.index({ campaignId: 1, status: 1 });

export const Campaign = tm<any>("Campaign", CampaignSchema);
export const CampaignRecipient = tm<any>("CampaignRecipient", CampaignRecipientSchema);

const EventTypeSchema = new Schema(
  {
    companyId: { type: ObjectId, ref: "Company", index: true },
    key: { type: String, required: true },
    label: { type: String, required: true },
    sampleMessage: String,
  },
  ts
);
EventTypeSchema.index({ companyId: 1, key: 1 }, { unique: true });
export const EventType = tm<any>("EventType", EventTypeSchema);

const WaLogSchema = new Schema(
  {
    scope: { type: String, enum: ["super", "company"], index: true },
    companyId: { type: ObjectId, index: true },
    webhookId: ObjectId,
    event: { type: String, index: true },
    trigger: String, // manual | bulk | auto | test | resend | cron
    to: { type: String, index: true },
    name: String,
    result: { type: String, enum: ["success", "failed"], index: true },
    httpStatus: Number,
    detail: String,
    part: String, // "1/3"
    attempts: Number,
    request: Mixed, // { url, method, body }
    response: Mixed,
    triggeredBy: String,
    // automatic redelivery after a provider outage (background job): scheduled → delivered | dead
    retry: { status: String, attempts: Number, nextAt: Date, lastError: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
WaLogSchema.index({ scope: 1, companyId: 1, createdAt: -1 });
export const WaLog = tm<any>("WaLog", WaLogSchema);

const OtpSchema = new Schema({
  userId: ObjectId,
  purpose: String,
  target: String, // e.g. leadId
  codeHash: String,
  attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, index: { expires: 0 } },
});
export const Otp = tm<any>("Otp", OtpSchema);

/* ───────────────────────── Activity ───────────────────────── */

const ActivityLogSchema = new Schema(
  {
    scope: { type: String, enum: ["super", "company"], index: true },
    companyId: { type: ObjectId, index: true },
    userId: ObjectId,
    userLabel: String,
    impersonatedBy: String,
    action: String, // Create | Read | Update | Delete | Login | Send …
    module: String,
    item: String,
    response: Number, // HTTP status
    error: String,
    payload: Mixed,
    ip: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
ActivityLogSchema.index({ scope: 1, companyId: 1, createdAt: -1 });
ActivityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 365 });
export const ActivityLog = tm<any>("ActivityLog", ActivityLogSchema);

/* ───────────────────────── AI ───────────────────────── */

/** LLM providers — managed by Super Admin straight from the provider dropdown (add / remove). */
const AiProviderSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true },
    apiStyle: { type: String, enum: ["openai", "anthropic", "google"], default: "openai" }, // wire format
    baseUrl: { type: String, required: true },
    modelsUrl: String, // list endpoint (OpenRouter's is public)
    extraHeaders: { type: Mixed, default: {} }, // e.g. OpenRouter HTTP-Referer / X-Title
    active: { type: Boolean, default: true },
  },
  ts
);
export const AiProvider = m<any>("AiProvider", AiProviderSchema);

/** Platform-level model definitions owned by Super Admin. */
const AiAgentSchema = new Schema(
  {
    name: { type: String, required: true },
    llmVersion: { type: String, required: true }, // e.g. claude-sonnet-5-5, gpt-4.1
    provider: { type: String, required: true }, // AiProvider.key
    url: String, // API base URL
    apiKeyEnc: String,
    tokenWeights: { input: { type: Number, default: 1 }, output: { type: Number, default: 3 } },
    actualRate: { type: Number, default: 0 }, // ₹ per 1k weighted tokens (our cost)
    companyRate: { type: Number, default: 0 }, // ₹ per 1k weighted tokens (billed)
    credits: { type: Number, default: 0 }, // default pool given to each allocated company
    active: { type: Boolean, default: true },
  },
  ts
);
export const AiAgent = m<any>("AiAgent", AiAgentSchema);

/** Credit wallet per company per platform agent. */
const AiAllocationSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    agentId: { type: ObjectId, required: true },
    credits: { type: Number, default: 0 },
    used: { type: Number, default: 0 },
    exhaustedNotifiedAt: Date, // WhatsApp alert sent once per exhaustion; cleared when credits are topped up
    // Allocation (Super Admin › AI Agents › Allocation). Only allocated models are visible to the company.
    allocated: { type: Boolean, default: true },
    startDate: Date,
    frequency: { type: String, enum: ["weekly", "monthly", "quarterly", "half_yearly"], default: "monthly" },
    renewalDate: Date, // credits reset to `credits` and `used` → 0 on this date, then it moves one period on
    lastRenewedAt: Date,
    allocatedBy: String,
    dbName: String, // the only database the AI agent may read for this company (always the company's own)
  },
  ts
);
AiAllocationSchema.index({ companyId: 1, agentId: 1 }, { unique: true });
AiAllocationSchema.index({ renewalDate: 1 });
export const AiAllocation = m<any>("AiAllocation", AiAllocationSchema);

/** Company-built agent on top of a platform agent. */
const CompanyAgentSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    agentId: { type: ObjectId, ref: "AiAgent", default: null }, // optional until Super Admin allocates a model
    name: { type: String, required: true },
    purpose: String,
    systemPrompt: String,
    prompts: { type: [{ title: String, text: String }], default: [] },
    knowledge: {
      type: [{ fileName: String, key: String, url: String, size: Number, mime: String, chars: Number, extractedKey: String }],
      default: [],
    },
    isAssistant: { type: Boolean, default: false }, // shown as the floating assistant for the whole company
    // Data tables of THIS company the agent may read (report dataset keys). undefined = legacy agent: every table the user can read.
    dataAccess: { type: [String], default: undefined },
    active: { type: Boolean, default: true },
  },
  ts
);
export const CompanyAgent = tm<any>("CompanyAgent", CompanyAgentSchema);

const AiUsageSchema = new Schema(
  {
    companyId: { type: ObjectId, index: true },
    agentId: ObjectId,
    companyAgentId: ObjectId,
    purpose: String, // chat | assistant | report
    userId: ObjectId,
    inputTokens: Number,
    outputTokens: Number,
    weighted: Number,
    credits: Number,
    cost: Number,
    billed: Number,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
AiUsageSchema.index({ companyId: 1, createdAt: -1 }); // usage history + per-cycle AI billing
AiUsageSchema.index({ companyAgentId: 1, createdAt: -1 });
export const AiUsage = tm<any>("AiUsage", AiUsageSchema);

/* ───────────────────────── Subscriptions (Super Admin › Settings › Subscription Management) ───────────────────────── */

/** Price list entry: a Plan (from the Plan module) sold at an amount per frequency, with reminder rules. */
const SubscriptionPlanSchema = new Schema(
  {
    planName: { type: String, required: true }, // Plan.name
    amount: { type: Number, required: true, min: 0 },
    frequency: { type: String, enum: ["weekly", "monthly", "quarterly", "half_yearly"], required: true },
    reminderDays: { type: [Number], default: [7, 3, 1] }, // days before the due date
    notifyWebApp: { type: Boolean, default: true },
    notifyWhatsApp: { type: Boolean, default: true },
    webhookId: { type: ObjectId, default: null }, // Super Admin WhatsApp webhook used for reminders (falls back to event "subscription_reminder")
    active: { type: Boolean, default: true },
  },
  ts
);
SubscriptionPlanSchema.index({ planName: 1, frequency: 1 });
export const SubscriptionPlan = m<any>("SubscriptionPlan", SubscriptionPlanSchema);

/** A company's subscription (one active per company). */
const SubscriptionSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    subscriptionPlanId: { type: ObjectId, required: true },
    planName: String,
    amount: Number, // per cycle, before discount
    frequency: { type: String, enum: ["weekly", "monthly", "quarterly", "half_yearly"] },
    discountType: { type: String, enum: ["flat", "percent"], default: "flat" },
    discountValue: { type: Number, default: 0, min: 0 },
    startDate: { type: Date, required: true },
    active: { type: Boolean, default: true },
    createdBy: String,
  },
  ts
);
SubscriptionSchema.index({ companyId: 1, active: 1 });
export const Subscription = m<any>("Subscription", SubscriptionSchema);

/** One billing cycle (what the Status tab and the company's History list). Due / expiry date = periodEnd. */
const SubscriptionCycleSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true },
    subscriptionId: { type: ObjectId, required: true },
    subscriptionPlanId: ObjectId,
    planName: String,
    frequency: String,
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    systemAmount: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    aiAmount: { type: Number, default: null }, // snapshot when the cycle closes; live while open
    status: { type: String, enum: ["unpaid", "paid", "overdue", "expired"], default: "unpaid" },
    statusChangedAt: Date,
    statusChangedBy: String,
    paidAt: Date,
    remindersSent: { type: [Number], default: [] },
    overdueNotifiedAt: Date,
    expiredNotifiedAt: Date,
  },
  ts
);
SubscriptionCycleSchema.index({ subscriptionId: 1, periodStart: 1 }, { unique: true }); // idempotent cycle creation
SubscriptionCycleSchema.index({ companyId: 1, periodStart: -1 });
SubscriptionCycleSchema.index({ status: 1, periodEnd: 1 });
export const SubscriptionCycle = m<any>("SubscriptionCycle", SubscriptionCycleSchema);

/* ───────────────────────── Platform registries (main database) ───────────────────────── */

/** Public connector key → company database (intake URLs carry only the key). */
const ConnectorKeySchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    companyId: { type: ObjectId, required: true, index: true },
    db: { type: String, required: true },
    type: String,
    active: { type: Boolean, default: true },
  },
  ts
);
ConnectorKeySchema.index({ type: 1, active: 1 });
export const ConnectorKey = m<any>("ConnectorKey", ConnectorKeySchema);

/** AI endpoint API key (sha256) → company database + endpoint. The plain key is shown once. */
const EndpointKeySchema = new Schema(
  {
    keyHash: { type: String, required: true, unique: true },
    companyId: { type: ObjectId, required: true, index: true },
    db: { type: String, required: true },
    endpointId: { type: ObjectId, required: true, index: true },
  },
  ts
);
export const EndpointKey = m<any>("EndpointKey", EndpointKeySchema);

/* ───────────────────────── AI endpoints (company database) ───────────────────────── */

/** Company Admin › AI Agent › Endpoint: an HTTPS endpoint external systems call with a user question. */
const AiEndpointSchema = new Schema(
  {
    companyId: { type: ObjectId, required: true, index: true },
    name: { type: String, required: true },
    mode: { type: String, enum: ["agent", "model"], default: "agent" }, // reuse an AI Agent, or a model + instructions
    companyAgentId: { type: ObjectId, default: null },
    agentId: { type: ObjectId, default: null }, // platform model (mode = model)
    instructions: String,
    dataAccess: { type: String, enum: ["none", "aggregate", "full"], default: "aggregate" }, // read-only access to the company database
    keyPrefix: String, // first characters of the key, for display
    allowedOrigins: { type: [String], default: [] }, // browser CORS allow-list ([] = server-to-server only)
    rateLimitPerMin: { type: Number, default: 60 },
    active: { type: Boolean, default: true },
    stats: { calls: { type: Number, default: 0 }, credits: { type: Number, default: 0 }, lastAt: Date },
  },
  ts
);
export const AiEndpoint = tm<any>("AiEndpoint", AiEndpointSchema);

/* ───────────────────────── Platform settings (main database) ───────────────────────── */
/** Small key → value documents, e.g. "platform_branding" (Super Admin › Settings › Platform branding). */
const PlatformSettingSchema = new Schema({ _id: String, value: { type: Mixed, default: {} } }, { timestamps: true });
export const PlatformSetting = m<any>("PlatformSetting", PlatformSettingSchema);

/** One sign-in attempt (Connect → platform login → callback). Short-lived; the token waits here until the company picks pages/accounts. */
const OAuthStateSchema = new Schema(
  {
    _id: String, // random state value sent to the platform
    provider: { type: String, required: true },
    type: { type: String, required: true }, // connector type
    companyId: ObjectId,
    db: String, // company database
    userId: ObjectId,
    userName: String,
    connectorId: ObjectId, // reconnecting an existing connector
    consent: Mixed,
    returnOrigin: String,
    status: { type: String, enum: ["pending", "authorized", "failed", "used"], default: "pending" },
    error: String,
    tokenEnc: String,
    refreshEnc: String,
    expiresAt: Date,
    scopes: [String],
    account: Mixed, // { id, name }
    createdAt: { type: Date, default: Date.now, expires: 3600 }, // removed after an hour
  },
  { versionKey: false }
);
export const OAuthState = m<any>("OAuthState", OAuthStateSchema);

/** Platform webhook routing: a Facebook Page / LinkedIn ad account → the company connector that receives its leads. */
const SsoRouteSchema = new Schema(
  {
    provider: { type: String, required: true }, // meta | linkedin
    externalId: { type: String, required: true }, // Page id · urn:li:sponsoredAccount:… · urn:li:organization:…
    companyId: ObjectId,
    db: String,
    connectorKey: String,
    type: String, // connector type (facebook_leads / instagram_leads / linkedin_leads)
  },
  ts
);
SsoRouteSchema.index({ provider: 1, externalId: 1 });
SsoRouteSchema.index({ connectorKey: 1 });
export const SsoRoute = m<any>("SsoRoute", SsoRouteSchema);

/* ───────────── Reliability & performance (main database) ───────────── */

/**
 * Background job queue. Claimed atomically (status + lockedUntil), retried with exponential backoff, dead-lettered after
 * maxAttempts. idemKey makes enqueueing idempotent (the same key never creates a second job).
 */
const JobSchema = new Schema(
  {
    type: { type: String, required: true },
    companyId: ObjectId,
    db: String, // company database the handler runs in (null = main)
    status: { type: String, enum: ["queued", "running", "done", "failed", "dead"], default: "queued" },
    runAt: { type: Date, default: Date.now },
    lockedUntil: Date,
    attempts: { type: Number, default: 0 }, // failed attempts (slices that made progress don't count)
    slices: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 6 },
    idemKey: String,
    payload: Mixed,
    state: Mixed, // resumable cursor between slices
    progress: { done: { type: Number, default: 0 }, total: { type: Number, default: 0 } },
    result: Mixed,
    error: String,
    createdBy: String,
    finishedAt: Date,
  },
  ts
);
JobSchema.index({ status: 1, runAt: 1 });
JobSchema.index({ idemKey: 1 }, { unique: true, partialFilterExpression: { idemKey: { $type: "string" } } });
JobSchema.index({ companyId: 1, createdAt: -1 });
JobSchema.index({ finishedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 14 }); // finished jobs kept 14 days
export const Job = m<any>("Job", JobSchema);

/** Per-route latency histogram, one document per route per hour (p50/p95 are read from the buckets). */
const PerfStatSchema = new Schema({
  route: { type: String, required: true },
  method: { type: String, required: true },
  hour: { type: Date, required: true },
  count: { type: Number, default: 0 },
  errors: { type: Number, default: 0 },
  sum: { type: Number, default: 0 },
  max: { type: Number, default: 0 },
  b: { type: Mixed, default: {} }, // { "<bucket index>": count } (buckets in shared/perf.ts)
});
PerfStatSchema.index({ hour: 1, route: 1, method: 1 }, { unique: true });
PerfStatSchema.index({ hour: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 8 });
export const PerfStat = m<any>("PerfStat", PerfStatSchema);

/** Circuit breaker per external provider host (WhatsApp APIs, AI providers). */
const ProviderStateSchema = new Schema({
  _id: String, // host
  failures: { type: Number, default: 0 }, // consecutive
  openUntil: Date,
  lastError: String,
  lastFailureAt: Date,
  lastSuccessAt: Date,
});
export const ProviderState = m<any>("ProviderState", ProviderStateSchema);
