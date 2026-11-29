"use client";
import { useEffect, useState } from "react";
import { Target, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { PageHeader, Btn, Spinner, useToast } from "@/components/ui";
import { usePerm } from "@/components/Shell";
import { parseTerms, GROUP_LABEL, GROUP_HELP, WEIGHTS, MAX_FIT, type AskGroup, type BusinessAsk } from "@shared/scoring";

const GROUPS: { key: AskGroup; title: string }[] = [
  { key: "offerings", title: "What you sell" },
  { key: "accounts", title: "Businesses worth winning" },
  { key: "regions", title: "Where you serve" },
];

/**
 * Business Ask — the terms the opportunity score is measured against.
 *
 * The score used to say only how complete a lead was. That is worth knowing and it is still half the
 * number, but it cannot tell a serious enquiry from a tidy irrelevant one. Only the company knows what it
 * sells, so the company says, here, in the words a customer would actually use.
 */
export default function BusinessAskPage() {
  const [ask, setAsk] = useState<BusinessAsk | null>(null);
  const [text, setText] = useState<Record<AskGroup, string>>({ offerings: "", accounts: "", regions: "" });
  const [busy, setBusy] = useState(false);
  const [rescoring, setRescoring] = useState(false);
  const perm = usePerm("business_ask");
  const toast = useToast();

  useEffect(() => {
    api("/co/business-ask")
      .then((r) => {
        setAsk(r.ask);
        setText({ offerings: r.ask.offerings.join("\n"), accounts: r.ask.accounts.join("\n"), regions: r.ask.regions.join("\n") });
      })
      .catch(() => setAsk({ offerings: [], accounts: [], regions: [] }));
  }, []);

  const counted = GROUPS.reduce((n, g) => n + parseTerms(text[g.key]).length, 0);

  const save = async () => {
    setBusy(true);
    try {
      const r = await api("/co/business-ask", {
        method: "PUT",
        body: { ask: { offerings: parseTerms(text.offerings), accounts: parseTerms(text.accounts), regions: parseTerms(text.regions) } },
      });
      setAsk(r.ask);
      toast("ok", "Saved — leads from now on are scored against these");
    } catch (e: any) {
      toast("err", e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!ask)
    return (
      <div className="flex justify-center py-16 text-hive-700">
        <Spinner />
      </div>
    );

  return (
    <>
      <PageHeader title="Business Ask" subtitle="What you are looking for — used to score every lead, and to explain the score" />

      <div className="card mb-4 p-4 text-sm">
        <p className="flex items-center gap-2 font-bold">
          <Target className="h-4 w-4 text-hive-700" /> How the opportunity score works
        </p>
        <p className="mt-1.5 text-ink-600">
          Half of it is <b>contact quality</b> — a number, a name, an e-mail, consent, how far the lead has progressed. That half is unchanged and does not depend on anything here.
        </p>
        <p className="mt-1.5 text-ink-600">
          The other half is <b>business fit</b>: up to <b>{MAX_FIT} points</b> for matching the terms below, counted across everything the lead told you — what they said, their company, their area, and anything collected from a call such as the summary, the stated requirement and the transcript. Each term counts once however often it appears.
        </p>
        <p className="mt-1.5 text-ink-600">
          <b>Every point is explained on the lead</b>, so a score can be argued with rather than just believed. Leave this empty and scores stay exactly as they are today.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {GROUPS.map((g) => {
          const terms = parseTerms(text[g.key]);
          return (
            <div key={g.key} className="card p-4">
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <p className="font-bold">{g.title}</p>
                <span className="rounded-full bg-hive-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-hive-700">+{WEIGHTS[g.key]} each</span>
              </div>
              <p className="mb-2.5 text-xs text-ink-500">{GROUP_HELP[g.key]}</p>
              <textarea
                className="input min-h-[170px] font-mono text-[12.5px]"
                value={text[g.key]}
                disabled={!perm.update}
                placeholder={g.key === "offerings" ? "co-working space\ndriver verification\nKYC" : g.key === "accounts" ? "Acme Logistics\nSen Textiles" : "Kolkata\nSalt Lake\nWest Bengal"}
                onChange={(e) => setText({ ...text, [g.key]: e.target.value })}
              />
              <p className="mt-1 text-xs text-ink-500">
                One per line · {terms.length} {GROUP_LABEL[g.key]}
                {terms.length === 1 ? "" : "s"}
              </p>
            </div>
          );
        })}
      </div>

      {perm.update && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Btn loading={busy} onClick={save}>
            Save
          </Btn>
          <Btn
            variant="secondary"
            loading={rescoring}
            onClick={async () => {
              setRescoring(true);
              try {
                const r = await api("/co/business-ask/rescore", { method: "POST" });
                toast("ok", `${r.changed} of ${r.looked} leads re-scored${r.capped ? " (the most recent 5,000)" : ""}`);
              } catch (e: any) {
                toast("err", e.message);
              } finally {
                setRescoring(false);
              }
            }}
          >
            <RefreshCw className="h-4 w-4" /> Re-score existing leads
          </Btn>
          <p className="text-xs text-ink-500">
            {counted} term{counted === 1 ? "" : "s"} · new leads use these as soon as you save. Existing leads keep their current score until you re-score them.
          </p>
        </div>
      )}
    </>
  );
}
