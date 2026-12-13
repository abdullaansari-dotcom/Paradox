// Proof panel: the measured numbers (GET /bench) with a button to measure again. The attack stories live on the Demo page.

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store";
import { CaseFilm, type CaseFiles } from "./CaseFilm";

interface Row { share_named: number; share_named_3d?: number; share_named_5d?: number; share_flagged: number; innocents_hit: number }
interface Summary {
  bytes_vs_other_designs: { design: string; bytes_per_reading: number; gb_per_day_1crore: number; vs_ours: number }[];
  gateway_speed: { messages_per_second: number; microseconds_per_message: number; headroom_x: number; replay_window_bytes_per_meter: number; area_meters: number; area_needs_messages_per_second: number };
  bytes_per_message?: { message: string; seal_bytes: number; total_bytes: number }[];
  collusion: (Row & { thieves: number })[];
  small_collusion?: (Row & { thieves: number })[];
  theft_size: (Row & { theft_fraction: number })[];
  false_alarms: { network: string; meter_days: number; false_alerts: number; innocents_not_trusted: number }[];
  seconds?: number;
}
interface Bench { summary: Summary; baseline: Summary | null; charts: string[]; updated?: number }
interface Step { key: string; title: string; what: string; state: "waiting" | "running" | "done" | "failed"; seconds: number | null; result: string | null }
interface Job { running: boolean; ok: boolean | null; steps: Step[]; steps_done: number; steps_total: number; seconds: number | null; log_tail: string[] }

const pct = (x?: number) => (x === undefined ? "–" : `${Math.round(x * 100)}%`);

export function Proof() {
  const open = useStore((s) => s.proofOpen);
  const setProof = useStore((s) => s.setProof);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setProof(false)}>
          <motion.article className="panel proof" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
                          onClick={(e) => e.stopPropagation()}>
            <header className="proof-head">
              <div>
                <div className="label">Measured, not claimed: every number comes from the running system</div>
                <h2 className="display">The proof</h2>
              </div>
              <button className="btn insp-close" onClick={() => setProof(false)}>✕ Close</button>
            </header>
            <CaseFileShelf />
            <Measurements />
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Two real attacks, replayed against our city: each opens as a short film (CaseFilm). */
function CaseFileShelf() {
  const [data, setData] = useState<CaseFiles | null>(null);
  const [open, setOpen] = useState<"ukraine" | "venezuela" | null>(null);
  useEffect(() => {
    fetch("/casefiles").then((r) => (r.ok ? r.json() : null)).then(setData).catch(() => {});
  }, []);
  const files = [
    { key: "ukraine" as const, date: "23 Dec 2015", place: "Western Ukraine",
      line: data ? `${data.ukraine.mass.dark} of ${data.ukraine.mass.ordered} homes dark instead of a region` : "Recording…" },
    { key: "venezuela" as const, date: "3 Jan 2026", place: "Caracas, Venezuela",
      line: data ? `${data.venezuela.new_theft_cases} false alarms in ${data.venezuela.dark_hours} dark hours, ${data.venezuela.bills_match} of ${data.venezuela.meters} bills right` : "Recording…" },
  ];
  return (
    <section className="cf-shelf">
      <h3 className="cf-shelf-h">Real attacks, replayed against our city</h3>
      <div className="cf-shelf-row">
        {files.map((f) => (
          <button key={f.key} className="cf-cover" disabled={!data} onClick={() => setOpen(f.key)}>
            <span className="cf-cover-date">{f.date}</span>
            <span className="cf-cover-place">{f.place}</span>
            <span className="cf-cover-line">{f.line}</span>
            <span className="cf-cover-go">Watch the replay</span>
          </button>
        ))}
      </div>
      {createPortal(
        <AnimatePresence>{open && data && <CaseFilm key={open} which={open} data={data} onClose={() => setOpen(null)} />}</AnimatePresence>,
        document.body)}
    </section>
  );
}

function Measurements() {
  const [bench, setBench] = useState<Bench | null>(null);
  const [err, setErr] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const poll = useRef<number | null>(null);

  const load = useCallback(() => {
    fetch("/bench").then(async (r) => (r.ok ? setBench(await r.json()) : setErr("No measurements yet. Press “Re-run measurements”.")))
      .catch(() => setErr("API not reachable."));
  }, []);

  const watch = useCallback(() => {
    if (poll.current) return;
    poll.current = window.setInterval(async () => {
      const j: Job = await fetch("/bench/status").then((r) => r.json()).catch(() => null);
      if (!j) return;
      setJob(j);
      if (!j.running) {
        if (poll.current) window.clearInterval(poll.current);
        poll.current = null;
        if (j.ok) { setErr(""); load(); }
      }
    }, 1000);
  }, [load]);

  useEffect(() => {
    load();
    fetch("/bench/status").then((r) => r.json()).then((j: Job) => { setJob(j); if (j.running) watch(); }).catch(() => {});
    return () => { if (poll.current) window.clearInterval(poll.current); };
  }, [load, watch]);

  const rerun = async () => {
    if (!window.confirm("Re-run every measurement? It takes a few minutes in the background. The city keeps running.")) return;
    const r = await fetch("/bench/run", { method: "POST" });
    setShowSteps(true);
    if (r.ok || r.status === 409) watch();
  };

  const s = bench?.summary;
  const b = bench?.baseline;
  const designs = s?.bytes_vs_other_designs ?? [];
  const maxB = Math.max(1, ...designs.map((d) => d.bytes_per_reading));
  const meterDays = s?.false_alarms.reduce((a, f) => a + f.meter_days, 0) ?? 0;
  const falseAlerts = s?.false_alarms.reduce((a, f) => a + f.false_alerts, 0) ?? 0;
  const innocents = ([] as Row[]).concat(s?.collusion ?? [], s?.theft_size ?? [], s?.small_collusion ?? []).reduce((a, r) => a + r.innocents_hit, 0)
    + (s?.false_alarms.reduce((a, f) => a + f.innocents_not_trusted, 0) ?? 0);
  const sizes = (s?.theft_size ?? []).filter((r) => r.theft_fraction >= 0.15 && r.theft_fraction <= 0.45);
  const before = (f: number) => b?.theft_size.find((r) => Math.abs(r.theft_fraction - f) < 1e-6);
  const beforeC = (n: number) => b?.collusion.find((r) => r.thieves === n);

  return (
    <>
      <div className="pf-ctl">
        <RerunButton job={job} onRun={rerun} onShow={() => setShowSteps(true)} lastSeconds={s?.seconds} />
        {!bench && !err && <span className="small dim"><span className="pf-spin sm" /> Loading the last measurements…</span>}
      </div>
      {(showSteps || job?.running) && job?.steps && <Checklist job={job} onHide={() => setShowSteps(false)} />}
      {err && <div className="mono warn">{err}</div>}
      {s && (
              <div className="proof-grid">
                <div className="pcell span2 ba">
                  <div className="label">Small thieves: before vs after multi-day tracking (Phase 6b)</div>
                  <p className="plain small-plain">A meter that hides only 20–40% looks like a normal quiet day. Before 6b the guard judged one day at a time and never named it. Now it keeps a file for 3–5 days.</p>
                  <div className="ba-table">
                    <div className="ba-h label">One thief hides</div><div className="ba-h label">Before: named in 1 day</div><div className="ba-h label">After: named in 3 days</div><div className="ba-h label">After: named in 5 days</div>
                    {sizes.map((r) => (
                      <BaRow key={r.theft_fraction} name={`${Math.round(r.theft_fraction * 100)}% of usage`} before={before(r.theft_fraction)?.share_named} d3={r.share_named_3d} d5={r.share_named_5d} />
                    ))}
                    {(s.small_collusion ?? []).filter((r) => r.thieves > 1).map((r) => (
                      <BaRow key={`c${r.thieves}`} name={`${r.thieves} thieves × 20%`} before={r.share_named} d3={r.share_named_3d} d5={r.share_named_5d} beforeNote="same run, day 1" />
                    ))}
                  </div>
                </div>
                <Big n={String(falseAlerts)} unit="false alarms" sub={`${meterDays.toLocaleString("en-IN")} honest meter-days, sun + rain${b ? ` · before 6b: ${b.false_alarms.reduce((a, f) => a + f.false_alerts, 0)}` : ""}`} tone="ok" />
                <Big n={String(innocents)} unit="innocent homes blamed" sub="in every theft and honest run, checked against the hidden truth" tone="ok" />
                <div className="pcell span2">
                  <div className="label">Big thieves colluding under one transformer (70% each)</div>
                  <div className="coll">
                    {s.collusion.map((c) => (
                      <div key={c.thieves} className="ccol">
                        <div className="cbar duo">
                          <motion.i className="was" initial={{ height: 0 }} animate={{ height: `${(beforeC(c.thieves)?.share_named ?? 0) * 100}%` }} transition={{ duration: 0.8 }} />
                          <motion.i initial={{ height: 0 }} animate={{ height: `${(c.share_named_5d ?? c.share_named) * 100}%` }} transition={{ duration: 0.8, delay: 0.2 }} />
                        </div>
                        <div className="mono">{pct(beforeC(c.thieves)?.share_named)} → {pct(c.share_named_5d)}</div>
                        <div className="label">{c.thieves} {c.thieves > 1 ? "thieves" : "thief"}</div>
                      </div>
                    ))}
                  </div>
                  <div className="mono small dim"><i className="k was" /> before, 1 day · <i className="k now" /> after, 5 days. The transformer itself is flagged in 100% of runs. Honest limit: with 10 or more thieves on one transformer, blame spreads and only some are named.</div>
                </div>
                <div className="pcell span2">
                  <div className="label">Bytes per reading, for 1 crore meters sending 96 readings a day</div>
                  {designs.map((d, i) => (
                    <div key={d.design} className="brow">
                      <span className="mono bname">{d.design}</span>
                      <span className="btrack"><motion.i initial={{ width: 0 }} animate={{ width: `${(d.bytes_per_reading / maxB) * 100}%` }}
                                                           transition={{ delay: 0.1 * i, duration: 0.8 }} className={i === 0 ? "ours" : ""} /></span>
                      <span className="mono bval">{d.bytes_per_reading} B · {d.gb_per_day_1crore} GB/day</span>
                    </div>
                  ))}
                  <div className="mono small dim">A reading is the message every meter sends 96 times a day. The rarer messages are bigger because their seal is
                    bigger: {(s.bytes_per_message ?? []).filter((m) => m.message !== "READING").sort((x, y) => x.total_bytes - y.total_bytes).map((m) => `${({ ALARM: "alarm", ACK: "acknowledgement", COMMAND: "ON/OFF command" } as Record<string, string>)[m.message] ?? m.message.toLowerCase()} ${m.total_bytes} B (${m.seal_bytes} B seal)`).join(", ")}.</div>
                </div>
                <Big n={s.gateway_speed.messages_per_second.toLocaleString("en-IN")} unit="messages checked per second" sub={`All 7 checks, on one laptop core: ${s.gateway_speed.microseconds_per_message} µs per message. Varies with how busy the CPU is.`} />
                <Big n={`${s.gateway_speed.headroom_x.toLocaleString("en-IN")}×`} unit="more capacity than needed" sub={`A ${s.gateway_speed.area_meters.toLocaleString("en-IN")}-meter area needs only ${s.gateway_speed.area_needs_messages_per_second} messages a second (96 readings a meter a day). Memory: ${s.gateway_speed.replay_window_bytes_per_meter} B per meter.`} />
              </div>
      )}
    </>
  );
}

function BaRow({ name, before, d3, d5, beforeNote }: { name: string; before?: number; d3?: number; d5?: number; beforeNote?: string }) {
  return (
    <>
      <div className="mono">{name}</div>
      <div className="mono dim">{pct(before)}{beforeNote ? <span className="small"> ({beforeNote})</span> : null}</div>
      <div className="mono"><Bar v={d3} /> {pct(d3)}</div>
      <div className="mono ok"><Bar v={d5} /> {pct(d5)}</div>
    </>
  );
}

function Bar({ v }: { v?: number }) {
  return <span className="minibar"><motion.i initial={{ width: 0 }} animate={{ width: `${(v ?? 0) * 100}%` }} transition={{ duration: 0.8 }} /></span>;
}

function RerunButton({ job, onRun, onShow, lastSeconds }: { job: Job | null; onRun: () => void; onShow: () => void; lastSeconds?: number }) {
  const mins = lastSeconds ? Math.round(lastSeconds / 60) : null;
  if (job?.running) {
    const now = job.steps.find((x) => x.state === "running");
    return (
      <button className="rerun running" onClick={onShow} title="Show every step. Measuring runs in the background; you can keep using the city.">
        <span className="dot packet" /> {now ? now.title : "Starting"}… ({job.steps_done} of {job.steps_total} done)
      </button>
    );
  }
  return (
    <button className="btn primary" onClick={onRun}
            title={`Runs every measurement again in the background${mins ? ` (last run took about ${mins} min on this laptop)` : ""}. The numbers update when it finishes.`}>
      {job?.ok === false ? "Last run failed · try again" : "Re-run measurements"}
    </button>
  );
}

function Checklist({ job, onHide }: { job: Job; onHide: () => void }) {
  const pctDone = Math.round((job.steps_done / Math.max(1, job.steps_total)) * 100);
  return (
    <section className="pcell span2 checklist">
      <div className="ck-head">
        <div>
          <div className="label">Re-running every measurement in a separate process (it writes only to bench/out/)</div>
          <b>{job.running ? `Working: ${job.steps_done} of ${job.steps_total} steps done` : job.ok ? `All ${job.steps_total} steps done` : job.ok === false ? "The run failed" : "Ready"}</b>
          <span className="mono small dim"> · {job.seconds !== null ? `${Math.round(job.seconds)} s so far` : ""}</span>
        </div>
        {!job.running && <button className="btn" onClick={onHide}>Hide steps</button>}
      </div>
      <div className="ck-bar"><motion.i animate={{ width: `${pctDone}%` }} /></div>
      <ol className="ck-list">
        {job.steps.map((st, i) => (
          <li key={st.key} className={st.state}>
            <span className="ck-icon mono">{st.state === "done" ? "✓" : st.state === "running" ? <span className="dot packet" /> : st.state === "failed" ? "✕" : i + 1}</span>
            <div className="ck-text">
              <b>{st.title}</b>
              <div className="small dim">{st.what}</div>
              {st.result && <div className="mono small ck-result">→ {st.result}</div>}
              {st.state === "running" && <div className="mono small dim">running…</div>}
            </div>
            <span className="mono small ck-sec">{st.seconds !== null ? `${st.seconds.toFixed(st.seconds < 10 ? 1 : 0)} s` : ""}</span>
          </li>
        ))}
      </ol>
      {job.log_tail.length > 0 && job.ok === false && <pre className="mono small ck-log">{job.log_tail.join("\n")}</pre>}
    </section>
  );
}

function Big({ n, unit, sub, tone }: { n: string; unit: string; sub: string; tone?: string }) {
  return (
    <div className="pcell">
      <div className={`display pbig ${tone ?? ""}`}>{n}</div>
      <div className="label">{unit}</div>
      <div className="mono small dim">{sub}</div>
    </div>
  );
}
