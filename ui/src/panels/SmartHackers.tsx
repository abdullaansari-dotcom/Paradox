// Proof tab: three "smart hacker" stories. Each one is told the same way:
//   1. what the hacker did   2. how SilentShield catches him (with the real numbers it compares)
//   3. the result.
// While something is being calculated, the screen says so, says how long to wait and shows progress.
// Every number comes from the API (live city or a fresh simulated copy of it). Nothing is typed in by hand.

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";

// ================================================================= shared pieces

/** Fetch once per session and keep the answer, so opening a story a second time is instant. */
const cache: Record<string, Promise<unknown>> = {};
export function prefetch<T>(url: string): Promise<T> {
  if (!cache[url]) {
    cache[url] = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`${url} ${r.status}`); return r.json(); })
      .catch((e) => { delete cache[url]; throw e; });
  }
  return cache[url] as Promise<T>;
}

/** The story's answer. The API gives the RECORDED answer at once (prepared before the demo by the same code);
 *  runLive() asks for a brand-new calculation on a fresh copy of the city and shows it instead. */
function useFetched<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const [tries, setTries] = useState(0);
  const [live, setLive] = useState(false);          // a live calculation is running
  const current = useRef(url);
  current.current = url;
  useEffect(() => {
    let alive = true;
    setData(null); setErr("");
    prefetch<T>(url).then((d) => alive && setData(d)).catch(() => alive && setErr("Could not reach the API. Is the server running?"));
    return () => { alive = false; };
  }, [url, tries]);
  const runLive = async () => {
    const u = url;
    setLive(true); setErr("");
    try {
      const r = await fetch(`${u}${u.includes("?") ? "&" : "?"}live=true`);
      if (!r.ok) throw new Error(String(r.status));
      const d: T = await r.json();
      if (current.current === u) setData(d);
    } catch {
      if (current.current === u) setErr("Could not reach the API. Is the server running?");
    } finally {
      setLive(false);
    }
  };
  return { data, err, retry: () => setTries((n) => n + 1), live, runLive };
}

/** Where the numbers on screen come from: recorded (instant) or just calculated live. */
function Source({ recorded, onLive, secs }: { recorded?: string; onLive: () => void; secs: number }) {
  return (
    <div className="pf-source">
      {recorded
        ? <><span className="pf-pill">Recorded</span><span className="small dim">Calculated by this same code on {recorded}, so you don't wait.</span></>
        : <><span className="pf-pill live">Live</span><span className="small dim">Just calculated on a fresh copy of the city.</span></>}
      <button className="btn" onClick={onLive}>▶ Run it live <span className="dim">(~{secs} s)</span></button>
    </div>
  );
}

/** Seconds since `active` became true (ticks 10x a second). */
function useElapsed(active: boolean) {
  const [s, setS] = useState(0);
  useEffect(() => {
    if (!active) { setS(0); return; }
    const t0 = performance.now();
    const t = window.setInterval(() => setS((performance.now() - t0) / 1000), 100);
    return () => window.clearInterval(t);
  }, [active]);
  return s;
}

/** The big "please wait" box. Never leave the screen silent. */
export function Calculating({ title, detail, expect, progress, steps }: {
  title: string; detail?: string; expect: number; progress?: number;
  steps?: { text: string; state: "done" | "now" | "todo"; secs?: number }[];
}) {
  const el = useElapsed(true);
  const p = progress ?? Math.min(0.95, el / expect);
  return (
    <motion.div className="pf-calc" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
      <div className="pf-calc-top">
        <span className="pf-spin" />
        <div>
          <b>{title}</b>
          {detail && <div className="small dim">{detail}</div>}
        </div>
        <span className="mono pf-calc-t">{el.toFixed(1)} s <span className="dim">/ usually {expect} s or less{el > expect ? " · laptop is busy, still working" : ""}</span></span>
      </div>
      <div className="pf-bar"><motion.i animate={{ width: `${Math.round(p * 100)}%` }} transition={{ duration: 0.3 }} /></div>
      {steps && (
        <ol className="pf-calc-steps">
          {steps.map((s) => (
            <li key={s.text} className={s.state}>
              <span className="mono">{s.state === "done" ? "✓" : s.state === "now" ? <span className="pf-spin sm" /> : "·"}</span>
              <span>{s.text}{s.secs !== undefined && <span className="mono small dim"> · {s.secs.toFixed(1)} s</span>}</span>
            </li>
          ))}
        </ol>
      )}
    </motion.div>
  );
}

/** "What the hacker did" box at the top of every story. */
function Trick({ who, children }: { who: string; children: ReactNode }) {
  return (
    <div className="pf-trick">
      <div className="pf-trick-icon">🕵️</div>
      <div>
        <div className="label bad">The hacker · {who}</div>
        <div className="pf-trick-text">{children}</div>
      </div>
    </div>
  );
}

/** Numbered progress across the story: 1 Learn → 2 … */
function Track({ steps, at }: { steps: string[]; at: number }) {
  return (
    <ol className="pf-track">
      {steps.map((s, i) => (
        <li key={s} className={i < at ? "done" : i === at ? "now" : "todo"}>
          <span className="mono">{i < at ? "✓" : i + 1}</span>{s}
        </li>
      ))}
    </ol>
  );
}

/** The narrator: what is happening right now, in one plain sentence (+ optional presenter line). */
function Now({ title, children, say, notes, tone }: { title: string; children?: ReactNode; say?: string; notes: boolean; tone?: "ok" | "bad" | "warn" }) {
  return (
    <AnimatePresence mode="wait">
      <motion.div key={title} className={`pf-now ${tone ?? ""}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
        <div className="pf-now-title display">{title}</div>
        {children && <div className="pf-now-text">{children}</div>}
        {notes && say && <div className="pf-say"><span className="label">Say</span> “{say}”</div>}
      </motion.div>
    </AnimatePresence>
  );
}

function Result({ items, foot }: { items: { n: string; label: string; tone?: "ok" | "bad" }[]; foot?: ReactNode }) {
  return (
    <motion.div className="pf-result" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }}>
      <div className="label ok">Result</div>
      <div className="pf-result-row">
        {items.map((it) => (
          <div key={it.label} className="pf-result-item">
            <div className={`display pf-result-n ${it.tone ?? ""}`}>{it.n}</div>
            <div className="small">{it.label}</div>
          </div>
        ))}
      </div>
      {foot && <div className="small dim">{foot}</div>}
    </motion.div>
  );
}

const pctS = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(Math.round(v * 100))}%`;

// ================================================================= 1. slow thieves (live city)
interface DiaryDay { day: number; hours: number; sent_kwh: number; missing_kwh: number; missing_share: number; homes: Record<string, number> }
interface DemoHome { id: number; label: string; kind: string; critical: boolean; rigged: boolean; status: string; named_day: number | null; quarantined_day: number | null }
export interface Demo {
  recorded?: string; active: boolean; fraction: number | null; start_day: number | null; day: number;
  transformer: { id: number; label: string; ward_name: string };
  case: { opened_day: number; open: boolean; closed_day: number | null; observed_days: number; missing_kwh: number } | null;
  diary: DiaryDay[]; homes: DemoHome[]; caught: number; thieves: number; innocents_blamed: number;
}

const LEARN_DAYS = 3;          // honest days so the guard learns every home's usual
const FAST = 8;                // 8 slots/s = 2 city hours per real second while the story plays
const NORMAL = 2;              // the control room's normal speed
const WATCH_DAYS = 4;          // the story ends this many days after the theft starts
const NAME_GAP = 0.12;         // tracker.py NAME_MIN_DEFICIT: named only if at least 12% below usual

type Prep = { i: number; secs: number[] } | null;
const prepSteps = (homes: number) => ["Restart the city (fresh copy)", ...Array.from({ length: LEARN_DAYS }, (_, i) => `Guard learns every home's usual: day ${i + 1} of ${LEARN_DAYS}`),
  homes === 1 ? "Hacker makes 1 meter report 20% less" : `Hacker rigs ${homes} meters to hide 20%`];

export function SlowThieves({ notes }: { notes: boolean }) {
  return (
    <LiveThieves notes={notes} homes={5} trick={
      <Trick who="5 houses on one street">
        Five families on one street rigged their meters to report <b>20% less</b> than they really use. Each meter still has its
        real key, so every message looks perfect. And honest homes also use 20% less on some days, so <b>one day proves nothing</b>.
      </Trick>
    } />
  );
}

/** A theft story on the LIVE city: `homes` meters on one street report 20% less. Used by Hacker 1 (5 homes) and Hacker 3 (1 home). */
export function LiveThieves({ notes, homes, trick }: { notes: boolean; homes: number; trick?: ReactNode }) {
  const PREP_STEPS = prepSteps(homes);
  const one = homes === 1;
  const watchDays = one ? 5 : WATCH_DAYS;          // bench: a lone 20% thief is named in 100% of runs within 5 days
  const post = useStore((s) => s.post);
  const [demo, setDemo] = useState<Demo | null>(null);
  const [prep, setPrep] = useState<Prep>(null);
  const [jump, setJump] = useState<{ day: number; of: number } | null>(null);
  const [mine, setMine] = useState(false);         // started from this screen (so old runs don't look "live")
  const [rec, setRec] = useState<Demo | null>(null);  // the recorded run, shown at once until "Run it live"
  useEffect(() => { prefetch<Demo>(`/demo/recorded/thieves?homes=${homes}`).then(setRec).catch(() => {}); }, [homes]);

  const refresh = useCallback(async () => {
    const d: Demo | null = await fetch("/demo/slow-thieves").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (d) setDemo(d);
    return d;
  }, []);
  useEffect(() => {
    refresh();
    const t = window.setInterval(refresh, 1000);
    return () => window.clearInterval(t);
  }, [refresh]);

  const replay = !mine && !!rec;                       // showing the recorded run
  const v: Demo | null = replay ? rec : demo;          // what the screen shows
  const sinceTheft = v?.start_day ? v.day - v.start_day : 0;
  const allRigged = v?.homes.filter((h) => h.rigged) ?? [];
  const ours = allRigged.length === homes;            // the run on the city belongs to this story (not the other one)
  const riggedHomes = ours ? allRigged : [];
  const finished = !prep && ours && !!v?.start_day && (sinceTheft >= watchDays || (riggedHomes.length > 0 && riggedHomes.every((h) => h.quarantined_day)));
  const running = mine && ours && !!demo?.active && !finished;

  // When the story is over, put the city back to its normal speed.
  const slowed = useRef(false);
  useEffect(() => {
    if (mine && finished && !slowed.current) {
      slowed.current = true;
      post("/sim/speed", { slots_per_second: NORMAL }).catch(() => {});
      useStore.setState({ speed: NORMAL });
    }
  }, [mine, finished, post]);

  const start = async () => {
    const secs: number[] = [];
    let t = performance.now();
    const tick = (i: number) => { secs.push((performance.now() - t) / 1000); t = performance.now(); setPrep({ i, secs: [...secs] }); };
    setMine(true); slowed.current = true;           // no "story over" speed change until the new run exists
    setDemo(null);
    setPrep({ i: 0, secs: [] });
    try {
      await post("/sim/pause");
      await post("/sim/reset");
      tick(1);
      for (let d = 0; d < LEARN_DAYS; d++) { await post("/sim/step?n=96"); tick(2 + d); }
      await post("/demo/slow-thieves", { homes, fraction: 0.2 });
      tick(PREP_STEPS.length);
      await post("/sim/speed", { slots_per_second: FAST });
      await post("/sim/resume");
      useStore.setState({ speed: FAST, paused: false });
      await refresh();
      slowed.current = false;
    } catch {
      setMine(false);
    } finally {
      setPrep(null);
      refresh();
    }
  };

  const jumpToEnd = async () => {
    if (!demo?.start_day) return;
    const left = Math.max(1, demo.start_day + watchDays - demo.day);
    try {
      await post("/sim/pause");
      for (let i = 0; i < left; i++) {
        setJump({ day: i + 1, of: left });
        await post("/sim/step?n=96");
        await refresh();
      }
      await post("/sim/speed", { slots_per_second: NORMAL });
      await post("/sim/resume");
      useStore.setState({ speed: NORMAL, paused: false });
    } finally {
      setJump(null);
    }
  };

  // ---- which step of the story are we in?
  const named = riggedHomes.filter((h) => h.named_day);
  const blocked = riggedHomes.filter((h) => h.quarantined_day);
  const stage = prep || !(mine || replay) || !ours || !v?.start_day ? 0 : finished ? 5 : blocked.length ? 4 : named.length ? 3 : v.case ? 2 : 1;
  const fullDays = (v?.diary ?? []).filter((d) => d.hours >= 24);
  const lastFull = fullDays[fullDays.length - 1];

  return (
    <div className="pf-story">
      {trick}

      <Track steps={["Learn every home", "Theft starts", "Street flagged", one ? "Thief named" : "Thieves named", one ? "Meter blocked" : "Meters blocked", "Result"]} at={stage} />

      {/* ---------------- controls */}
      {!prep && !jump && (
        <div className="pf-ctl">
          {replay && <span className="pf-pill">Recorded</span>}
          {(!mine || finished) && (
            <button className={`btn pf-go ${replay ? "" : "primary"}`} onClick={start}>▶ {replay ? "Run it live" : mine ? "Play again" : "Play this attack"}</button>
          )}
          {running && <button className="btn pf-go" onClick={jumpToEnd}>⏭ Jump to the result</button>}
          <span className="small dim">
            {replay ? `Calculated by this same code on ${rec!.recorded}. Run it live replaces the control room's city (about 15 s + 1 min; ↺ Demo city brings it back).`
              : !mine ? `Restarts the live city. About 15 s to prepare, then about 1 minute to watch (1 real second ≈ 2 city hours).`
              : running ? `City day ${demo!.day} · day ${sinceTheft + 1} of the theft · playing at 2 city hours per second`
              : ""}
          </span>
        </div>
      )}

      {prep && (
        <Calculating
          title="Calculating: preparing the city"
          detail={`The guard must first learn how much every home usually uses, hour by hour. We simulate ${LEARN_DAYS} honest days for that.`}
          expect={15}
          progress={prep.i / PREP_STEPS.length}
          steps={PREP_STEPS.map((t, i) => ({ text: t, state: i < prep.i ? "done" : i === prep.i ? "now" : "todo", secs: prep.secs[i] }))}
        />
      )}
      {jump && (
        <Calculating title={`Calculating: simulating day ${jump.day} of ${jump.of}`} detail="Every reading of every home, hour by hour, through the real gateway."
                     expect={jump.of * 4} progress={(jump.day - 1) / jump.of} />
      )}

      {/* ---------------- narrator */}
      {(mine || replay) && ours && v?.start_day && !prep && (
        stage === 1 ? (
          <Now notes={notes} title={`Day ${v.start_day}: the theft starts`}
               say={one ? "One meter starts reporting 20% less. Every message is valid, so no single check can see it. Watch the transformer." : "Five meters start lying. Every message is perfectly sealed, so the 7 checks can't see it. Watch the transformer."}>
            {one ? "One meter now reports 20% less." : "Five meters now report 20% less."} All messages pass every check. Nobody has noticed yet.
          </Now>
        ) : stage === 2 ? (
          <Now notes={notes} tone="warn" title={`Street flagged on day ${v.case!.opened_day}`}
               say="The transformer is the witness. It sends more energy than the homes report, so we know someone on this street is stealing, but not who.">
            The transformer measures what it sends. The homes report less than that, even after normal wire loss. Now every home on this
            street is compared with <b>its own usual</b>, every day.
          </Now>
        ) : stage === 3 ? (
          <Now notes={notes} tone="warn" title={one ? "The thief is named · inspector sent" : `${named.length} of ${homes} thieves named · inspector sent`}
               say="Honest homes go up and down. A thief stays below, day after day. That's how we tell them apart.">
            A home is named when it stays <b>at least 12% below its usual</b> and the drop is much bigger than its normal ups and
            downs. Honest homes go up one day and down the next. Thieves stay down.
          </Now>
        ) : stage === 4 ? (
          <Now notes={notes} tone="bad" title={one ? "The meter is blocked" : `${blocked.length} meters blocked`}
               say="Still below after two and a half days: we stop trusting those meters until the inspector visits.">
            Still clearly below after about 2.5 days of watching, so their readings are <b>refused</b> until the inspector visits.
          </Now>
        ) : stage === 5 ? (
          <Result
            items={[
              { n: `${v.caught} / ${homes}`, label: one ? "thief caught (named or blocked)" : "thieves caught (named or blocked)", tone: "ok" },
              { n: `${blocked.length}`, label: "meters blocked", tone: "ok" },
              { n: String(v.innocents_blamed), label: "innocent homes blamed", tone: "ok" },
              { n: named.length ? `${Math.min(...named.map((h) => h.named_day!)) - v.start_day!} d` : "–", label: "from theft to first name" },
            ]}
            foot={one ? "One meter hiding only 20%, with a valid key. Every message was valid. The transformer and day-by-day comparison still found it."
              : "Five meters hiding only 20% each. Every message they sent was valid. The transformer and day-by-day comparison still found them."}
          />
        ) : null
      )}

      {/* ---------------- the calculation */}
      {!replay && !ours && demo?.active && !prep && (
        <div className="small dim">The live city is currently running the other theft story. Press Play to start this one.</div>
      )}
      {ours && v?.start_day && !prep && (
        <div className="pf-calcs">
          <div className="pf-box">
            <div className="label">Calculation 1 · the street ({v.transformer.label}, {v.transformer.ward_name})</div>
            {lastFull ? (
              <div className="pf-sum mono">
                <div><span>Transformer sent</span><b>{lastFull.sent_kwh.toFixed(1)} kWh</b></div>
                <div><span>Homes reported + normal wire loss</span><b>{(lastFull.sent_kwh - lastFull.missing_kwh).toFixed(1)} kWh</b></div>
                <div className={lastFull.missing_share > 0.01 ? "bad" : "ok"}>
                  <span>Missing on day {lastFull.day}</span>
                  <b>{Math.max(0, lastFull.missing_kwh).toFixed(1)} kWh ({Math.max(0, lastFull.missing_share * 100).toFixed(1)}%)</b>
                </div>
                <div className="small dim pf-sum-v">
                  {lastFull.missing_share > 0.01 ? "→ Energy is disappearing on this street. Someone here is stealing." : "→ Everything adds up. No one is stealing."}
                </div>
                {blocked.length > 0 && (
                  <div className="small dim">After meters are blocked their readings are not trusted, so the street sum is not re-checked. The inspector takes over.</div>
                )}
              </div>
            ) : <div className="small dim">Waiting for the first full day…</div>}
          </div>
          <HomesGraph demo={v} />
        </div>
      )}
    </div>
  );
}

export function HomesGraph({ demo }: { demo: Demo }) {
  const W = 760, H = 300, L = 56, R = 16, T = 14, B = 34;
  const days = demo.diary.filter((d) => Object.keys(d.homes).length > 0);
  const first = days[0]?.day ?? LEARN_DAYS;
  const last = Math.max(days[days.length - 1]?.day ?? first, (demo.start_day ?? first) + WATCH_DAYS);
  const x = (d: number) => L + ((d - first) / Math.max(1, last - first)) * (W - L - R);
  const y = (v: number) => T + ((0.4 - Math.max(-0.4, Math.min(0.4, v))) / 0.8) * (H - T - B);
  const homes = demo.homes.filter((h) => days.some((d) => String(h.id) in d.homes));
  const line = (id: number) => days.filter((d) => String(id) in d.homes).map((d) => `${x(d.day)},${y(d.homes[String(id)])}`).join(" ");
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const flagged = demo.case?.opened_day;
  const valueOn = (id: number, day: number | null) => (day ? days.find((d) => d.day === day)?.homes[String(id)] : undefined);

  return (
    <div className="pf-box">
      <div className="label">Calculation 2 · every home on {demo.transformer.label}, day by day: what it reported vs its own usual</div>
      <svg className="sh-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Each home's usage compared with its own usual, per day">
        <rect x={L} y={y(-NAME_GAP)} width={W - L - R} height={y(-0.4) - y(-NAME_GAP)} className="pf-zone" />
        {[0.4, 0.2, 0, -0.2, -0.4].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 ? "zero" : "grid"} />
            <text x={L - 8} y={y(v) + 4} className="ax" textAnchor="end">{v === 0 ? "usual" : `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`}</text>
          </g>
        ))}
        <text x={W - R - 4} y={y(-0.4) - 6} className="ax pf-zone-t" textAnchor="end">suspect zone: 12% or more below usual</text>
        {ticks.map((d) => <text key={d} x={x(d)} y={H - 12} className="ax" textAnchor="middle">day {d}</text>)}
        {demo.start_day && (
          <g>
            <line x1={x(demo.start_day)} x2={x(demo.start_day)} y1={T} y2={H - B} className="mark theft" />
            <text x={x(demo.start_day) + 4} y={T + 10} className="ax theft">theft starts</text>
          </g>
        )}
        {flagged && (
          <g>
            <line x1={x(flagged)} x2={x(flagged)} y1={T} y2={H - B} className="mark flag" />
            <text x={x(flagged) + 4} y={T + 24} className="ax flag">street flagged</text>
          </g>
        )}
        {homes.filter((h) => !h.rigged).map((h) => <polyline key={h.id} points={line(h.id)} className="hl honest" />)}
        {homes.filter((h) => h.rigged).map((h) => <polyline key={h.id} points={line(h.id)} className="hl thief" />)}
        {homes.filter((h) => h.named_day).map((h) => {
          const v = valueOn(h.id, h.named_day);
          return v === undefined ? null : <text key={`n${h.id}`} x={x(h.named_day!)} y={y(v) - 6} className="pin named" textAnchor="middle">⚑</text>;
        })}
        {homes.filter((h) => h.quarantined_day).map((h) => {
          const v = valueOn(h.id, h.quarantined_day);
          return v === undefined ? null : <text key={`q${h.id}`} x={x(h.quarantined_day!)} y={y(v) + 16} className="pin quar" textAnchor="middle">⛔</text>;
        })}
      </svg>
      <div className="mono small sh-legend">
        <span><i className="lg honest" /> honest homes: go up and down</span>
        <span><i className="lg thief" /> rigged homes: stay below (truth, simulation only)</span>
        <span>⚑ named, inspector sent</span>
        <span>⛔ blocked, readings refused</span>
      </div>
      {demo.homes.some((h) => h.quarantined_day) && (
        <div className="small dim">Lines end after meters are blocked: their readings are refused, so the street is no longer balanced day by day.</div>
      )}
    </div>
  );
}

// ================================================================= 2. patient blackout (fresh copies)
interface Round { minute: number; sent: number; let_through: number; dark: number; dark_share: number }
interface Side { rounds: Round[]; alerts: { minute: number; kind: string; detail: string }[]; caught_minute: number | null; sent: number; let_through: number; dark_final: number; dark_share_final: number; hospital_on: boolean }
interface Blackout { recorded?: string; pace: string; hours: number; total_buildings: number; before: Side; after: Side; cap_share: number }

const WARDS = 3, HOMES_PER_WARD = 60;
const OLD_LIMIT = 3, HOUR_LIMIT = 6, CEILING = 12;      // per ward: 5% / 10 min, 10% / hour, 20% ever (breaker.py)
const PACES = [
  { key: "limit", label: "Fast hacker", what: "3 homes per ward every 10 minutes (exactly the old limit)" },
  { key: "slow", label: "Patient hacker", what: "1 home per ward every 10 minutes (far below the limit)" },
];

export function PatientBlackout({ notes, bare }: { notes: boolean; bare?: boolean }) {
  const [pace, setPace] = useState("limit");
  const { data, err, retry, live, runLive } = useFetched<Blackout>(`/demo/creeping-blackout?pace=${pace}`);
  const [i, setI] = useState(-1);                 // round shown (-1 = not started)
  const [playing, setPlaying] = useState(false);

  useEffect(() => { setI(-1); setPlaying(false); }, [pace, data]);
  useEffect(() => {
    if (!playing || !data) return;
    const t = window.setInterval(() => setI((n) => {
      if (n >= data.after.rounds.length - 1) { setPlaying(false); return n; }
      return n + 1;
    }), 650);
    return () => window.clearInterval(t);
  }, [playing, data]);

  const p = PACES.find((x) => x.key === pace)!;
  const rounds = data?.after.rounds ?? [];
  const r = i >= 0 ? rounds[i] : null;
  const old = i >= 0 ? data?.before.rounds[i] : null;
  const end = !!data && i >= rounds.length - 1;

  // The new rules' arithmetic, per ward (all 3 wards are attacked the same way). Shown for the hacker's latest
  // real order: near the end he has already tried every home, so later rounds carry no order at all.
  let ci = i;
  while (ci > 0 && rounds[ci].sent === 0) ci--;
  const o = ci >= 0 ? rounds[ci] : null;
  const per = o ? o.sent / WARDS : 0;
  const lastHour = o ? rounds.filter((x) => x.minute > o.minute - 60 && x.minute < o.minute).reduce((a, x) => a + x.let_through, 0) / WARDS : 0;
  const darkBefore = ci > 0 ? rounds[ci - 1].dark / WARDS : 0;
  const held = !!o && o.sent > 0 && o.let_through === 0;
  const caught = data?.after.caught_minute ?? null;

  return (
    <div className="pf-story">
      {!bare && <Trick who="inside the control room">
        A hacker breaks into the control room. He knows our old safety rule: <b>at most 3 homes per ward OFF every 10 minutes</b>.
        So he switches off exactly 3, waits 10 minutes, and does it again. Every single order looks legal.
      </Trick>}

      <div className="pf-ctl">
        {PACES.map((x) => (
          <button key={x.key} className={`btn ${pace === x.key ? "on" : ""}`} onClick={() => setPace(x.key)}>{x.label}</button>
        ))}
        <span className="small dim">{p.what}</span>
      </div>

      {(live || (!data && !err)) && <Calculating title="Calculating: running this attack twice on fresh copies of the city" detail="Once with the old rule only, once with our new rules. 4 hours of attack, every order through the real gateway." expect={8} />}
      {err && <div className="pf-err">{err} <button className="btn" onClick={retry}>Try again</button></div>}

      {data && !live && (
        <>
          <Source recorded={data.recorded} onLive={runLive} secs={8} />
          <div className="pf-ctl">
            {i < 0 || end ? (
              <button className="btn primary pf-go" onClick={() => { setI(0); setPlaying(true); }}>▶ {end ? "Play again" : "Play the 4-hour attack"}</button>
            ) : (
              <button className="btn pf-go" onClick={() => setPlaying((v) => !v)}>{playing ? "❚❚ Pause" : "▶ Continue"}</button>
            )}
            {!end && <button className="btn pf-go" onClick={() => { setPlaying(false); setI(rounds.length - 1); }}>⏭ Jump to the result</button>}
            <span className="small dim">{r ? `Minute ${r.minute} of ${data.hours * 60}` : "About 16 s. Each step = 10 minutes of attack."}</span>
          </div>

          <div className="pf-duo">
            <div className="pf-side bad">
              <div className="label">Old rule only (10-minute limit)</div>
              <div className="display pf-big bad">{Math.round((old?.dark_share ?? 0) * 100)}%</div>
              <div className="small">of the city dark</div>
              <div className="small dim">{data.before.alerts.length === 0 ? "Alerts raised: none. Every round looked allowed." : `${data.before.alerts.length} alerts`}</div>
            </div>
            <div className="pf-side ok">
              <div className="label">SilentShield (3 rules)</div>
              <div className="display pf-big ok">{Math.round((r?.dark_share ?? 0) * 100)}%</div>
              <div className="small">of the city dark</div>
              <div className="small dim">{caught !== null && r && r.minute >= caught ? `Top-priority alert at minute ${caught}` : "No alert yet"}</div>
            </div>
          </div>

          {o && (
            <div className={`pf-box pf-rules ${held ? "pf-held" : ""}`}>
              <div className="label">Calculation · minute {o.minute}{ci < i ? " (his last order: every home has been tried)" : ""} · the hacker orders {per} more home{per === 1 ? "" : "s"} OFF in every ward</div>
              <RuleRow name="10-minute rule" sum={`${per} this round`} limit={`≤ ${OLD_LIMIT}`} ok={per <= OLD_LIMIT} />
              <RuleRow name="1-hour rule (new)" sum={`${lastHour} in the last hour + ${per} = ${lastHour + per}`} limit={`≤ ${HOUR_LIMIT} (10% of ${HOMES_PER_WARD})`} ok={lastHour + per <= HOUR_LIMIT} />
              <RuleRow name="20% ceiling (new)" sum={`${darkBefore} already off + ${per} = ${darkBefore + per}`} limit={`≤ ${CEILING} (20% of ${HOMES_PER_WARD})`} ok={darkBefore + per <= CEILING} />
              <div className={`pf-verdict ${held ? "bad" : "ok"}`}>
                {held ? "✋ HELD: these OFF orders wait for a human supervisor · top-priority alert sent" : "✓ Allowed: each order is within every limit"}
              </div>
            </div>
          )}

          {r && <DarkChart data={data} upto={i} />}
          {r && (
            <div className="mono small sh-legend">
              <span><i className="lg before" /> old rule only</span>
              <span><i className="lg after" /> SilentShield</span>
              <span><i className="lg cap" /> 20% ceiling</span>
            </div>
          )}

          {end && (
            <Result
              items={[
                { n: `${Math.round(data.before.dark_share_final * 100)}%`, label: "dark with the old rule · no alert", tone: "bad" },
                { n: `${Math.round(data.after.dark_share_final * 100)}%`, label: "dark with SilentShield", tone: "ok" },
                { n: caught !== null ? `${caught} min` : "–", label: "until the alert" },
                { n: data.after.hospital_on ? "ON" : "OFF", label: "hospitals", tone: data.after.hospital_on ? "ok" : "bad" },
              ]}
              foot={pace === "limit"
                ? "The fast hacker is stopped by the 1-hour rule. Switch to “Patient hacker” to see the 20% ceiling stop someone who goes slowly."
                : "The patient hacker passes the 1-hour rule, but the 20% ceiling stops him. With the old rule he keeps going until almost every home is dark."}
            />
          )}
          {notes && r && (
            <div className="pf-say"><span className="label">Say</span> “Every single order is legal under the old rule. Our new rules look at the whole last hour and at the total, so slicing the attack into small pieces doesn't work.”</div>
          )}
        </>
      )}
    </div>
  );
}

function RuleRow({ name, sum, limit, ok }: { name: string; sum: string; limit: string; ok: boolean }) {
  return (
    <div className={`pf-rule mono ${ok ? "ok" : "bad"}`}>
      <span className="pf-rule-name">{name}</span>
      <span>{sum}</span>
      <span className="dim">{limit}</span>
      <b>{ok ? "✓ ok" : "✗ too many"}</b>
    </div>
  );
}

function DarkChart({ data, upto }: { data: Blackout; upto: number }) {
  const W = 760, H = 170, L = 44, R = 12, T = 10, B = 24;
  const end = data.hours * 60;
  const x = (m: number) => L + (m / end) * (W - L - R);
  const y = (s: number) => T + (1 - s) * (H - T - B);
  const line = (side: Side) => side.rounds.slice(0, upto + 1).map((r) => `${x(r.minute)},${y(r.dark_share)}`).join(" ");
  return (
    <svg className="sh-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Share of the city dark over time">
      {[1, 0.5, 0.2, 0].map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0.2 ? "mark cap" : "grid"} />
          <text x={L - 6} y={y(v) + 4} className="ax" textAnchor="end">{Math.round(v * 100)}%</text>
        </g>
      ))}
      {Array.from({ length: data.hours + 1 }, (_, h) => <text key={h} x={x(h * 60)} y={H - 6} className="ax" textAnchor="middle">{h} h</text>)}
      <polyline points={line(data.before)} className="bl before" />
      <polyline points={line(data.after)} className="bl after" />
    </svg>
  );
}

// ================================================================= 3. stolen key: lowering the bill
interface Lower { recorded?: string; house: { label: string }; real: { token: number; total_wh: number; verdict: string }; fake: { token: number; total_wh: number; verdict: string; verdict_text: string }; alerts: { kind: string }[] }

export function StolenKey({ notes }: { notes: boolean }) {
  return (
    <div className="pf-story">
      <Trick who="one house, with the meter's secret key">
        A hacker has stolen one meter's <b>secret key</b>. Now his messages carry a valid stamp, exactly like the real meter's.
        He wants to <b>lower the bill</b>. He has two ways to try.
      </Trick>

      <div className="pf-part">
        <div className="label">Way 1 · Send a smaller number</div>
        <SmallerNumber notes={notes} />
      </div>

      <div className="pf-part">
        <div className="label">Way 2 · Make the number grow slower</div>
        <Now notes={notes} tone="warn" title="So he keeps the total going up, just slower"
             say="So he reports 20 percent less, every reading. The number still goes up, every message is valid. That's a slow thief, and the transformer catches slow thieves.">
          He reports <b>20% less</b> every time. The total still goes up, so every message looks valid. But now this house is a
          <b> slow thief</b>, and the street's transformer still sees energy going missing. Below: how that one meter gets caught.
        </Now>
        <LiveThieves notes={notes} homes={1} />
      </div>
    </div>
  );
}

/** The hacker with a stolen key sends a SMALLER running total: the real gateway refuses it. */
export function SmallerNumber({ notes }: { notes: boolean }) {
  const { data, err, retry, live, runLive } = useFetched<Lower>("/demo/stolen-key");
  const wh = (n: number) => `${n.toLocaleString("en-IN")} Wh`;
  return (
    <>
        <Now notes={notes} title="Can he just send a smaller reading?"
             say="The meter sends a running total, like a car's odometer. It can never go backwards, so a smaller number is refused at once.">
          No. The meter never sends “what I used today”. It sends <b>the total used since the day it was installed</b>, like a
          car's odometer. That number can <b>only go up</b>. If a message says a smaller total than before, the guard refuses it
          on the spot.
        </Now>
        {(live || (!data && !err)) && <Calculating title="Calculating: the hacker sends a smaller total to the real gateway" detail="Fresh copy of the city, 30 hours of normal life first." expect={8} />}
        {err && <div className="pf-err">{err} <button className="btn" onClick={retry}>Try again</button></div>}
        {data && !live && (
          <>
            <Source recorded={data.recorded} onLive={runLive} secs={8} />
            <table className="pf-table pf-cmp mono">
              <thead><tr><th>Message</th><th>Sent by</th><th>Total so far</th><th>Guard says</th></tr></thead>
              <tbody>
                <tr><td>#{data.real.token}</td><td>Real meter</td><td>{wh(data.real.total_wh)}</td><td className="ok">✓ accepted</td></tr>
                <tr><td>#{data.fake.token}</td><td>Hacker (stolen key, valid stamp)</td><td className="bad">{wh(data.fake.total_wh)} ↓</td><td className="bad">✗ {data.fake.verdict_text}</td></tr>
              </tbody>
            </table>
            <div className={`pf-verdict ${data.fake.verdict === "TOTAL_WENT_DOWN" ? "bad" : "ok"}`}>
              {wh(data.real.total_wh)} → {wh(data.fake.total_wh)} means the total went <b>down</b>. Impossible for a real meter →
              refused{data.alerts.some((a) => a.kind === "TOTAL_WENT_DOWN") ? " + alert sent" : ""}. The stolen key did not help him.
            </div>
          </>
        )}
    </>
  );
}

// ================================================================= 4. cloning in the rain
interface Tile { token: number; total_wh: number | null; fingerprint: string }
interface CStep { actor: "meter" | "network" | "hacker"; text: string; packet: Tile | null; verdict: string | null; quarantined_after: boolean }
interface Clone { recorded?: string; house: { id: number; label: string }; steps: CStep[]; alerts: { kind: string; detail: string }[]; quarantined: boolean; clone_caught: boolean; duplicate_punished: boolean; refused_after: number }

const CLONE_STEPS = ["Rain delays the real message", "The clone sends the same number", "The real one arrives, different", "Rain can't do that: hacker → block"];

export function Cloning({ notes, bare }: { notes: boolean; bare?: boolean }) {
  const { data, err, retry, live, runLive } = useFetched<Clone>("/demo/clone?order=late");
  const [f, setF] = useState(0);

  // Gateway run (order="late"): 0 meter #N · 1 rain copy #N · 2 #N+1 delayed · 3 clone #N+1 · 4 real #N+1 arrives · 5 next real · 6 clone again
  const s = data?.steps ?? [];
  const prevTotal = s[0]?.packet?.total_wh ?? 0;
  const delayed = s[2], fake = s[3], real = s[4], nextReal = s[5], again = s[6];
  const used = (t?: CStep) => (t?.packet?.total_wh ?? 0) - prevTotal;
  const n = fake?.packet?.token;
  const house = data?.house.label ?? "";

  return (
    <div className="pf-story">
      {!bare && <Trick who={`a clone of meter ${house || "…"}`}>
        The hacker has built a <b>clone</b>: a fake device that copies one meter, including its secret key, so its stamp is valid.
        Every message has a <b>number</b>{n ? <> (…, #{n - 1}, #{n}, …)</> : null}, used only once. He waits for <b>rain</b> to delay a real message, then
        slips in his own message with <b>the same number</b>.
      </Trick>}

      {(live || (!data && !err)) && <Calculating title="Calculating: running the clone attack on a fresh copy of the city" detail="30 hours of normal life first, then the attack. Every message goes through the real gateway." expect={8} />}
      {err && <div className="pf-err">{err} <button className="btn" onClick={retry}>Try again</button></div>}

      {data && !live && (
        <>
          <Source recorded={data.recorded} onLive={runLive} secs={8} />
          <Track steps={CLONE_STEPS} at={f} />
          <div className="pf-ctl">
            <button className="btn" disabled={f === 0} onClick={() => setF(f - 1)}>◀ Back</button>
            <button className="btn primary pf-go" disabled={f >= CLONE_STEPS.length - 1} onClick={() => setF(f + 1)}>Next step ▶</button>
            <span className="small dim">Step {f + 1} of {CLONE_STEPS.length}</span>
          </div>

          <div className="pf-lane">
            <Lane who="Real meter" state={f === 0 ? "stuck" : f >= 2 ? "arrived" : "stuck"} t={delayed} prev={prevTotal} />
            <Lane who="Clone (hacker)" state={f >= 1 ? "arrived" : "idle"} t={fake} prev={prevTotal} bad />
          </div>

          {f === 0 && (
            <Now notes={notes} title={`Rain delays the real message #${n}`}
                 say="It's raining. The real meter's message is stuck on the way. The hacker was waiting for exactly this.">
              The real meter sends message <b>#{n}</b>: “{used(real)} Wh used”. It's raining, so the message is <b>stuck on the way</b>.
              The guard hasn't received #{n} yet.
            </Now>
          )}
          {f === 1 && (
            <Now notes={notes} tone="warn" title={`The clone sends its own #${n} first`}
                 say="The clone sends message number the same number, saying almost nothing was used. The stamp is valid, so for now the guard accepts it.">
              The clone sends <b>#{n}</b> too, but it says “only <b>{used(fake)} Wh</b> used”. Its stamp is valid (it has the key),
              and the guard hasn't seen #{n} before, so it <b>accepts it for now</b>. <span className="dim">(Gateway: {fake?.verdict})</span>
            </Now>
          )}
          {f === 2 && (
            <>
              <Now notes={notes} tone="bad" title={`The real #${n} arrives, and it is different`}
                   say="Now the real message arrives. Same number, but different content. Both stamps are valid.">
                The rain clears and the real #{n} arrives. The guard now has <b>two messages with number #{n}</b>, and they say
                <b> different things</b>.
              </Now>
              <Compare a={{ who: "Real meter", t: real }} b={{ who: "Clone", t: fake }} prev={prevTotal} />
            </>
          )}
          {f === 3 && (
            <>
              <Now notes={notes} tone="bad" title="Rain can't write a different message. This is a hacker."
                   say="Rain can delay a message or deliver the same message twice, but it can never write a different one. So this must be a clone. We block it.">
                Rain can <b>delay</b> a message, or deliver <b>the same message twice</b> (identical copies are simply ignored).
                Rain can <b>never</b> produce a <b>different</b> message with a valid stamp. So someone has cloned this meter →
                the guard <b>blocks the meter</b> and alerts a human. <span className="dim">(Gateway: {real?.verdict?.replace("_", " ")})</span>
              </Now>
              <div className="pf-checks">
                <Check ok={data.clone_caught} text={`Clone detected: two different #${n} messages, both with valid stamps.`} />
                <Check ok={data.alerts.some((a) => a.kind === "CLONE_DETECTED")} text="Top-priority alert sent to a human." />
                <Check ok={data.quarantined} text={`Meter ${house} blocked. Nobody can tell which one is real, so the key is not trusted any more. An inspector replaces the meter.`} />
                <Check ok={nextReal?.verdict === "QUARANTINED" && again?.verdict === "QUARANTINED"} text={`The clone's next try (#${again?.packet?.token}) is refused. So is the old meter's (#${nextReal?.packet?.token}) until it is replaced.`} />
                <Check ok={!data.duplicate_punished} text="Control test: when rain delivered an identical copy earlier, nobody was punished." />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Lane({ who, state, t, prev, bad }: { who: string; state: "idle" | "stuck" | "arrived"; t?: CStep; prev: number; bad?: boolean }) {
  const p = t?.packet;
  return (
    <div className={`pf-msg ${bad ? "bad" : ""} ${state === "arrived" ? "" : "wait"}`}>
      <div className="label">{who}</div>
      {state === "idle" && <div className="small">waiting for rain…</div>}
      {state === "stuck" && p && <div className="mono">#{p.token} · {(p.total_wh ?? 0) - prev} Wh · ☂ stuck in the rain</div>}
      {state === "arrived" && p && <div className="mono">#{p.token} · {(p.total_wh ?? 0) - prev} Wh · stamp ✓ · reached the guard</div>}
    </div>
  );
}

function Compare({ a, b, prev }: { a: { who: string; t?: CStep }; b: { who: string; t?: CStep }; prev: number }) {
  const pa = a.t?.packet, pb = b.t?.packet;
  if (!pa || !pb) return null;
  const ua = (pa.total_wh ?? 0) - prev, ub = (pb.total_wh ?? 0) - prev;
  const row = (k: string, x: ReactNode, y: ReactNode, same: boolean) => (
    <tr><td className="dim">{k}</td><td>{x}</td><td>{y}</td><td className={same ? "ok" : "bad"}>{same ? "same" : "DIFFERENT"}</td></tr>
  );
  return (
    <table className="pf-table pf-cmp mono">
      <thead><tr><th /><th>{a.who}</th><th>{b.who}</th><th /></tr></thead>
      <tbody>
        {row("Message number", `#${pa.token}`, `#${pb.token}`, pa.token === pb.token)}
        {row("Electricity used", `${ua} Wh`, `${ub} Wh`, ua === ub)}
        {row("Stamp valid?", "✓ yes", "✓ yes", true)}
      </tbody>
    </table>
  );
}

function Check({ ok, text }: { ok: boolean; text: string }) {
  return <div className={`pf-check ${ok ? "ok" : "bad"}`}><span>{ok ? "✓" : "✕"}</span>{text}</div>;
}
