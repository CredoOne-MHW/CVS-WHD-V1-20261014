"use client";
import { useEffect, useMemo, useState } from "react";
import { Check, Copy, ExternalLink, Info, PlugZap, Search } from "lucide-react";
import { GUIDES, fillGuide } from "@/lib/guides";
import { api } from "@/lib/api";
import { Field, Btn, useToast } from "./ui";
import { splitKeywords } from "../../shared/text";

function CodeBlock({ code }: { code: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="group relative mt-2">
      <pre className="mono overflow-x-auto whitespace-pre rounded-xl bg-[#0f1a0d] p-3 pr-11 text-[12px] leading-relaxed text-[#d7f0cc]">{code}</pre>
      <button
        type="button"
        aria-label="Copy"
        onClick={() => {
          navigator.clipboard.writeText(code);
          setOk(true);
          setTimeout(() => setOk(false), 1200);
        }}
        className="absolute right-2 top-2 rounded-lg bg-white/10 p-1.5 text-white/80 hover:bg-white/20"
      >
        {ok ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

/** Numbered setup steps for a connector type, filled with the live values of `c` when given. */
export function GuideSteps({ type, c, compact }: { type: string; c?: any; compact?: boolean }) {
  const g = GUIDES[type];
  const v = useMemo(() => ({ endpoint: c?.endpoint, pushUrl: c?.pushUrl || c?.pushUrlMasked, secret: c?.secret || c?.secretMasked, verify: c?.verifyToken, form: c?.formUrl }), [c]);
  if (!g) return null;
  return (
    <div className="space-y-4">
      {!compact && <p className="text-sm text-ink-700">{g.summary}</p>}
      {g.note && (
        <div className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{g.note}</p>
        </div>
      )}
      <ol className="relative space-y-4 border-l-2 border-hive-100 pl-6">
        {g.steps.map((s, i) => (
          <li key={i} className="relative">
            <span className="absolute -left-[35px] grid h-7 w-7 place-items-center rounded-full bg-hive-700 text-xs font-bold text-white ring-4 ring-white">{i + 1}</span>
            <p className="font-semibold text-ink-900">{s.title}</p>
            <p className="mt-0.5 text-sm leading-relaxed text-ink-700">{fillGuide(s.body, v as any)}</p>
            {s.code && <CodeBlock code={fillGuide(s.code, v as any)} />}
          </li>
        ))}
      </ol>
      {g.mcp && (
        <div className="flex gap-2.5 rounded-xl border border-hive-200 bg-hive-50/70 p-3 text-[13px] text-hive-900">
          <PlugZap className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            <b>Via MCP:</b> {g.mcp}
          </p>
        </div>
      )}
      {g.links?.length ? (
        <div className="flex flex-wrap gap-2">
          {g.links.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 rounded-lg border border-ink-400/20 px-2.5 py-1.5 text-xs font-semibold text-hive-800 hover:bg-hive-50">
              {l.label} <ExternalLink className="h-3 w-3" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ───────────── settings for pull connectors ───────────── */

export const blankMcp = { serverUrl: "", toolName: "", toolArgs: {} as any, itemsPath: "", defaultSource: "" };
export const blankTradeIndia = { userId: "", profileId: "" };
export const blankGoogleAds = { campaignNames: {} as Record<string, string> };
export const blankProspect = {
  keywords: [] as string[],
  location: "",
  sources: { web: true, feeds: false, bluesky: false },
  searchProvider: "brave",
  freshness: "day",
  feedUrls: [] as string[],
  blueskyHandle: "",
  excludeDomains: [] as string[],
  aiAgentId: "",
  minIntent: "medium",
  maxPerRun: 30,
  requireContact: false,
  retentionDays: 90,
};
export const blankShopify = { events: ["checkouts", "customers", "orders"] as string[], ordersAsConverted: true };
export const blankWoo = { siteUrl: "", consumerKey: "", events: ["customers", "orders"] as string[], ordersAsConverted: true };

const SHOP_EVENTS: Record<string, { label: string; hint: string }> = {
  checkouts: { label: "Abandoned checkouts", hint: "Shopper entered contact details but didn't pay — your warmest leads" },
  customers: { label: "New customers / sign-ups", hint: "Account created or newsletter sign-up" },
  orders: { label: "Orders", hint: "Unpaid / COD-pending orders stay New for follow-up" },
};
function CaptureBoxes({ cfg, set, options }: { cfg: any; set: (v: any) => void; options: string[] }) {
  const on = (k: string) => (cfg.events || options).includes(k);
  const toggle = (k: string) => {
    const cur: string[] = cfg.events || options;
    const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
    set({ ...cfg, events: options.filter((o) => next.includes(o)) });
  };
  return (
    <div className="space-y-2">
      <p className="label">Capture as leads</p>
      {options.map((k) => (
        <label key={k} className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-ink-400/15 px-3 py-2.5 hover:bg-hive-50/50">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-hive-700" checked={on(k)} onChange={() => toggle(k)} />
          <span>
            <span className="text-sm font-semibold text-ink-900">{SHOP_EVENTS[k].label}</span>
            <span className="block text-xs text-ink-500">{SHOP_EVENTS[k].hint}</span>
          </span>
        </label>
      ))}
      <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-sm text-ink-700">
        <input type="checkbox" className="h-4 w-4 accent-hive-700" checked={cfg.ordersAsConverted !== false} onChange={(e) => set({ ...cfg, ordersAsConverted: e.target.checked })} />
        <span>
          New leads from <b>paid</b> orders start as “Converted”
        </span>
      </label>
    </div>
  );
}

/** Shopify: what to capture + the store's webhook signing key (optional, recommended). */
export function ShopifyForm({ cfg, set, platformKey, setPlatformKey, editing, masked }: { cfg: any; set: (v: any) => void; platformKey: string; setPlatformKey: (v: string) => void; editing?: boolean; masked?: string }) {
  return (
    <div className="space-y-4">
      <CaptureBoxes cfg={cfg} set={set} options={["checkouts", "customers", "orders"]} />
      <Field label="Webhook signing key (recommended)" hint={editing && masked ? `Saved: ${masked} — every delivery's signature is checked. Paste a new key to replace it.` : "Shopify admin → Settings → Notifications → Webhooks: the key under “Your webhooks will be signed with…”. Once saved, unsigned deliveries are refused."}>
        <input className="input mono" type="password" autoComplete="off" value={platformKey} onChange={(e) => setPlatformKey(e.target.value)} placeholder="e.g. 3f9a…" />
      </Field>
    </div>
  );
}

/** WooCommerce: what to capture + optional REST API keys for the 15-minute safety-net fetch. */
export function WooForm({ cfg, set, platformKey, setPlatformKey, editing, masked }: { cfg: any; set: (v: any) => void; platformKey: string; setPlatformKey: (v: string) => void; editing?: boolean; masked?: string }) {
  return (
    <div className="space-y-4">
      <CaptureBoxes cfg={cfg} set={set} options={["customers", "orders"]} />
      <div className="rounded-xl border border-ink-400/15 p-3">
        <p className="text-sm font-semibold text-ink-900">REST API keys (optional)</p>
        <p className="mb-3 text-xs text-ink-500">Fetches recent orders every 15 minutes in case a webhook was missed. WooCommerce → Settings → Advanced → REST API → Add key → Permissions: Read.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Store URL" className="sm:col-span-2">
            <input className="input mono" value={cfg.siteUrl || ""} onChange={(e) => set({ ...cfg, siteUrl: e.target.value })} placeholder="https://shop.example.com" />
          </Field>
          <Field label="Consumer key">
            <input className="input mono" autoComplete="off" value={cfg.consumerKey || ""} onChange={(e) => set({ ...cfg, consumerKey: e.target.value.trim() })} placeholder="ck_…" />
          </Field>
          <Field label="Consumer secret" hint={editing && masked ? `Saved: ${masked}` : "Stored encrypted"}>
            <input className="input mono" type="password" autoComplete="off" value={platformKey} onChange={(e) => setPlatformKey(e.target.value.trim())} placeholder="cs_…" />
          </Field>
        </div>
      </div>
    </div>
  );
}

/** IndiaMART: Pull API key (optional — Push works without it). */
export function IndiaMartForm({ platformKey, setPlatformKey, editing, masked }: { platformKey: string; setPlatformKey: (v: string) => void; editing?: boolean; masked?: string }) {
  return (
    <Field label="IndiaMART Pull API key (optional)" hint={editing && masked ? `Saved: ${masked} — paste a new key to replace it` : "Lead Manager → ⋮ → Import/Export Leads → Pull API → Generate Key. Enables the 15-minute safety-net fetch."}>
      <input className="input mono" type="password" autoComplete="off" value={platformKey} onChange={(e) => setPlatformKey(e.target.value)} placeholder="mRyx…" />
    </Field>
  );
}

/** TradeIndia: paste the API link (fills all three) or type User ID / Profile ID / Key. */
export function TradeIndiaForm({ cfg, set, platformKey, setPlatformKey, editing, masked }: { cfg: any; set: (v: any) => void; platformKey: string; setPlatformKey: (v: string) => void; editing?: boolean; masked?: string }) {
  const [link, setLink] = useState("");
  function fromLink(v: string) {
    setLink(v);
    try {
      const u = new URL(v.trim());
      const q = u.searchParams;
      const userId = q.get("userid") || q.get("user_id");
      const profileId = q.get("profile_id") || q.get("profileid");
      const key = q.get("key");
      if (userId || profileId) set({ ...cfg, userId: userId || cfg.userId, profileId: profileId || cfg.profileId });
      if (key) setPlatformKey(key);
    } catch {}
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Paste your TradeIndia API link" className="sm:col-span-2" hint="TradeIndia → your name → Inquiries & Contacts → My Inquiry API. Pasting fills the fields below.">
        <input className="input mono text-xs" value={link} onChange={(e) => fromLink(e.target.value)} placeholder="https://www.tradeindia.com/utils/my_inquiry.html?userid=…&profile_id=…&key=…" />
      </Field>
      <Field label="User ID" required>
        <input className="input mono" value={cfg.userId} onChange={(e) => set({ ...cfg, userId: e.target.value })} />
      </Field>
      <Field label="Profile ID" required>
        <input className="input mono" value={cfg.profileId} onChange={(e) => set({ ...cfg, profileId: e.target.value })} />
      </Field>
      <Field label="Key" required={!editing} className="sm:col-span-2" hint={editing && masked ? `Saved: ${masked} — paste a new key to replace it` : "Stored encrypted"}>
        <input className="input mono" type="password" autoComplete="off" value={platformKey} onChange={(e) => setPlatformKey(e.target.value)} />
      </Field>
    </div>
  );
}

/** Google Ads: optional campaign ID → name so leads show readable campaigns. */
export function GoogleAdsForm({ cfg, set }: { cfg: any; set: (v: any) => void }) {
  const [rows, setRows] = useState<{ id: string; name: string }[]>(() => [...Object.entries(cfg.campaignNames || {}).map(([id, name]) => ({ id, name: String(name) })), { id: "", name: "" }]);
  const commit = (next: { id: string; name: string }[]) => {
    const clean = next.filter((r) => r.id || r.name);
    setRows([...clean, { id: "", name: "" }]);
    set({ ...cfg, campaignNames: Object.fromEntries(clean.filter((r) => r.id && r.name).map((r) => [r.id, r.name])) });
  };
  return (
    <div className="space-y-2">
      <p className="label">Campaign names (optional)</p>
      <p className="text-xs text-ink-500">Google sends the campaign ID only. Map IDs to names (Google Ads → Campaigns → add the “Campaign ID” column).</p>
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_1.4fr_auto] gap-2">
          <input className="input mono" placeholder="Campaign ID e.g. 21456789012" value={r.id} onChange={(e) => commit(rows.map((x, j) => (j === i ? { ...x, id: e.target.value.replace(/\D/g, "") } : x)))} />
          <input className="input" placeholder="Name e.g. Home collection – Kolkata" value={r.name} onChange={(e) => commit(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          {r.id || r.name ? (
            <button type="button" className="btn-ghost text-red-600" aria-label="Remove" onClick={() => commit(rows.filter((_, j) => j !== i))}>
              ×
            </button>
          ) : (
            <span className="w-9" />
          )}
        </div>
      ))}
    </div>
  );
}

/* ───────────── Public Web Prospecting ───────────── */
const lines = (a: string[] | undefined) => (a || []).join("\n");
const urlsOf = (t: string) => [...new Set(t.split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^https?:\/\//i.test(x)))].slice(0, 30);
const domainsOf = (t: string) => [...new Set(t.split(/[\s,]+/).map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))].slice(0, 50);

function Toggle({ on, set, title, hint, children }: { on: boolean; set: (v: boolean) => void; title: string; hint: string; children?: React.ReactNode }) {
  return (
    <div className={`rounded-xl border p-3 transition-colors ${on ? "border-hive-300 bg-hive-50/50" : "border-ink-400/15"}`}>
      <label className="flex cursor-pointer items-start gap-2.5">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-hive-700" checked={on} onChange={(e) => set(e.target.checked)} />
        <span>
          <span className="text-sm font-semibold text-ink-900">{title}</span>
          <span className="block text-xs text-ink-500">{hint}</span>
        </span>
      </label>
      {on && children && <div className="mt-3 grid gap-3 sm:grid-cols-2">{children}</div>}
    </div>
  );
}

/** Keywords, sources (with their own credentials), AI model and limits. Secrets: search API key → platformKey, Bluesky App Password → secret. */
export function ProspectForm(p: {
  cfg: any;
  set: (v: any) => void;
  searchKey: string;
  setSearchKey: (v: string) => void;
  bskyPass: string;
  setBskyPass: (v: string) => void;
  editing?: boolean;
  searchKeyMasked?: string;
  bskyPassSaved?: boolean;
}) {
  const { cfg, set } = p;
  const [kw, setKw] = useState(lines(cfg.keywords));
  const [feeds, setFeeds] = useState(lines(cfg.feedUrls));
  const [excl, setExcl] = useState(lines(cfg.excludeDomains));
  const [models, setModels] = useState<any[] | null>(null);
  useEffect(() => {
    api("/co/ai-agents/models")
      .then((m: any[]) => setModels(m))
      .catch(() => setModels([]));
  }, []);
  const src = cfg.sources || {};
  const setSrc = (k: string, v: boolean) => set({ ...cfg, sources: { ...src, [k]: v } });
  return (
    <div className="space-y-4">
      <Field label="Keywords" required hint="One per line — what people would write when they need you, e.g. “home blood test”, “need a pathology lab”">
        <textarea
          rows={3}
          className="input"
          value={kw}
          onChange={(e) => {
            setKw(e.target.value);
            set({ ...cfg, keywords: splitKeywords(e.target.value) });
          }}
          placeholder={"home blood test\nfull body checkup at home"}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Location (optional)" hint="Added to searches">
          <input className="input" value={cfg.location || ""} onChange={(e) => set({ ...cfg, location: e.target.value })} placeholder="Kolkata" />
        </Field>
        <Field label="Look back">
          <select className="input" value={cfg.freshness} onChange={(e) => set({ ...cfg, freshness: e.target.value })}>
            <option value="day">Last 24 hours</option>
            <option value="week">Last 7 days</option>
          </select>
        </Field>
        <Field label="Minimum intent">
          <select className="input" value={cfg.minIntent} onChange={(e) => set({ ...cfg, minIntent: e.target.value })}>
            <option value="high">High — asking to buy now</option>
            <option value="medium">Medium — asking for options/prices</option>
            <option value="low">Low — any interest</option>
          </select>
        </Field>
      </div>

      <div className="space-y-2">
        <p className="label">Sources</p>
        <Toggle on={!!src.web} set={(v) => setSrc("web", v)} title="Web pages & blogs" hint="Found through your own search API key. Pages that block crawlers in robots.txt are skipped.">
          <Field label="Search provider">
            <select className="input" value={cfg.searchProvider} onChange={(e) => set({ ...cfg, searchProvider: e.target.value })}>
              <option value="brave">Brave Search API</option>
              <option value="serpapi">SerpAPI (Google results)</option>
            </select>
          </Field>
          <Field label="Search API key" hint={p.editing && p.searchKeyMasked ? `Saved: ${p.searchKeyMasked} — paste to replace` : "Stored encrypted"}>
            <input className="input mono" type="password" autoComplete="off" value={p.searchKey} onChange={(e) => p.setSearchKey(e.target.value.trim())} />
          </Field>
        </Toggle>
        <Toggle on={!!src.feeds} set={(v) => setSrc("feeds", v)} title="Feeds & pages you choose" hint="RSS/Atom feeds of blogs and forums, or public pages such as a community board — read every day.">
          <Field label="Feed or page URLs (one per line)" className="sm:col-span-2">
            <textarea
              rows={3}
              className="input mono text-xs"
              value={feeds}
              onChange={(e) => {
                setFeeds(e.target.value);
                set({ ...cfg, feedUrls: urlsOf(e.target.value) });
              }}
              placeholder={"https://example-forum.in/feed/\nhttps://blog.example.com/rss"}
            />
          </Field>
        </Toggle>
        <Toggle on={!!src.bluesky} set={(v) => setSrc("bluesky", v)} title="Bluesky" hint="Public posts through Bluesky’s official API — sign in with an App Password (not your main password).">
          <Field label="Bluesky handle">
            <input className="input" value={cfg.blueskyHandle || ""} onChange={(e) => set({ ...cfg, blueskyHandle: e.target.value.trim() })} placeholder="yourbrand.bsky.social" />
          </Field>
          <Field label="App Password" hint={p.editing && p.bskyPassSaved ? "Saved — paste to replace" : "Bluesky › Settings › Privacy and security › App passwords"}>
            <input className="input mono" type="password" autoComplete="off" value={p.bskyPass} onChange={(e) => p.setBskyPass(e.target.value.trim())} placeholder="xxxx-xxxx-xxxx-xxxx" />
          </Field>
        </Toggle>
        <p className="text-xs text-ink-500">Not available by design: LinkedIn, Facebook, Instagram, X, Quora, Reddit and WhatsApp/Telegram groups. Their terms prohibit automated collection or identifying users, or they need a login.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="AI model" required hint="Structures what it reads into lead fields — uses this model’s credits">
          <select className="input" value={cfg.aiAgentId} onChange={(e) => set({ ...cfg, aiAgentId: e.target.value })}>
            <option value="">{models === null ? "Loading…" : models.length ? "Choose a model…" : "No AI model allocated yet"}</option>
            {(models || []).map((m) => (
              <option key={m._id} value={m._id}>
                {m.name} · {Number(m.remaining).toLocaleString("en-IN")} credits left
              </option>
            ))}
          </select>
        </Field>
        <Field label="Pages / posts per day" hint="5–100 · each one read costs a little AI credit">
          <input type="number" min={5} max={100} className="input" value={cfg.maxPerRun} onChange={(e) => set({ ...cfg, maxPerRun: Math.max(5, Math.min(100, Number(e.target.value) || 30)) })} />
        </Field>
        <Field label="Skip these sites (optional)" hint="One domain per line, e.g. competitor.com">
          <textarea
            rows={2}
            className="input mono text-xs"
            value={excl}
            onChange={(e) => {
              setExcl(e.target.value);
              set({ ...cfg, excludeDomains: domainsOf(e.target.value) });
            }}
          />
        </Field>
        <Field label="Delete untouched leads after" hint="Leads still “New” with no remarks are removed — data you don’t use, you don’t keep">
          <select className="input" value={cfg.retentionDays} onChange={(e) => set({ ...cfg, retentionDays: Number(e.target.value) })}>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
            <option value={180}>180 days</option>
            <option value={0}>Keep</option>
          </select>
        </Field>
      </div>
      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-ink-700">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-hive-700" checked={!!cfg.requireContact} onChange={(e) => set({ ...cfg, requireContact: e.target.checked })} />
        <span>Only save people who published a phone number or email (otherwise a public profile or post link is enough; other missing details show as NA)</span>
      </label>
    </div>
  );
}

export function McpForm({ cfg, set, secret, setSecret, connectorId, editing }: { cfg: any; set: (v: any) => void; secret: string; setSecret: (v: string) => void; connectorId?: string; editing?: boolean }) {
  const [tools, setTools] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [args, setArgs] = useState(JSON.stringify(cfg.toolArgs || {}, null, 2));
  const toast = useToast();
  const tool = tools?.find((t) => t.name === cfg.toolName);
  async function list() {
    setBusy(true);
    try {
      const r = await api("/co/integrations/mcp/tools", { body: { serverUrl: cfg.serverUrl, token: secret || undefined, connectorId } });
      setTools(r.tools);
      toast("ok", `${r.server?.name || "Server"}: ${r.tools.length} tool(s)`);
    } catch (e: any) {
      toast("err", e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="MCP server URL" required className="sm:col-span-2">
        <input className="input mono" placeholder="https://mcp.zapier.com/api/mcp/s/…/mcp" value={cfg.serverUrl} onChange={(e) => set({ ...cfg, serverUrl: e.target.value })} />
      </Field>
      <Field label="Access token (if required)" hint={editing ? "Leave blank to keep the saved token" : "Stored encrypted"}>
        <input className="input mono" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </Field>
      <div className="flex items-end">
        <Btn type="button" variant="secondary" loading={busy} disabled={!cfg.serverUrl} onClick={list} className="w-full">
          <Search className="h-4 w-4" /> List tools
        </Btn>
      </div>
      <Field label="Tool" required className="sm:col-span-2">
        {tools ? (
          <select className="input" value={cfg.toolName} onChange={(e) => set({ ...cfg, toolName: e.target.value })}>
            <option value="">Select a tool…</option>
            {tools.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
                {t.description ? ` — ${String(t.description).slice(0, 70)}` : ""}
              </option>
            ))}
          </select>
        ) : (
          <input className="input mono" placeholder="List tools, or type the tool name" value={cfg.toolName} onChange={(e) => set({ ...cfg, toolName: e.target.value })} />
        )}
      </Field>
      {tool?.inputSchema?.properties && (
        <p className="rounded-xl bg-[#f7f8f6] px-3 py-2 text-xs text-ink-500 sm:col-span-2">
          Arguments: {Object.entries(tool.inputSchema.properties).map(([k, v]: any) => `${k}${(tool.inputSchema.required || []).includes(k) ? "*" : ""} (${v.type || "any"})`).join(", ")}
        </p>
      )}
      <Field label="Tool arguments (JSON)" className="sm:col-span-2">
        <textarea
          rows={4}
          className="input mono text-xs"
          value={args}
          onChange={(e) => {
            setArgs(e.target.value);
            try {
              set({ ...cfg, toolArgs: JSON.parse(e.target.value || "{}") });
            } catch {}
          }}
        />
      </Field>
      <Field label="Items path (optional)" hint="Where the records are in the result, e.g. results or data.items">
        <input className="input mono" value={cfg.itemsPath} onChange={(e) => set({ ...cfg, itemsPath: e.target.value })} />
      </Field>
      <Field label="Source label">
        <input className="input" placeholder="mcp" value={cfg.defaultSource} onChange={(e) => set({ ...cfg, defaultSource: e.target.value })} />
      </Field>
    </div>
  );
}

export const blankApollo = {
  criteria: { titles: [] as string[], seniorities: [] as string[], personLocations: [] as string[], industries: [] as string[], employeeRanges: [] as string[], keywords: "" },
  dailyCap: 50,
  revealPersonalEmails: false,
  defaultSource: "apollo",
};

const APOLLO_SENIORITY = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "entry", "intern"];
const APOLLO_SIZES = ["1,10", "11,20", "21,50", "51,100", "101,200", "201,500", "501,1000", "1001,2000", "2001,5000", "5001,10000", "10001"];
const sizeLabel = (r: string) => (r.endsWith("1") && !r.includes(",") ? "10,001+" : r.split(",").join("–"));

/** A comma- or newline-separated list, kept as an array. Apollo matches these literally. */
function ListField({ label, hint, value, onChange, placeholder }: { label: string; hint?: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  return (
    <Field label={label} hint={hint}>
      <input
        className="input"
        value={(value || []).join(", ")}
        placeholder={placeholder}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          )
        }
      />
    </Field>
  );
}

/**
 * Apollo.io — the search that becomes leads, and the ceiling on what it may spend.
 *
 * **The cap is the most important control on this form, so it is not hidden in an "advanced" section.**
 * Apollo's search costs nothing and returns no email; the enrichment that gets the email costs a credit
 * a person. Without a ceiling, one broad search is a four-figure bill, so the connector will not run
 * without one and the form says what the number means in the company's own terms.
 */
export function ApolloForm({ cfg, set, secret, setSecret, editing, masked }: { cfg: any; set: (v: any) => void; secret: string; setSecret: (v: string) => void; editing?: boolean; masked?: string }) {
  const c = cfg.criteria || {};
  const setC = (v: any) => set({ ...cfg, criteria: { ...c, ...v } });
  const toggleIn = (list: string[], v: string) => (list || []).includes(v) ? (list || []).filter((x) => x !== v) : [...(list || []), v];

  return (
    <div className="space-y-4">
      <Field
        label="Apollo API key"
        required={!editing}
        hint={editing && masked ? `Saved: ${masked} — paste a new key to replace it` : "Apollo → Settings → Integrations → API. Stored encrypted; it is never shown again."}
      >
        <input className="input mono" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </Field>

      <div className="rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-xs leading-snug text-amber-900">
        <b>Apollo charges your account, not ours.</b> Searching is free and returns no email address. Getting the email is a separate
        request that costs roughly one Apollo credit a person — so the daily limit below is what stands between a broad search and a
        large bill. Mobile numbers are not fetched: Apollo charges about eight further credits each and returns them separately.
      </div>

      <p className="label">Who to look for</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <ListField label="Job titles" value={c.titles} onChange={(v) => setC({ titles: v })} placeholder="founder, operations head, facility manager" hint="Comma separated. Apollo also matches close variants." />
        <ListField label="Where they are" value={c.personLocations} onChange={(v) => setC({ personLocations: v })} placeholder="Kolkata, West Bengal, India" />
        <ListField label="Industries" value={c.industries} onChange={(v) => setC({ industries: v })} placeholder="information technology, hospital & health care" />
        <Field label="Keywords" hint="Free text matched across the person and their company">
          <input className="input" value={c.keywords || ""} onChange={(e) => setC({ keywords: e.target.value })} placeholder="co-working, managed office" />
        </Field>
      </div>

      <Field label="Seniority">
        <div className="flex flex-wrap gap-1.5">
          {APOLLO_SENIORITY.map((s) => (
            <button key={s} type="button" onClick={() => setC({ seniorities: toggleIn(c.seniorities, s) })}
              className={`rounded-full border px-3 py-1 text-xs font-bold capitalize ${(c.seniorities || []).includes(s) ? "border-hive-600 bg-hive-600 text-white" : "border-ink-400/30 bg-white text-ink-700"}`}>
              {s.replace("_", " ")}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Company size">
        <div className="flex flex-wrap gap-1.5">
          {APOLLO_SIZES.map((s) => (
            <button key={s} type="button" onClick={() => setC({ employeeRanges: toggleIn(c.employeeRanges, s) })}
              className={`rounded-full border px-3 py-1 text-xs font-bold ${(c.employeeRanges || []).includes(s) ? "border-hive-600 bg-hive-600 text-white" : "border-ink-400/30 bg-white text-ink-700"}`}>
              {sizeLabel(s)}
            </button>
          ))}
        </div>
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Most people a day" required hint="Counts every Apollo lookup, scheduled or by hand. Reached, it waits for tomorrow.">
          <input className="input mono w-32" type="number" min={1} max={2000} value={cfg.dailyCap ?? 50}
            onChange={(e) => set({ ...cfg, dailyCap: Math.max(1, Math.min(2000, Number(e.target.value) || 1)) })} />
        </Field>
        <Field label="Personal email addresses" hint="Costs extra, and Apollo will not return them for people in the EU/UK whatever this says.">
          <label className="flex items-center gap-2 text-sm font-semibold text-ink-700">
            <input type="checkbox" checked={!!cfg.revealPersonalEmails} onChange={(e) => set({ ...cfg, revealPersonalEmails: e.target.checked })} />
            Also ask for personal addresses
          </label>
        </Field>
      </div>
    </div>
  );
}
