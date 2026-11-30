/**
 * "A newer version is out" — now a popup rather than a bar across the top.
 *
 * Checked when the app opens and each time it comes back to the foreground, against a public endpoint that
 * returns only a version number and the download page. An Android app installed from an .apk has no store
 * to update it, so without this a phone can sit on an old build indefinitely with nobody aware of it.
 *
 * **What changed in v1.23.0, and why.** Until now this was a thin bar with an ✕, and dismissing it wrote
 * the version to storage so it never came back for that version. A bar at the top of a screen is easy to
 * stop seeing, and a permanent dismissal meant one tap could leave a phone on an old build for good —
 * which is how a fleet ends up spread across four versions with nobody able to say who is on what.
 *
 * So: a popup over the app, every launch and every return to the foreground, until the running build is
 * the current one. **Later still works** — somebody mid-conversation is not made to stop — but it lasts
 * until the app is next opened, not for ever. The dismissal key is read once and deleted, so a version
 * dismissed under the old build does not stay silently suppressed under this one.
 *
 * Two things keep it honest. The check is skipped when the platform does not answer, because a build
 * nobody can reach is not a reason to interrupt anybody. And the version is compared piece by piece, so
 * 1.0.0.9 is correctly older than 1.0.0.16.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { API_BASE, BRAND } from "../lib/api";
import { T } from "../theme";

/** The old per-version dismissal. Read once to delete it, never written again. */
const LEGACY_DISMISSED = "lms.update.dismissed";

type Latest = { version: string | null; url: string | null; appName?: string; size?: number | null; notes?: string | null };

/** "1.0.0.16" vs "1.0.0.9" — compared piece by piece, so 9 is not newer than 16. */
function isNewer(theirs: string, mine: string) {
  const a = String(theirs).split(".").map((n) => parseInt(n, 10) || 0);
  const b = String(mine).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

export default function UpdateBar() {
  const [latest, setLatest] = useState<Latest | null>(null);
  const [later, setLater] = useState(false);
  const checking = useRef(false);

  const mine = `${BRAND.version}.${BRAND.build}`.replace(/\.+$/, "");

  /* one-time cleanup: a version silenced under the old bar must not stay silenced under the popup */
  useEffect(() => {
    AsyncStorage.removeItem(LEGACY_DISMISSED).catch(() => {});
  }, []);

  const check = useCallback(async () => {
    if (checking.current || !API_BASE || !BRAND.companyCode) return;
    checking.current = true;
    try {
      const res = await fetch(`${API_BASE}/api/public/mobile/latest?code=${encodeURIComponent(BRAND.companyCode)}&platform=${Platform.OS === "ios" ? "ios" : "android"}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return;
      const d: Latest = await res.json();
      if (!d?.version || !isNewer(d.version, mine)) {
        /* already up to date — and if this is the build somebody was asked to install, stop asking */
        setLatest(null);
        return;
      }
      setLatest(d);
    } catch {
      /* no answer is not news */
    } finally {
      checking.current = false;
    }
  }, [mine]);

  useEffect(() => {
    check();
    const sub = AppState.addEventListener("change", (st) => {
      if (st !== "active") return;
      /* a return to the foreground is a fresh ask: Later lasts until then, not for ever */
      setLater(false);
      check();
    });
    return () => sub.remove();
  }, [check]);

  if (!latest || later) return null;

  const size = latest.size ? `${(latest.size / 1024 / 1024).toFixed(1)} MB` : null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => setLater(true)}>
      <View style={s.scrim}>
        <View style={s.card}>
          <Text style={s.badge}>UPDATE AVAILABLE</Text>
          <Text style={s.title}>Version {latest.version} is ready to install</Text>
          <Text style={s.body}>
            You are on {mine}. {latest.notes ? latest.notes : "Install the new version to stay up to date with the latest fixes."}
          </Text>
          {!!size && <Text style={s.meta}>Download · {size}</Text>}

          <Pressable style={s.primary} onPress={() => latest.url && Linking.openURL(latest.url)}>
            <Text style={s.primaryText}>Download and install</Text>
          </Pressable>
          <Pressable style={s.later} onPress={() => setLater(true)} hitSlop={8}>
            <Text style={s.laterText}>Later</Text>
          </Pressable>
          <Text style={s.foot}>You will be reminded each time the app is opened until this is installed.</Text>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: "rgba(11,20,15,0.55)", alignItems: "center", justifyContent: "center", padding: 26 },
  card: { width: "100%", maxWidth: 380, backgroundColor: "#fff", borderRadius: 20, padding: 20 },
  badge: { color: T.brand, fontWeight: "800", fontSize: 10, letterSpacing: 0.8 },
  title: { color: T.text, fontWeight: "800", fontSize: 17, marginTop: 7, lineHeight: 23 },
  body: { color: T.muted, fontSize: 13, marginTop: 7, lineHeight: 19 },
  meta: { color: T.muted, fontSize: 11.5, marginTop: 8, fontWeight: "700" },
  primary: { backgroundColor: T.brand, borderRadius: 13, paddingVertical: 13, alignItems: "center", marginTop: 16 },
  primaryText: { color: "#fff", fontWeight: "800", fontSize: 14 },
  later: { paddingVertical: 11, alignItems: "center" },
  laterText: { color: T.muted, fontWeight: "700", fontSize: 13.5 },
  foot: { color: T.muted, fontSize: 11, textAlign: "center", opacity: 0.8 },
});
