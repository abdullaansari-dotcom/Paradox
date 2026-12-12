// Theft cases (Phase 6b): the payoff a judge is looking for.
// Transformer flagged -> homes observed for days -> suspect named -> inspector needed -> quarantined.

import { AnimatePresence, motion } from "framer-motion";
import { useStore } from "../store";
import type { CaseHouse, TheftCase } from "../types";

const STATE_WORDS: Record<CaseHouse["state"], string> = {
  OBSERVING: "Observing",
  INSPECTOR_NEEDED: "Inspector needed",
  QUARANTINED: "Quarantined",
  CLEARED: "Cleared",
};
const STATE_TONE: Record<CaseHouse["state"], string> = {
  OBSERVING: "info", INSPECTOR_NEEDED: "warn", QUARANTINED: "bad", CLEARED: "ok",
};

export function when(hour: number | null | undefined): string {
  if (hour === null || hour === undefined) return "";
  const h = hour + 1;                           // the verdict for hour N is ready at the end of it
  return `Day ${Math.floor(h / 24) + 1}, ${String(h % 24).padStart(2, "0")}:00`;
}

function steps(c: TheftCase) {
  const named = c.houses.filter((h) => h.named_hour !== null).map((h) => h.named_hour as number);
  const quar = c.houses.filter((h) => h.quarantined_hour !== null || h.state === "QUARANTINED")
    .map((h) => h.quarantined_hour ?? h.named_hour ?? c.opened_hour);
  const first = (xs: number[]) => (xs.length ? Math.min(...xs) : null);
  return [
    { k: "Transformer flagged", at: c.opened_hour, done: true, sub: `${c.label} sent more than its homes reported` },
    { k: "Homes observed", at: null, done: true, sub: `day ${Math.min(5, Math.max(1, Math.ceil(c.observed_days || 0.01)))} of 3–5 · ${c.houses.length} homes` },
    { k: "Suspect named", at: first(named), done: named.length > 0, sub: named.length ? `${named.length} home${named.length > 1 ? "s" : ""}` : "collecting evidence" },
    { k: "Inspector needed", at: first(named), done: named.length > 0, sub: named.length ? "visit the named homes" : "" },
    { k: "Quarantined", at: first(quar), done: quar.length > 0, sub: quar.length ? `${quar.length} meter${quar.length > 1 ? "s" : ""} refused` : "" },
  ];
}

export function Stepper({ c, compact = false }: { c: TheftCase; compact?: boolean }) {
  const s = steps(c);
  return (
    <ol className={`stepper ${compact ? "compact" : ""}`}>
      {s.map((st, i) => (
        <li key={st.k} className={st.done ? "done" : ""}>
          <span className="sdot">{st.done ? "✓" : i + 1}</span>
          <span className="sk">{st.k}</span>
          {!compact && <span className="ssub mono">{st.at !== null ? when(st.at) + " · " : ""}{st.sub}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Reported vs usual, one pair of bars per observed day. A thief's bar stays short every day. */
export function DailyBars({ h, height = 30 }: { h: CaseHouse; height?: number }) {
  const max = Math.max(0.01, ...h.daily.map((d) => Math.max(d.usual, d.reported)));
  return (
    <span className="dbars" style={{ height }} title="Each pair = one day. Grey: its usual. Coloured: what it reported.">
      {h.daily.map((d, i) => (
        <span key={i} className="dpair">
          <i className="u" style={{ height: `${(d.usual / max) * 100}%` }} />
          <i className={`r ${d.reported < d.usual * 0.88 ? "low" : ""}`} style={{ height: `${(d.reported / max) * 100}%` }} />
        </span>
      ))}
    </span>
  );
}

export function CasesPanel() {
  const cases = useStore((s) => s.cases);
  const open = (id: number) => useStore.setState({ caseOpen: id });
  const shown = cases.filter((c) => c.open || c.named.length > 0).slice(0, 3);
  const nOpen = cases.filter((c) => c.open).length;
  return (
    <section className={`panel cases ${nOpen ? "live" : ""}`}>
      <div className="panel-head">
        <span className="label">Theft cases</span>
        <span className={`label ${nOpen ? "warn" : "dim"}`}>{nOpen ? `${nOpen} open` : "none open"}</span>
      </div>
      <div className="panel-body">
        {shown.length === 0 && (
          <div className="mono small dim">
            When energy keeps going missing under a transformer, a case opens here and its homes are
            observed for 3–5 days. Try: rig a meter, then skip a few days.
          </div>
        )}
        {shown.map((c) => {
          const suspects = c.houses.filter((h) => h.state === "INSPECTOR_NEEDED" || h.state === "QUARANTINED");
          return (
            <button key={`${c.transformer_id}-${c.opened_hour}`} className="case-row" onClick={() => open(c.transformer_id)}>
              <div className="case-top">
                <span className="display case-name">{c.label}</span>
                <span className="mono small dim">{c.ward_name}</span>
                <span className={`mono small ${c.open ? "warn" : "ok"}`}>{c.open ? `day ${Math.max(1, Math.ceil(c.observed_days || 0.01))}` : "closed"}</span>
              </div>
              <Stepper c={c} compact />
              {suspects.slice(0, 3).map((h) => (
                <div key={h.house} className="case-house">
                  <span className="mono">{h.label}</span>
                  <span className="mono bad">−{Math.round(h.deficit * 100)}%</span>
                  <DailyBars h={h} height={16} />
                  <span className={`chip-s ${STATE_TONE[h.state]}`}>{STATE_WORDS[h.state]}</span>
                </div>
              ))}
              {suspects.length === 0 && <div className="mono small dim">Collecting evidence on {c.houses.length} homes…</div>}
              <span className="mono small packet">Open case file →</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function CaseFile() {
  const id = useStore((s) => s.caseOpen);
  const c = useStore((s) => s.cases.find((x) => x.transformer_id === id && (x.open || x.named.length)) ??
    s.cases.find((x) => x.transformer_id === id));
  const god = useStore((s) => s.godView);
  const close = () => useStore.setState({ caseOpen: null });
  const select = useStore((s) => s.select);
  const named = c?.houses.filter((h) => h.state === "INSPECTOR_NEEDED" || h.state === "QUARANTINED") ?? [];
  const rest = c?.houses.filter((h) => !named.includes(h)) ?? [];
  return (
    <AnimatePresence>
      {c && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}>
          <motion.article className="panel casefile" initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
                          onClick={(e) => e.stopPropagation()}>
            <header className="cf-head">
              <div>
                <div className="label">Theft case · {c.ward_name}</div>
                <h2 className="display">Transformer {c.label}</h2>
                <p className="cf-lede">
                  This transformer sent more energy than its homes reported. Every home on it is being
                  watched for 3–5 days: honest homes go up and down around their usual, a thief stays below.
                </p>
              </div>
              <button className="btn" onClick={close}>Close</button>
            </header>
            <Stepper c={c} />
            <div className="cf-stats">
              <div><div className="display">{c.missing_kwh.toFixed(1)} kWh</div><div className="label">missing since flagged</div></div>
              <div><div className="display">{c.observed_days.toFixed(1)} days</div><div className="label">observed</div></div>
              <div><div className="display">{named.length}</div><div className="label">named</div></div>
              <div><div className="display">{c.houses.length - named.length}</div><div className="label">not named · still watched</div></div>
            </div>
            <div className="label" style={{ marginTop: 14 }}>Named homes · reported vs usual, day by day</div>
            {named.length === 0 && <div className="mono small dim">No home stands out yet. Evidence builds up every hour.</div>}
            {named.map((h) => (
              <div key={h.house} className="cf-house">
                <div>
                  <button className="mono cf-link" onClick={() => { select(h.house); close(); }}>{h.label} · #{h.house}</button>
                  <div className="mono small dim">{h.kind.replace("_", " ")}</div>
                </div>
                <DailyBars h={h} height={44} />
                <div className="mono">
                  <div className="bad">{Math.round(h.deficit * 100)}% below usual</div>
                  <div className="small dim">below in {Math.round(h.below_share * 100)}% of {h.hours} hours</div>
                </div>
                <div className="cf-state">
                  <span className={`chip-s ${STATE_TONE[h.state]}`}>{STATE_WORDS[h.state]}</span>
                  <div className="mono small dim">{h.named_hour !== null ? `named ${when(h.named_hour)}` : ""}</div>
                  {god && <div className="mono small sim">truth: hides {Math.round(h.truth_hides * 100)}%</div>}
                </div>
              </div>
            ))}
            <details className="cf-rest">
              <summary className="label">Other homes on this transformer ({rest.length}): not named, still watched</summary>
              {rest.map((h) => (
                <div key={h.house} className="cf-house small-row">
                  <span className="mono">{h.label}</span>
                  <DailyBars h={h} height={22} />
                  <span className="mono small">{h.deficit >= 0 ? "−" : "+"}{Math.abs(Math.round(h.deficit * 100))}%</span>
                  <span className={`chip-s ${STATE_TONE[h.state]}`}>{STATE_WORDS[h.state]}</span>
                  {god && h.truth_hides > 0 && <span className="mono small sim">truth: hides {Math.round(h.truth_hides * 100)}%</span>}
                </div>
              ))}
            </details>
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function SkipSummary() {
  const sk = useStore((s) => s.skipped);
  const cases = useStore((s) => s.cases);
  const close = () => useStore.setState({ skipped: null });
  if (!sk) return null;
  const days = Math.round(sk.slots / 96);
  const d = (k: keyof typeof sk.after) => Math.max(0, sk.after[k] - sk.before[k]);
  const firstOpen = cases.find((c) => c.open || c.named.length);
  return (
    <AnimatePresence>
      <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}>
        <motion.article className="panel skipsum" initial={{ scale: 0.96, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
                        onClick={(e) => e.stopPropagation()}>
          <div className="label">While you skipped {days} day{days === 1 ? "" : "s"}</div>
          <div className="sk-grid">
            <div><div className="display warn">{d("named")}</div><div className="label">suspects named</div></div>
            <div><div className="display warn">{sk.after.suspects}</div><div className="label">inspectors needed now</div></div>
            <div><div className="display bad">{d("quarantined")}</div><div className="label">meters quarantined</div></div>
            <div><div className={`display ${sk.after.innocents_blamed ? "bad" : "ok"}`}>{sk.after.innocents_blamed}</div><div className="label">innocents blamed</div></div>
            <div><div className="display">{sk.after.open_cases}</div><div className="label">cases still open</div></div>
          </div>
          <p className="mono small dim">"Innocents blamed" is checked against the simulation's hidden truth, which the real system never sees.</p>
          <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
            {firstOpen && <button className="btn primary" onClick={() => { close(); useStore.setState({ caseOpen: firstOpen.transformer_id }); }}>Open the case file</button>}
            <button className="btn" onClick={close}>Close</button>
          </div>
        </motion.article>
      </motion.div>
    </AnimatePresence>
  );
}
