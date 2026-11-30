/**
 * Leads on the phone — for the person who is standing in front of the customer, not at a desk.
 *
 * **Every action here is an existing platform endpoint, and every one of them is permission-checked on
 * the server.** This screen asks what the signed-in user may do and shows only that; the server decides
 * again when the request arrives, so a screen that showed too much would be refused rather than obeyed.
 *
 *   Update status + remark   PUT  /co/leads/:id            needs leads:update
 *   WhatsApp message         POST /co/leads/:id/reminder   needs leads:update, with a webhook chosen
 *   WhatsApp alert           POST /co/leads/:id/reminder   needs leads:update, through the company's own
 *                                                          lead_reminder event
 *   Call                     the phone's dialler — no endpoint, no permission, nothing recorded here
 *
 * The webhooks offered are the company's own, exactly as configured in the CRM: this screen never names
 * an address, it names a webhook the company already set up.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "../lib/api";
import { T, TYPE, LIFT } from "../theme";
/**
 * **The statuses come from the CRM, because the CRM is the only place that knows them.**
 *
 * v1.23.0 copied `shared/constants.ts` into this file — `mobile/` builds in its own repository and
 * `shared/` does not travel with it, so an import would compile here and fail the app build. A test
 * compared the two lists character-for-character, which stops them drifting but does not stop them being
 * two lists: the app still could not show a status until somebody rebuilt and reinstalled it.
 *
 * `GET /co/leads/meta` already serves the list the server validates against, behind the same
 * `leads:read` this screen already needs. So the app asks, and there is one list again.
 *
 * It is cached in storage and read from there on the way up, so the chips are on screen immediately and
 * the network answer only corrects them. A list that changes about once a year should not cost a spinner.
 */
const META_CACHE = "lms.leads.meta";
type Meta = { statuses: string[]; lostReasons: string[]; lostStatus: string; wonStatus: string };
const EMPTY_META: Meta = { statuses: [], lostReasons: [], lostStatus: "", wonStatus: "" };

function useLeadMeta() {
  const [meta, setMeta] = useState<Meta>(EMPTY_META);
  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(META_CACHE)
      .then((raw) => {
        if (!alive || !raw) return;
        const c = JSON.parse(raw);
        if (Array.isArray(c?.statuses) && c.statuses.length) setMeta({ statuses: c.statuses, lostReasons: c.lostReasons || [], lostStatus: c.lostStatus || "", wonStatus: c.wonStatus || "" });
      })
      .catch(() => {});
    api("/co/leads/meta")
      .then((r: any) => {
        if (!alive || !Array.isArray(r?.statuses) || !r.statuses.length) return;
        const fresh: Meta = { statuses: r.statuses, lostReasons: r.lostReasons || [], lostStatus: r.lostStatus || "", wonStatus: r.wonStatus || "" };
        setMeta(fresh);
        AsyncStorage.setItem(META_CACHE, JSON.stringify(fresh)).catch(() => {});
      })
      .catch(() => {
        /* keep whatever the cache gave; an unreachable platform is not a reason to show a wrong list */
      });
    return () => {
      alive = false;
    };
  }, []);
  return meta;
}

const when = (d?: string) =>
  !d ? "" : new Date(d).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).replace(",", " ·").toLowerCase();

/** A colour per stage, so a list of twenty reads at a glance rather than by reading twenty labels. */
/**
 * A colour per stage, so twenty rows read at a glance.
 *
 * **Keyed on what the server says, never on a status name.** This used to test for "Not Interested" and
 * "Converted / Service Initiated" written out here — which is the same copied-list problem in a smaller
 * place, and would have quietly mis-coloured the moment a status was renamed. The server names the two
 * that carry meaning and gives the list in order; everything else is "somewhere in the middle".
 */
const tone = (st: string, meta: Meta) =>
  st === meta.lostStatus ? "#b3261e" : st === meta.wonStatus ? "#2f5c24" : meta.statuses.indexOf(st) === 0 ? "#2b2f7a" : "#8a5a10";

export default function Leads({ me }: any) {
  const meta = useLeadMeta();
  const perms = me?.perms?.leads;
  const mayUpdate = !!perms?.update;
  const [items, setItems] = useState<any[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<any>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api("/co/leads?limit=100");
      setItems(r.items || []);
    } catch (e: any) {
      setErr(e?.message || "Those could not be loaded.");
      setItems([]);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /* filtering here rather than on the server: a hundred rows are already on the phone, and a request per
     keystroke over a mobile connection is slower than the list it is filtering */
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return items || [];
    return (items || []).filter((l) => [l.name, l.phone, l.whatsapp, l.email, l.status].some((v) => String(v || "").toLowerCase().includes(needle)));
  }, [items, q]);

  if (!items)
    return (
      <View style={s.center}>
        <ActivityIndicator color={T.brand} />
      </View>
    );

  return (
    <View style={s.wrap}>
      {!!err && (
        <Pressable style={s.err} onPress={load}>
          <Text style={s.errText}>{err} — tap to try again</Text>
        </Pressable>
      )}

      <View style={s.searchWrap}>
        <TextInput style={s.search} value={q} onChangeText={setQ} placeholder="Search name, number or status" placeholderTextColor={T.muted} returnKeyType="search" />
      </View>

      <FlatList
        data={shown}
        keyExtractor={(l) => String(l._id)}
        refreshControl={<RefreshControl refreshing={busy} onRefresh={load} tintColor={T.brand} />}
        contentContainerStyle={{ padding: T.pad, paddingTop: T.xs, paddingBottom: 40 }}
        ListEmptyComponent={
          <View style={s.empty}>
            <Text style={s.emptyTitle}>{q ? "Nothing matches that" : "No leads yet"}</Text>
            <Text style={s.emptyBody}>{q ? "Try a different name or number." : "Leads from your forms, campaigns and imports appear here."}</Text>
          </View>
        }
        renderItem={({ item: l }) => (
          <Pressable style={s.row} onPress={() => setOpen(l)}>
            <View style={s.rowTop}>
              <Text style={s.name} numberOfLines={1}>
                {l.name || l.phone || "Unnamed"}
              </Text>
              <View style={[s.pill, { backgroundColor: `${tone(l.status, meta)}1A` }]}>
                <Text style={[s.pillText, { color: tone(l.status, meta) }]} numberOfLines={1}>
                  {l.status}
                </Text>
              </View>
            </View>
            <Text style={s.meta} numberOfLines={1}>
              {l.phone || l.whatsapp || "no number"}
              {l.score != null ? ` · score ${l.score}` : ""} · {when(l.updatedAt)}
            </Text>
          </Pressable>
        )}
      />

      <LeadSheet lead={open} meta={meta} mayUpdate={mayUpdate} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load(); }} />
    </View>
  );
}

/**
 * One lead, and the four things that can be done with it.
 *
 * Shown as a sheet rather than a screen because every action here finishes in one step and returns to the
 * list. A ticket is read; a lead is acted on.
 */
function LeadSheet({ lead, meta, mayUpdate, onClose, onSaved }: any) {
  const [status, setStatus] = useState("");
  const [remark, setRemark] = useState("");
  const [lostReason, setLostReason] = useState("");
  const [lostOther, setLostOther] = useState("");
  const [msg, setMsg] = useState("");
  const [hooks, setHooks] = useState<any[]>([]);
  const [hookId, setHookId] = useState("");
  const [tab, setTab] = useState<"status" | "message">("status");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  useEffect(() => {
    if (!lead) return;
    setStatus(lead.status || "");
    setRemark("");
    setLostReason("");
    setLostOther("");
    setMsg("");
    setTab("status");
    setErr("");
    setOk("");
    /* the company's own webhooks, as set in the CRM — never an address typed here */
    api("/co/webhooks?limit=50")
      .then((r: any) => {
        const active = (r.items || []).filter((h: any) => h.active);
        setHooks(active);
        setHookId(active[0]?._id ? String(active[0]._id) : "");
      })
      .catch(() => setHooks([]));
  }, [lead]);

  if (!lead) return null;

  const phone = lead.whatsapp || lead.phone;
  const isLost = !!meta.lostStatus && status === meta.lostStatus;
  const statusUnchanged = status === lead.status && !remark.trim();

  const run = async (what: () => Promise<any>, done: string) => {
    if (saving) return;
    setSaving(true);
    setErr("");
    setOk("");
    try {
      await what();
      setOk(done);
      setTimeout(onSaved, 700);
    } catch (e: any) {
      setErr(e?.message || "That could not be done.");
    } finally {
      setSaving(false);
    }
  };

  const saveStatus = () =>
    run(async () => {
      if (isLost && !lostReason) throw new Error("Select a reason this was lost.");
      if (isLost && lostReason === "Other" && !lostOther.trim()) throw new Error("Describe the reason.");
      await api(`/co/leads/${lead._id}`, {
        method: "PUT",
        body: {
          status,
          ...(remark.trim() ? { remark: remark.trim() } : {}),
          ...(isLost ? { lostReason, ...(lostReason === "Other" ? { lostReasonOther: lostOther.trim() } : {}) } : {}),
        },
      });
    }, "Saved.");

  const sendMessage = () =>
    run(async () => {
      if (!msg.trim()) throw new Error("Write the message first.");
      if (!hookId) throw new Error("No active WhatsApp webhook is configured in the CRM.");
      await api(`/co/leads/${lead._id}/reminder`, { method: "POST", body: { message: msg.trim(), webhookId: hookId } });
    }, "Message sent.");

  const sendAlert = () =>
    run(async () => {
      if (!msg.trim()) throw new Error("Write the alert first.");
      /* no webhookId: this goes through the company's lead_reminder event, wherever that is wired */
      await api(`/co/leads/${lead._id}/reminder`, { method: "POST", body: { message: msg.trim() } });
    }, "Alert sent.");

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.scrim}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ width: "100%" }}>
          <View style={s.sheet}>
            <View style={s.grab} />
            <View style={s.sheetHead}>
              <View style={{ flex: 1 }}>
                <Text style={s.sheetTitle} numberOfLines={1}>
                  {lead.name || "Unnamed"}
                </Text>
                <Text style={s.meta} numberOfLines={1}>
                  {phone || "no number"}
                  {lead.email ? ` · ${lead.email}` : ""}
                </Text>
              </View>
              <Pressable onPress={onClose} hitSlop={10}>
                <Text style={s.close}>Close</Text>
              </Pressable>
            </View>

            {/* call needs no permission and no endpoint — it hands the number to the phone */}
            <View style={s.actions}>
              <Pressable style={[s.action, !phone && s.actionOff]} disabled={!phone} onPress={() => phone && Linking.openURL(`tel:${phone}`)}>
                <Text style={s.actionText}>Call</Text>
              </Pressable>
              <Pressable style={[s.action, !mayUpdate && s.actionOff]} disabled={!mayUpdate} onPress={() => setTab("status")}>
                <Text style={s.actionText}>Status</Text>
              </Pressable>
              <Pressable style={[s.action, (!mayUpdate || !phone) && s.actionOff]} disabled={!mayUpdate || !phone} onPress={() => setTab("message")}>
                <Text style={s.actionText}>WhatsApp</Text>
              </Pressable>
            </View>

            {!mayUpdate && <Text style={s.note}>You can call this lead. Changing the status or sending a message needs the Leads update permission.</Text>}

            <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled">
              {mayUpdate && tab === "status" && (
                <>
                  <Text style={s.label}>Status</Text>
                  {/* no list and no cache yet: say so, rather than show an empty row that looks broken */}
                  {!meta.statuses.length && <Text style={s.note}>The status list is still loading from the CRM. A remark can still be added.</Text>}
                  <View style={s.chips}>
                    {meta.statuses.map((st: string) => (
                      <Pressable key={st} style={[s.chip, status === st && s.chipOn]} onPress={() => setStatus(st)}>
                        <Text style={[s.chipText, status === st && s.chipTextOn]}>{st}</Text>
                      </Pressable>
                    ))}
                  </View>

                  {isLost && (
                    <>
                      <Text style={s.label}>Why was it lost?</Text>
                      <View style={s.chips}>
                        {meta.lostReasons.map((rn: string) => (
                          <Pressable key={rn} style={[s.chip, lostReason === rn && s.chipOn]} onPress={() => setLostReason(rn)}>
                            <Text style={[s.chipText, lostReason === rn && s.chipTextOn]}>{rn}</Text>
                          </Pressable>
                        ))}
                      </View>
                      {lostReason === "Other" && (
                        <TextInput style={s.input} value={lostOther} onChangeText={setLostOther} placeholder="Describe the reason" placeholderTextColor={T.muted} />
                      )}
                    </>
                  )}

                  <Text style={s.label}>Remark</Text>
                  <TextInput
                    style={[s.input, { minHeight: 70, textAlignVertical: "top" }]}
                    value={remark}
                    onChangeText={setRemark}
                    multiline
                    maxLength={2000}
                    placeholder="What came out of the conversation?"
                    placeholderTextColor={T.muted}
                  />
                  <Pressable style={[s.primary, (saving || statusUnchanged) && s.primaryOff]} disabled={saving || statusUnchanged} onPress={saveStatus}>
                    <Text style={s.primaryText}>{saving ? "Saving…" : "Save"}</Text>
                  </Pressable>
                </>
              )}

              {mayUpdate && tab === "message" && (
                <>
                  <Text style={s.label}>Send through</Text>
                  {hooks.length ? (
                    <View style={s.chips}>
                      {hooks.map((h) => (
                        <Pressable key={String(h._id)} style={[s.chip, hookId === String(h._id) && s.chipOn]} onPress={() => setHookId(String(h._id))}>
                          <Text style={[s.chipText, hookId === String(h._id) && s.chipTextOn]}>{h.name || "Webhook"}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : (
                    <Text style={s.note}>No active WhatsApp webhook is set up in the CRM. An alert can still be sent through the company&apos;s own lead reminder.</Text>
                  )}

                  <Text style={s.label}>Message</Text>
                  <TextInput
                    style={[s.input, { minHeight: 90, textAlignVertical: "top" }]}
                    value={msg}
                    onChangeText={setMsg}
                    multiline
                    maxLength={4000}
                    placeholder="Hello {{name}}, …"
                    placeholderTextColor={T.muted}
                  />
                  <Text style={s.hint}>{"{{name}}"} becomes the lead&apos;s name. Sending is recorded on the lead.</Text>

                  <Pressable style={[s.primary, (saving || !hookId) && s.primaryOff]} disabled={saving || !hookId} onPress={sendMessage}>
                    <Text style={s.primaryText}>{saving ? "Sending…" : "Send WhatsApp message"}</Text>
                  </Pressable>
                  <Pressable style={[s.secondary, saving && s.primaryOff]} disabled={saving} onPress={sendAlert}>
                    <Text style={s.secondaryText}>Send as alert</Text>
                  </Pressable>
                </>
              )}
            </ScrollView>

            {!!err && <Text style={s.err2}>{err}</Text>}
            {!!ok && <Text style={s.ok}>{ok}</Text>}
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: T.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: T.bg },
  err: { backgroundColor: "#fdeceb", padding: 10, marginHorizontal: T.pad, marginTop: 10, borderRadius: 10 },
  errText: { color: "#b3261e", fontSize: 12.5, fontWeight: "700" },
  searchWrap: { paddingHorizontal: T.pad, paddingTop: 10 },
  search: { borderWidth: 1, borderColor: T.line, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: "#fff", color: T.text },
  row: { backgroundColor: T.card, borderRadius: 14, padding: 13, marginBottom: 9, ...LIFT },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { ...TYPE.title, flex: 1 },
  pill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, maxWidth: 150 },
  pillText: { fontSize: 10.5, fontWeight: "800" },
  meta: { color: T.muted, fontSize: 11.5, marginTop: 5 },
  empty: { alignItems: "center", paddingTop: 60, paddingHorizontal: 30 },
  emptyTitle: { ...TYPE.title, marginBottom: 5 },
  emptyBody: { color: T.muted, fontSize: 13, textAlign: "center" },

  scrim: { flex: 1, backgroundColor: "rgba(11,20,15,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: T.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: T.pad, paddingBottom: 26 },
  grab: { alignSelf: "center", width: 38, height: 4, borderRadius: 2, backgroundColor: T.line, marginBottom: 10 },
  sheetHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  sheetTitle: { ...TYPE.title, fontSize: 16 },
  close: { color: T.brand, fontWeight: "800" },
  actions: { flexDirection: "row", gap: 8, marginTop: 13, marginBottom: 4 },
  action: { flex: 1, backgroundColor: "rgba(47,92,36,0.09)", borderRadius: 12, paddingVertical: 10, alignItems: "center" },
  actionOff: { opacity: 0.4 },
  actionText: { color: T.brand, fontWeight: "800", fontSize: 13 },
  note: { color: T.muted, fontSize: 11.5, marginTop: 9, lineHeight: 16 },
  label: { ...TYPE.label, marginTop: 13, marginBottom: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { borderWidth: 1, borderColor: T.line, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  chipOn: { backgroundColor: T.brand, borderColor: T.brand },
  chipText: { color: T.text, fontSize: 11.5, fontWeight: "700" },
  chipTextOn: { color: "#fff" },
  input: { borderWidth: 1, borderColor: T.line, borderRadius: 12, paddingHorizontal: 11, paddingVertical: 9, backgroundColor: "#fff", color: T.text, marginTop: 6 },
  hint: { color: T.muted, fontSize: 11, marginTop: 5 },
  primary: { backgroundColor: T.brand, borderRadius: 13, paddingVertical: 12, alignItems: "center", marginTop: 13 },
  primaryOff: { opacity: 0.45 },
  primaryText: { color: "#fff", fontWeight: "800" },
  secondary: { borderWidth: 1, borderColor: T.line, borderRadius: 13, paddingVertical: 11, alignItems: "center", marginTop: 8 },
  secondaryText: { color: T.text, fontWeight: "800" },
  err2: { color: "#b3261e", fontSize: 12.5, fontWeight: "700", marginTop: 10 },
  ok: { color: "#2f5c24", fontSize: 12.5, fontWeight: "800", marginTop: 10 },
});
