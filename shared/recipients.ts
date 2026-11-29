/**
 * Who a campaign goes to.
 *
 * Kept away from the database on purpose: deciding whether "98765 43210" is a usable mobile number needs
 * no connection, and a check that has to boot a database to run is a check that stops being run.
 *
 * Shared by the server, which is what actually counts, and available to the browser for the same answer
 * before a round trip.
 */

/** 10 digits, the shape the rest of the platform stores and matches on. */
export const normalisePhone = (v: any) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length > 10 ? d.slice(-10) : d;
};

export const validPhone = (v: any) => /^[6-9][0-9]{9}$/.test(normalisePhone(v));

export type Recipient = { name: string; phone: string };
export type Rejected = { name: string; phone: string; why: string };

/**
 * Turns rows into recipients, and says what it could not use.
 *
 * **Nothing is dropped in silence.** A spreadsheet always has rows that are not numbers — a header that
 * was not detected, a landline, an empty cell — and the person uploading needs those back with a reason
 * rather than a count that is quietly short. The same number twice is not an error, it is just once.
 */
export function parseRecipients(rows: { name?: any; phone?: any }[]): { ok: Recipient[]; bad: Rejected[] } {
  const ok: Recipient[] = [];
  const bad: Rejected[] = [];
  const seen = new Set<string>();

  for (const r of rows || []) {
    const phone = normalisePhone(r?.phone);
    const name = String(r?.name ?? "").trim().slice(0, 80);
    if (!phone) {
      bad.push({ name, phone: String(r?.phone ?? ""), why: "No number" });
      continue;
    }
    if (!validPhone(phone)) {
      bad.push({ name, phone: String(r?.phone ?? ""), why: "Not a 10-digit mobile number" });
      continue;
    }
    if (seen.has(phone)) continue;
    seen.add(phone);
    ok.push({ name, phone });
  }
  return { ok, bad };
}

/** "Name, 98765 43210" per line, or one bare number per line. */
export const parsePasted = (text: string) =>
  parseRecipients(
    String(text || "")
      .split(/[\n;]+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const bits = line.split(/[,\t]/);
        return bits.length > 1 ? { name: bits.slice(0, -1).join(" ").trim(), phone: bits[bits.length - 1] } : { name: "", phone: line };
      })
  );
