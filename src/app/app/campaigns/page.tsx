"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Megaphone, Phone, Plus, Trash2, Upload, Paperclip, Send, CalendarClock, Pause, Play, FlaskConical, X } from "lucide-react";
import { api, fmtDate } from "@/lib/api";
import { PageHeader, Btn, Field, Badge, Spinner, Empty, Modal, Confirm, useToast } from "@/components/ui";
import { SARVAM_LANGUAGES } from "@shared/sarvam";
import { usePerm } from "@/components/Shell";
import { Tabs } from "@/components/Logs";

type Kind = "whatsapp" | "phone";

const STATUS: Record<string, "gray" | "blue" | "green" | "red" | "honey"> = {
  draft: "gray",
  scheduled: "honey",
  sending: "blue",
  paused: "honey",
  done: "green",
  cancelled: "red",
};

/**
 * Campaign — one message, many people.
 *
 * The two tabs differ only in how a message leaves: WhatsApp goes through a webhook this company already
 * has, a phone campaign posts to an API that places the calls. Everything else — who it goes to, when it
 * goes, what happened to each person — is the same, so it is written once and shared.
 */
export default function CampaignsPage() {
  const [kind, setKind] = useState<Kind>("whatsapp");
  const [items, setItems] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const perm = usePerm("campaigns");
  const toast = useToast();

  const load = useCallback(async () => {
    setItems(null);
    try {
      const r = await api(`/co/campaigns?kind=${kind}`);
      setItems(r.items);
    } catch {
      setItems([]);
    }
  }, [kind]);
  useEffect(() => {
    load();
  }, [load]);

  const create = async () => {
    try {
      const c = await api("/co/campaigns", { method: "POST", body: { kind, name: kind === "whatsapp" ? "New WhatsApp campaign" : "New phone campaign" } });
      await load();
      setOpen(c);
    } catch (e: any) {
      toast("err", e.message);
    }
  };

  return (
    <>
      <PageHeader
        title="Campaign"
        subtitle="One message to many people — on WhatsApp, or as a phone call"
        actions={
          perm.create ? (
            <Btn onClick={create}>
              <Plus className="h-4 w-4" /> New campaign
            </Btn>
          ) : undefined
        }
      />

      <Tabs
        tabs={[
          { key: "whatsapp", label: "WhatsApp" },
          { key: "phone", label: "Phone" },
        ]}
        value={kind}
        onChange={(k: string) => setKind(k as Kind)}
      />

      <div className="mt-4">
        {!items ? (
          <div className="flex justify-center py-12 text-hive-700">
            <Spinner />
          </div>
        ) : !items.length ? (
          <Empty
            title={kind === "whatsapp" ? "No WhatsApp campaigns yet" : "No phone campaigns yet"}
            hint={
              kind === "whatsapp"
                ? "A campaign sends your message through one of this company's WhatsApp webhooks, to a list you paste in or upload."
                : "A phone campaign hands each number to the API that places the calls, with the context and language you set."
            }
            action={perm.create ? <Btn onClick={create}>New campaign</Btn> : undefined}
          />
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {items.map((c) => (
              <button key={c._id} onClick={() => setOpen(c)} className="card p-4 text-left transition hover:border-hive-400">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 rounded-xl bg-hive-50 p-2 text-hive-700">{kind === "whatsapp" ? <Megaphone className="h-4 w-4" /> : <Phone className="h-4 w-4" />}</div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold">{c.name}</p>
                    <p className="mt-0.5 text-xs text-ink-500">
                      {c.counts?.total || 0} recipient{(c.counts?.total || 0) === 1 ? "" : "s"}
                      {c.counts?.sent ? ` · ${c.counts.sent} sent` : ""}
                      {c.counts?.failed ? ` · ${c.counts.failed} failed` : ""}
                      {c.scheduledAt && c.status === "scheduled" ? ` · for ${fmtDate(c.scheduledAt)}` : ""}
                    </p>
                  </div>
                  <Badge color={STATUS[c.status] || "gray"}>{c.status}</Badge>
                </div>
                {c.lastError && <p className="mt-2 truncate text-xs text-red-700">{c.lastError}</p>}
              </button>
            ))}
          </div>
        )}
      </div>

      {open && <Editor c={open} kind={kind} perm={perm} onClose={() => setOpen(null)} onChanged={load} />}
    </>
  );
}

/* ─────────────────────────────── the editor ─────────────────────────────── */

function Editor({ c: initial, kind, perm, onClose, onChanged }: { c: any; kind: Kind; perm: any; onClose: () => void; onChanged: () => void }) {
  const [c, setC] = useState<any>(initial);
  const [tab, setTab] = useState<"message" | "people">("message");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const toast = useToast();
  const live = ["sending", "done"].includes(c.status);

  const save = async (patch: any = {}) => {
    setBusy(true);
    try {
      const next = await api(`/co/campaigns/${c._id}`, { method: "PUT", body: { ...body(c), ...patch } });
      setC(next);
      onChanged();
      toast("ok", "Saved");
      return next;
    } catch (e: any) {
      toast("err", e.message);
    } finally {
      setBusy(false);
    }
  };

  const act = async (path: string, body?: any, okText?: string) => {
    setBusy(true);
    try {
      const r = await api(`/co/campaigns/${c._id}/${path}`, { method: "POST", body });
      const fresh = await api(`/co/campaigns?kind=${kind}`);
      setC(fresh.items.find((x: any) => x._id === c._id) || c);
      onChanged();
      toast("ok", okText || "Done");
      return r;
    } catch (e: any) {
      toast("err", e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={
        <span className="flex items-center gap-2">
          {kind === "whatsapp" ? <Megaphone className="h-4 w-4 text-hive-700" /> : <Phone className="h-4 w-4 text-hive-700" />}
          <input
            className="input max-w-xs py-1 text-base font-extrabold"
            value={c.name}
            disabled={live || !perm.update}
            onChange={(e) => setC({ ...c, name: e.target.value })}
            onBlur={() => !live && perm.update && save()}
          />
          <Badge color={STATUS[c.status] || "gray"}>{c.status}</Badge>
        </span>
      }
      footer={<Actions c={c} perm={perm} busy={busy} act={act} save={save} onDelete={() => setConfirmDel(true)} />}
    >
      <Tabs
        tabs={[
          { key: "message", label: kind === "whatsapp" ? "Message" : "Call" },
          { key: "people", label: `Recipients${c.counts?.total ? ` (${c.counts.total})` : ""}` },
        ]}
        value={tab}
        onChange={(k: string) => setTab(k as any)}
      />

      <div className="mt-4">
        {live && (
          <p className="mb-3 rounded-xl bg-hive-50 px-3 py-2 text-sm text-hive-800">
            {c.status === "done" ? "This campaign has finished, so it can no longer be changed." : "This campaign is sending. Pause it if you need to change anything."}
          </p>
        )}
        {tab === "message" ? kind === "whatsapp" ? <WhatsAppFields c={c} setC={setC} save={save} live={live} perm={perm} /> : <PhoneFields c={c} setC={setC} live={live} perm={perm} /> : <People c={c} setC={setC} live={live} perm={perm} />}
      </div>

      <Confirm
        open={confirmDel}
        title="Delete this campaign?"
        body="The campaign and its recipient list go. Messages already sent are not recalled, and they stay in the WhatsApp log."
        confirmLabel="Delete"
        danger
        onClose={() => setConfirmDel(false)}
        onConfirm={async () => {
          await api(`/co/campaigns/${c._id}`, { method: "DELETE" });
          onChanged();
          onClose();
        }}
      />
    </Modal>
  );
}

const body = (c: any) => ({
  name: c.name,
  text: c.text,
  webhookId: c.webhookId || "",
  carouselTemplate: c.carouselTemplate,
  api: c.api ? { ...c.api, hasKey: undefined, keyMasked: undefined } : undefined,
});

/* ─────────────────────────────── WhatsApp ─────────────────────────────── */

function WhatsAppFields({ c, setC, save, live, perm }: any) {
  const [hooks, setHooks] = useState<any[]>([]);
  const [adding, setAdding] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const loadHooks = () => api("/co/campaigns/webhooks").then((r) => setHooks(r.items)).catch(() => setHooks([]));
  useEffect(() => {
    loadHooks();
  }, []);

  const attach = async (f?: File | null) => {
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    try {
      const next = await api(`/co/campaigns/${c._id}/attachments`, { method: "POST", body: fd });
      setC(next);
      toast("ok", `${f.name} attached`);
    } catch (e: any) {
      toast("err", e.message);
    }
  };

  return (
    <div className="space-y-4">
      <Field label="Send through" hint="One of this company's WhatsApp webhooks — its address, headers and template are used exactly as they are">
        <div className="flex flex-wrap gap-2">
          <select className="input flex-1" value={c.webhookId || ""} disabled={live || !perm.update} onChange={(e) => setC({ ...c, webhookId: e.target.value })} onBlur={() => !live && save()}>
            <option value="">Choose a webhook…</option>
            {hooks.map((w) => (
              <option key={w._id} value={w._id}>
                {w.name} {w.host ? `· ${w.host}` : ""}
              </option>
            ))}
          </select>
          {perm.create && !live && (
            <Btn variant="secondary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add webhook
            </Btn>
          )}
        </div>
      </Field>

      <Field label="Message">
        <textarea className="input min-h-[120px]" value={c.text || ""} disabled={live || !perm.update} placeholder="Hello {{name}}, …" onChange={(e) => setC({ ...c, text: e.target.value })} onBlur={() => !live && perm.update && save()} />
      </Field>

      <div>
        <p className="label">Attachments</p>
        <div className="space-y-2">
          {(c.attachments || []).map((a: any, i: number) => (
            <div key={i} className="flex items-center gap-2 rounded-xl border border-ink-400/15 bg-white px-3 py-2 text-sm">
              <Paperclip className="h-4 w-4 shrink-0 text-ink-400" />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <span className="text-xs text-ink-400">{a.kind}</span>
              {!live && perm.update && (
                <button
                  type="button"
                  aria-label="Remove"
                  className="text-ink-500 hover:text-red-600"
                  onClick={async () => setC(await api(`/co/campaigns/${c._id}/attachments/${i}`, { method: "DELETE" }))}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
        {!live && perm.update && (
          <>
            <input ref={file} type="file" className="sr-only" accept="image/*,video/mp4,application/pdf,.docx,.xlsx" onChange={(e) => attach(e.target.files?.[0])} />
            <button type="button" onClick={() => file.current?.click()} className="mt-2 flex items-center gap-1.5 rounded-xl border border-dashed border-ink-400/35 px-3 py-2 text-sm font-semibold text-ink-600 hover:border-hive-400 hover:text-hive-700">
              <Upload className="h-4 w-4" /> Add a photo, video or document
            </button>
          </>
        )}
        <p className="mt-2 text-xs text-ink-500">
          The file is stored here and its address is handed to the webhook as <code className="mono">media_url</code>.
          <b> Whether it arrives as a picture depends on that webhook&rsquo;s own template and on your provider</b> — nothing here can make a provider send something it was not asked to.
        </p>
      </div>

      <Field label="Carousel / catalogue" hint="WhatsApp only delivers these through a template Meta has approved in advance">
        <input className="input mono" placeholder="No approved carousel template yet" value={c.carouselTemplate || ""} disabled={live || !perm.update} onChange={(e) => setC({ ...c, carouselTemplate: e.target.value })} onBlur={() => !live && perm.update && save()} />
      </Field>

      {adding && <AddWebhook onClose={() => setAdding(false)} onAdded={async (id: string) => { await loadHooks(); setC({ ...c, webhookId: id }); setAdding(false); await save({ webhookId: id }); }} />}
    </div>
  );
}

function AddWebhook({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const [f, setF] = useState<any>({ name: "", url: "", method: "POST", templateName: "", headers: "" });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title="Add a WhatsApp webhook"
      footer={
        <Btn
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const w = await api("/co/campaigns/webhooks", { method: "POST", body: f });
              toast("ok", "Webhook added — it is in WhatsApp settings too");
              onAdded(w._id);
            } catch (e: any) {
              toast("err", e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Add webhook
        </Btn>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-500">This creates an ordinary company webhook, so it appears in WhatsApp settings as well — not a second private list.</p>
        <Field label="Name" required>
          <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Campaign sender" />
        </Field>
        <Field label="Address" required hint="Your BSP's send endpoint. Must be https.">
          <input className="input mono" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://api.provider.com/v1/messages" />
        </Field>
        <Field label="Template name" hint="If your provider sends by template name">
          <input className="input mono" value={f.templateName} onChange={(e) => setF({ ...f, templateName: e.target.value })} />
        </Field>
        <Field label="Headers" hint='JSON, kept encrypted. For example {"Authorization":"Bearer …"}'>
          <textarea className="input mono min-h-[70px]" value={f.headers} onChange={(e) => setF({ ...f, headers: e.target.value })} placeholder="{}" />
        </Field>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────── Phone ─────────────────────────────── */

/** What Sarvam's example request lists — offered as a starting point, never sent on its own. */
const EXAMPLE_VARIABLES = [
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

/**
 * Choose the voice agent by name and version, the way Sarvam's own console does.
 *
 * The call needs `app_id` and `app_version`. Those are what a machine uses; in Sarvam you pick "Visakha"
 * and "v10". Asking somebody to transcribe `Conversatio-000a81e0-f073` into a text box is asking for a
 * wrong character that shows up later as an HTTP 422 on a different screen.
 *
 * **The two text fields stay.** The list needs the organisation, workspace and key saved first and a
 * reachable network; when either is missing, typing the ids is the way through, and removing that would
 * trade one dead end for another. Picking from the list fills exactly those two fields, so there is one
 * source of truth and no hidden state.
 */
function AgentPicker({ c, a, off, set }: any) {
  const [items, setItems] = useState<any[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api(`/co/campaigns/${c._id}/sarvam/agents`);
      setItems(r.items || []);
      if (!r.items?.length) setErr("This workspace has no deployed agents.");
    } catch (e: any) {
      setItems(null);
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  /* one app with three versions comes back as three records; the name is what a person recognises */
  const byName = new Map<string, any[]>();
  for (const d of items || []) byName.set(d.name, [...(byName.get(d.name) || []), d]);
  const chosen = (items || []).find((d) => d.appId === a.appId);
  const versions = chosen ? byName.get(chosen.name) || [] : [];

  /**
   * **What the dropdown shows must be what the call sends.**
   *
   * A `<select>` whose `value` matches none of its options does not show "nothing" — it shows the first
   * option. So a campaign saved with version 8, opened against a workspace whose list only has v11,
   * displayed **v11** while the request still carried **8**. That is precisely what happened: a screen
   * reading "Visakha inbound line, v11" above an App version box reading 8, and the call going to the
   * version nobody had chosen. The saved value is therefore always present as an option, marked as not
   * being in the list, and an empty one exists so "nothing chosen" can be shown as nothing.
   */
  const savedVersion = a.appVersion === undefined || a.appVersion === null || a.appVersion === "" ? "" : String(a.appVersion);
  const listed = versions.some((d) => String(d.appVersion) === savedVersion);
  const inboundOnly = chosen?.direction === "inbound";

  return (
    <Field
      label="Select agent"
      hint="Pick the agent and version, as in your Sarvam console. This fills in the app id and version below; you can still type them by hand."
    >
      {!items && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary" disabled={off || busy || !c._id} onClick={load}>
            {busy ? "Loading…" : "Load agents from Sarvam"}
          </button>
          <span className="text-xs text-ink-500">
            {c._id ? "Needs the organisation id, workspace id and API key saved first." : "Save the campaign first, then the agents can be listed."}
          </span>
        </div>
      )}
      {!!items?.length && (
        <div className="flex flex-wrap gap-2">
          <select
            className="input w-auto min-w-[220px]"
            value={chosen?.name || ""}
            disabled={off}
            onChange={(e) => {
              const first = (byName.get(e.target.value) || []).slice().sort((x, y) => y.appVersion - x.appVersion)[0];
              if (first) set({ appId: first.appId, appVersion: first.appVersion });
            }}
          >
            <option value="">Select an agent…</option>
            {[...byName.entries()].map(([n, ds]) => (
              <option key={n} value={n}>
                {n}
                {ds.every((d: any) => d.direction === "inbound") ? " — inbound only" : ""}
              </option>
            ))}
            {a.appId && !chosen && <option value="">(current app id is not in this workspace)</option>}
          </select>
          <select
            className="input w-auto"
            value={savedVersion}
            disabled={off || !chosen}
            onChange={(e) => set({ appVersion: e.target.value === "" ? undefined : Number(e.target.value) })}
          >
            <option value="">No version</option>
            {versions
              .slice()
              .sort((x, y) => y.appVersion - x.appVersion)
              .map((d) => (
                <option key={d.deploymentId} value={d.appVersion}>
                  v{d.appVersion}
                  {d.status && d.status !== "active" ? ` · ${d.status}` : ""}
                  {d.direction === "inbound" ? " · inbound" : ""}
                </option>
              ))}
            {savedVersion && !listed && <option value={savedVersion}>v{savedVersion} — not deployed in this workspace</option>}
          </select>
          <button type="button" className="btn-ghost" disabled={off || busy} onClick={load}>
            Refresh
          </button>
          {!!chosen?.phoneNumbers?.length && !a.agentPhoneNumber && !off && (
            <button type="button" className="btn-ghost" onClick={() => set({ agentPhoneNumber: chosen.phoneNumbers[0] })}>
              Use {chosen.phoneNumbers[0]} as the agent number
            </button>
          )}
        </div>
      )}
      {!!err && <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-snug text-red-700">{err}</p>}

      {/**
       * Two warnings for the two ways a correct-looking screen places a wrong call. Both are shown rather
       * than enforced: Sarvam does not document that an inbound deployment refuses an outbound call, and
       * a version absent from the list may simply be one this key cannot see. Refusing either would be a
       * guess; saying so is not.
       */}
      {!!items?.length && inboundOnly && (
        <p className="mt-2 text-xs leading-snug text-amber-700">
          <b>This deployment is inbound only.</b> An inbound agent runs its own script — it answers and asks its questions rather than delivering your
          opening line. For an outbound campaign, choose a deployment whose direction is outbound or inbound_outbound.
        </p>
      )}
      {!!items?.length && !!savedVersion && !!chosen && !listed && (
        <p className="mt-2 text-xs leading-snug text-amber-700">
          <b>Version {savedVersion} is not deployed in this workspace</b>, so the call goes to a version you cannot see here. Pick one from the list.
        </p>
      )}
    </Field>
  );
}

/**
 * The agent variables this campaign sends.
 *
 * **These are not optional extras — a name the app has not declared fails the entire call** with HTTP 422,
 * which is how v1.20.2 ended: eleven names copied out of Sarvam's example request, of which that app
 * declared three. Sarvam publishes no way to ask an app what it declares, so this is where they are set,
 * and the failure message names any the app rejects so they can be removed.
 */
function AgentVariables({ a, off, set }: any) {
  const rows: { name: string; value: string }[] = a.agentVariables || [];
  const write = (next: any[]) => set({ agentVariables: next });
  return (
    <Field
      label="Agent variables"
      hint="The names must match what your Sarvam app declares, exactly. {{name}}, {{phone}} and {{context}} are filled in per recipient; leave the value empty for anything the agent fills in during the call."
    >
      {!rows.length && (
        <div className="rounded-xl border border-dashed border-ink-400/30 p-3 text-xs text-ink-500">
          None set, so the call sends no variables — which Sarvam accepts, though the agent then knows nothing about the person it is calling.
          {!off && (
            <button type="button" className="ml-2 font-bold text-hive-700 underline" onClick={() => write(EXAMPLE_VARIABLES.map((v) => ({ ...v })))}>
              Start from Sarvam&apos;s example list
            </button>
          )}
        </div>
      )}
      {rows.map((row, i) => (
        <div key={i} className="mb-2 flex flex-wrap items-center gap-2">
          <input
            className="input mono w-56"
            placeholder="caller_phone"
            value={row.name}
            disabled={off}
            onChange={(e) => write(rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))}
          />
          <input
            className="input flex-1"
            placeholder="empty — the agent fills this in"
            value={row.value}
            disabled={off}
            onChange={(e) => write(rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))}
          />
          {!off && (
            <button type="button" aria-label={`Remove ${row.name}`} className="text-ink-500 hover:text-red-600" onClick={() => write(rows.filter((_, j) => j !== i))}>
              ✕
            </button>
          )}
        </div>
      ))}
      {!off && !!rows.length && (
        <button type="button" className="btn-ghost mt-1" onClick={() => write([...rows, { name: "", value: "" }])}>
          + Add a variable
        </button>
      )}
    </Field>
  );
}

function PhoneFields({ c, setC, live, perm }: any) {
  const a = c.api || {};
  const set = (patch: any) => setC({ ...c, api: { ...a, ...patch } });
  const off = live || !perm.update;
  const sarvam = a.provider === "sarvam";
  const [urls, setUrls] = useState<any[]>([]);
  useEffect(() => {
    api("/co/campaigns/intake-urls").then((r) => setUrls(r.items)).catch(() => setUrls([]));
  }, []);

  return (
    <div className="space-y-4">
      <Field label="Calls are placed by" hint="Sarvam fills in its own request; Generic posts a plain JSON body to any address">
        <select className="input" value={a.provider || "generic"} disabled={off} onChange={(e) => set({ provider: e.target.value })}>
          <option value="generic">Generic API</option>
          <option value="sarvam">Sarvam — outbound agent</option>
        </select>
      </Field>

      {sarvam ? (
        <>
          <div className="rounded-xl bg-hive-50/70 p-3 text-xs text-ink-600">
            Everything below comes from your Sarvam workspace. The address is built for you:
            <code className="mono mt-1 block break-all text-[11px] text-ink-900">
              https://apps.sarvam.ai/api/outbounds/v1/orgs/{a.orgId || "<org>"}/workspaces/{a.workspaceId || "<workspace>"}/outbounds
            </code>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Organisation id" required>
              <input className="input mono" value={a.orgId || ""} disabled={off} onChange={(e) => set({ orgId: e.target.value })} placeholder="01a2239b-387b-…" />
            </Field>
            <Field label="Workspace id" required>
              <input className="input mono" value={a.workspaceId || ""} disabled={off} onChange={(e) => set({ workspaceId: e.target.value })} placeholder="01a2239b-3883-…" />
            </Field>
            <Field label="API key" required hint={a.hasKey ? "A key is saved. Type to replace it." : "Sent as the X-API-Key header"}>
              <input className="input mono" type="password" value={a.key ?? ""} disabled={off} placeholder={a.hasKey ? "•••••••• saved" : ""} onChange={(e) => set({ key: e.target.value })} />
            </Field>
            <Field label="Agent phone number" required hint="The number the call comes from">
              <input className="input mono" value={a.agentPhoneNumber || ""} disabled={off} onChange={(e) => set({ agentPhoneNumber: e.target.value })} placeholder="+918064265252" />
            </Field>
            <div className="sm:col-span-2">
              <AgentPicker c={c} a={a} off={off} set={set} />
            </div>
            <Field label="App id" required>
              <input className="input mono" value={a.appId || ""} disabled={off} onChange={(e) => set({ appId: e.target.value })} placeholder="Conversatio-000a81e0-f073" />
            </Field>
            <Field label="App version" required>
              <input className="input mono" type="number" value={a.appVersion ?? ""} disabled={off} onChange={(e) => set({ appVersion: e.target.value })} placeholder="8" />
            </Field>
            <Field label="Connection id" required>
              <input className="input mono" value={a.connectionId || ""} disabled={off} onChange={(e) => set({ connectionId: e.target.value })} placeholder="f446e205-18-4005c9d2-ef1e" />
            </Field>
            <Field label="App type">
              <input className="input mono" value={a.appType || "agent"} disabled={off} onChange={(e) => set({ appType: e.target.value })} />
            </Field>
          </div>

          <Field label="Opening line" hint="What the agent says first. {{name}} becomes the recipient's name.">
            <input className="input" value={a.initialBotMessage || ""} disabled={off} onChange={(e) => set({ initialBotMessage: e.target.value })} placeholder="Hello {{name}}, this is Visakha calling from Credovation." />
          </Field>
          <Field
            label="Entry state"
            hint="Leave empty to start where the app normally starts. An agent that ignores your opening line and runs its own questions is usually starting at its own entry state — name the state the call should begin in."
          >
            <input className="input mono" value={a.initialStateName || ""} disabled={off} onChange={(e) => set({ initialStateName: e.target.value })} />
          </Field>

          <Field label="Opening language" hint="Sent as initial_language_name. Leave empty to use whatever the app is configured for.">
            <select className="input w-auto" value={a.initialLanguage || ""} disabled={off} onChange={(e) => set({ initialLanguage: e.target.value })}>
              <option value="">Use the app&apos;s own setting</option>
              {SARVAM_LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </Field>

          <div className="rounded-xl bg-hive-50/70 p-3 text-xs leading-snug text-ink-700">
            <b>The voice is not set from here.</b> Sarvam&apos;s outbound request has no voice field — the voice belongs to the app version you are
            calling. If the wrong voice answers, change it on the agent in the Sarvam console and deploy a new version, then pick that version above.
          </div>

          <AgentVariables a={a} off={off} set={set} />

          <Field label="Send the result back to" hint="Where Sarvam posts what the agent collected. Point it at a REST connector and each call becomes a lead.">
            <div className="flex flex-wrap gap-2">
              <input className="input mono flex-1" value={a.webhookUrl || ""} disabled={off} onChange={(e) => set({ webhookUrl: e.target.value })} placeholder="https://…/api/intake/…" />
              {!off && !!urls.length && (
                <select className="input w-auto" value="" onChange={(e) => e.target.value && set({ webhookUrl: e.target.value })}>
                  <option value="">Use a connector…</option>
                  {urls.map((u) => (
                    <option key={u._id} value={u.url}>
                      {u.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </Field>

          <Field label="What the agent is calling about" hint="Available to the agent variables above as {{context}}">
            <textarea className="input min-h-[110px]" value={a.context || ""} disabled={off} onChange={(e) => set({ context: e.target.value })} placeholder="The December health package: two options, and whether they would like an appointment this week." />
          </Field>

          <p className="text-xs text-ink-500">
            Each call sends <code className="mono">caller_phone</code>, <code className="mono">lead_name</code>, <code className="mono">user_name</code> and <code className="mono">lead_requirement</code> as agent variables, with the recipient's number as{" "}
            <code className="mono">user_config.user_phone_number</code>. The variables the agent fills in during the call — summary, transcript, call length — are sent empty and come back on the webhook.
          </p>
        </>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field label="API address" required hint="Called once per recipient, with their name and number">
              <input className="input mono" value={a.url || ""} disabled={off} onChange={(e) => set({ url: e.target.value })} placeholder="https://api.provider.com/v1/calls" />
            </Field>
            <Field label="Method">
              <select className="input" value={a.method || "POST"} disabled={off} onChange={(e) => set({ method: e.target.value })}>
                <option>POST</option>
                <option>PUT</option>
                <option>GET</option>
              </select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
            <Field label="Key header" hint="Left as is for most providers">
              <input className="input mono" value={a.keyHeader || "x-api-key"} disabled={off} onChange={(e) => set({ keyHeader: e.target.value })} />
            </Field>
            <Field label="API key" hint={a.hasKey ? "A key is saved. Type to replace it, or clear the box to remove it." : "Optional — some providers authenticate in the address instead"}>
              <input className="input mono" type="password" value={a.key ?? ""} disabled={off} placeholder={a.hasKey ? "•••••••• saved" : "Optional"} onChange={(e) => set({ key: e.target.value })} />
            </Field>
          </div>
          <Field label="Language" hint="Whatever your provider expects — en-IN, hi-IN, bn-IN">
            <input className="input mono" value={a.language || ""} disabled={off} onChange={(e) => set({ language: e.target.value })} placeholder="en-IN" />
          </Field>
          <Field label="Context to speak" hint="What the voice agent should say, or work from">
            <textarea className="input min-h-[140px]" value={a.context || ""} disabled={off} onChange={(e) => set({ context: e.target.value })} placeholder="You are calling on behalf of … Tell them about … and ask whether they would like an appointment." />
          </Field>
          <p className="text-xs text-ink-500">
            Each call posts <code className="mono">phone</code>, <code className="mono">name</code>, <code className="mono">context</code>, <code className="mono">language</code>, <code className="mono">campaign</code> and <code className="mono">campaign_id</code>. Use <b>Test</b> before sending to the whole list.
          </p>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────── recipients ─────────────────────────────── */

function People({ c, setC, live, perm }: any) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [paste, setPaste] = useState("");
  const [rejected, setRejected] = useState<any[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const load = useCallback(() => api(`/co/campaigns/${c._id}/recipients?limit=500`).then((r) => setRows(r.items)).catch(() => setRows([])), [c._id]);
  useEffect(() => {
    load();
  }, [load]);

  const after = (r: any) => {
    setRejected(r.rejected || []);
    toast(r.added ? "ok" : "err", `${r.added} added${r.duplicates ? ` · ${r.duplicates} already there` : ""}${r.rejectedTotal || r.rejected?.length ? ` · ${r.rejectedTotal ?? r.rejected.length} not usable` : ""}`);
    setC({ ...c, counts: { ...c.counts, total: r.total } });
    load();
  };

  return (
    <div className="space-y-4">
      {!live && perm.update && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Field label="Type or paste numbers" hint="One per line. “Riya Sen, 9876543210” keeps the name.">
            <textarea className="input min-h-[96px]" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"Riya Sen, 9876543210\n9830163683"} />
            <Btn
              className="mt-2"
              variant="secondary"
              onClick={async () => {
                if (!paste.trim()) return;
                try {
                  after(await api(`/co/campaigns/${c._id}/recipients`, { method: "POST", body: { text: paste } }));
                  setPaste("");
                } catch (e: any) {
                  toast("err", e.message);
                }
              }}
            >
              Add these
            </Btn>
          </Field>
          <Field label="Upload a spreadsheet" hint="Excel or CSV with a Name column and a Phone column">
            <input
              ref={file}
              type="file"
              className="sr-only"
              accept=".xlsx,.xls,.csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const fd = new FormData();
                fd.append("file", f);
                try {
                  after(await api(`/co/campaigns/${c._id}/recipients/upload`, { method: "POST", body: fd }));
                } catch (err: any) {
                  toast("err", err.message);
                }
                if (file.current) file.current.value = "";
              }}
            />
            <button type="button" onClick={() => file.current?.click()} className="flex h-[96px] w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-ink-400/25 bg-[#fafbf9] text-sm text-ink-500 hover:border-hive-400 hover:bg-hive-50">
              <Upload className="h-5 w-5 text-ink-400" />
              Choose a file
            </button>
          </Field>
        </div>
      )}

      {!!rejected.length && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">{rejected.length} row{rejected.length === 1 ? "" : "s"} could not be used</p>
          <ul className="mt-1 space-y-0.5 text-xs">
            {rejected.slice(0, 8).map((b, i) => (
              <li key={i}>
                <span className="mono">{b.phone || "(blank)"}</span> {b.name ? `· ${b.name}` : ""} — {b.why}
              </li>
            ))}
          </ul>
          <button className="mt-1.5 text-xs font-semibold underline" onClick={() => setRejected([])}>
            Hide
          </button>
        </div>
      )}

      {!rows ? (
        <div className="flex justify-center py-8 text-hive-700">
          <Spinner />
        </div>
      ) : !rows.length ? (
        <p className="py-6 text-center text-sm text-ink-500">Nobody on this list yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                {["Name", "Number", "Status", "When", ""].map((h) => (
                  <th key={h} className="th">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p._id}>
                  <td className="td">
                    {p.name || "—"}
                    {p.isTest && <span className="ml-2 rounded-full bg-hive-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-hive-700">test</span>}
                  </td>
                  <td className="td mono">{p.phone}</td>
                  {/**
                   * The whole reason, wrapped, not the first 48 characters of it.
                   *
                   * A truncated failure read `HTTP 401 · {"error":{"message":"(401) Unauthoriz` — it cut off
                   * exactly where the useful part began, and the full text was reachable only by hovering,
                   * which is nothing on a touchscreen. A failure nobody can read is a failure nobody can fix.
                   */}
                  <td className="td align-top">
                    <Badge color={p.status === "sent" ? "green" : p.status === "failed" ? "red" : "gray"}>{p.status}</Badge>
                    {p.error && <div className="mt-1 max-w-xl whitespace-pre-wrap break-words text-xs leading-snug text-red-700">{p.error}</div>}
                  </td>
                  <td className="td text-xs text-ink-500">{p.sentAt ? fmtDate(p.sentAt) : "—"}</td>
                  <td className="td text-right">
                    {!live && perm.update && (
                      <button
                        aria-label="Remove"
                        className="text-ink-500 hover:text-red-600"
                        onClick={async () => {
                          await api(`/co/campaigns/${c._id}/recipients?phone=${p.phone}`, { method: "DELETE" });
                          load();
                        }}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────── the buttons that send ─────────────────────────────── */

function Actions({ c, perm, busy, act, save, onDelete }: any) {
  const [when, setWhen] = useState("");
  const [testing, setTesting] = useState(false);
  const [testPhone, setTestPhone] = useState("");
  const send = usePerm("campaigns:send");

  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {perm.update && !["sending", "done"].includes(c.status) && (
        <Btn variant="secondary" loading={busy} onClick={() => save()}>
          Save
        </Btn>
      )}

      {send.update && !["done"].includes(c.status) && (
        <>
          <Btn variant="secondary" onClick={() => setTesting(true)}>
            <FlaskConical className="h-4 w-4" /> Test
          </Btn>
          <input type="datetime-local" className="input w-auto py-1.5 text-sm" value={when} onChange={(e) => setWhen(e.target.value)} />
          <Btn variant="secondary" loading={busy} onClick={() => when && act("schedule", { at: new Date(when).toISOString() }, "Scheduled")}>
            <CalendarClock className="h-4 w-4" /> Schedule
          </Btn>
          {c.status === "sending" || c.status === "scheduled" ? (
            <Btn variant="secondary" loading={busy} onClick={() => act("pause", undefined, "Paused")}>
              <Pause className="h-4 w-4" /> Pause
            </Btn>
          ) : c.status === "paused" ? (
            <Btn loading={busy} onClick={() => act("resume", undefined, "Resumed")}>
              <Play className="h-4 w-4" /> Resume
            </Btn>
          ) : (
            <Btn loading={busy} onClick={() => act("send", undefined, "Sending started")}>
              <Send className="h-4 w-4" /> Send now
            </Btn>
          )}
        </>
      )}

      <span className="flex-1" />
      {perm.delete && (
        <Btn variant="ghost" onClick={onDelete}>
          <Trash2 className="h-4 w-4" /> Delete
        </Btn>
      )}

      <Modal
        open={testing}
        onClose={() => setTesting(false)}
        size="sm"
        title="Send one, to check"
        footer={
          <Btn
            loading={busy}
            onClick={async () => {
              const r = await act("test", { phone: testPhone }, undefined);
              if (r) setTesting(false);
            }}
          >
            Send the test
          </Btn>
        }
      >
        <p className="mb-3 text-sm text-ink-500">The whole point of a campaign is that it reaches everybody at once, which is the worst moment to find out the template was wrong.</p>
        <Field label="Mobile number">
          <input className="input mono" value={testPhone} onChange={(e) => setTestPhone(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="9876543210" />
        </Field>
        <p className="mt-2 text-xs text-ink-500">This number is added to the recipient list so the result is visible there, and it is not sent again when the campaign runs.</p>
      </Modal>
    </div>
  );
}
