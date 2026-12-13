// The control room: what a power company's operator would really use.
// Left: live numbers, trust, transformer witness, command centre.  Right: alerts + logbook.
// Everything SIMULATION-only lives in SimStrip (orange), never here.

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { alertTone, alertWords, CRITICAL_ALERTS, meterName, useStore, who } from "../store";
import { CasesPanel } from "./Cases";
import type { EventRow, Meter } from "../types";

// ---------------------------------------------------------------- top bar
export function TopBar() {
  const { connected, day, clock, mode, setMode, setProof, setDemo, setFinal, setEmergency, setWhatsNew, setV3, v3Open, paused } = useStore();
  return (
    <header className="topbar">
      <div className="brand">
        <ShieldMark />
        <div>
          <div className="display brand-name">SilentShield<span className="v5-badge">v5</span></div>
          <div className="label">Team PARADOX, for PS4: Protecting the City's Data</div>
        </div>
      </div>
      <nav className="modes">
        {(["story", "control"] as const).map((m) => (
          <button key={m} className={`mode ${mode === m && !v3Open ? "active" : ""}`} onClick={() => { setV3(false); setMode(m); }}>
            {m === "story" ? "01 Story" : "02 Control room"}
          </button>
        ))}
        <button className="mode" onClick={() => setDemo(true)}>03 Demo</button>
        <button className="mode" onClick={() => setProof(true)}>04 Proof</button>
        <button className="mode" onClick={() => setFinal(true)}>05 Final</button>
        <button className="mode v5" onClick={() => setWhatsNew(true)} title="The four upgrades in v5, with live numbers">✦ What's new</button>
        <button className={`mode ${v3Open ? "active" : ""}`} onClick={() => setV3(true)} title="Low-Power IoT Secure Telemetry V3: 3D Visualizations & Implementation Tests">06 V3 Lab</button>
        <button className="mode emergency" onClick={() => setEmergency(true)} title="National emergency: needs the President's, Prime Minister's and Home Minister's keys">🚨 Emergency</button>
      </nav>
      <div className="clock">
        <div className="label">Simulated Bengaluru</div>
        <div className="mono clock-time">Day {day}, {clock}{paused ? " (paused)" : ""}</div>
        <div className={`conn ${connected ? "ok" : "bad"}`}><span className="dot" /> {connected ? "Live" : "Reconnecting…"}</div>
      </div>
    </header>
  );
}

export function ShieldMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <path d="M16 2.5 4.5 7v8.2c0 7.1 4.8 12.4 11.5 14.3 6.7-1.9 11.5-7.2 11.5-14.3V7L16 2.5Z"
            stroke="url(#g)" strokeWidth="1.6" />
      <path d="M10.5 16.2 14.4 20l7.1-8" stroke="#5ce1ff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <defs><linearGradient id="g" x1="4" y1="2" x2="28" y2="30"><stop stopColor="#e9f4ff" /><stop offset="1" stopColor="#5ce1ff" /></linearGradient></defs>
    </svg>
  );
}

// ---------------------------------------------------------------- left rail
export function LeftRail() {
  return (
    <aside className="rail left">
      <Counters />
      <CaughtPanel />
      <GatewaysPanel />
      <CommandCenter />
    </aside>
  );
}

function useCount(target: number) {
  // numbers roll up smoothly instead of jumping
  const [v, setV] = useState(target);
  const raf = useRef(0);
  useEffect(() => {
    const start = v, t0 = performance.now();
    cancelAnimationFrame(raf.current);
    const step = () => {
      const u = Math.min(1, (performance.now() - t0) / 450);
      setV(Math.round(start + (target - start) * (1 - Math.pow(1 - u, 3))));
      if (u < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  return v;
}

function Counters() {
  const totals = useStore((s) => s.totals);
  const alerts = useStore((s) => s.alerts.length);
  const accepted = totals.ACCEPTED ?? 0;
  const last = useStore((s) => s.lastVerdicts);
  const rejected = sumRejected(totals);
  const rejectingNow = sumRejected(last);
  const replays = (totals.DUPLICATE ?? 0) + (totals.TOO_OLD ?? 0);
  return (
    <section className="panel">
      <div className="panel-head"><span className="label">At the gateways</span><span className="label packet">A reading is 16 B; a command up to 32 B</span></div>
      <div className="panel-body counters">
        <Stat label="Verified" value={useCount(accepted)} tone="ok"
              sub={(last.OFF_REPORT ?? 0) > 0 ? `${last.OFF_REPORT} switched-off meters report "still off" (not counted)` : undefined}
              subTone="dim" />
        <Stat label="Rejected" value={useCount(rejected)} tone="bad"
              sub={rejectingNow ? `+${rejectingNow} every 15 min` : "not rising"} subTone={rejectingNow ? "bad" : "ok"} />
        <Stat label="Replays / dupes" value={useCount(replays)} />
        <Stat label="Alerts" value={useCount(alerts)} tone={alerts ? "warn" : undefined} />
      </div>
    </section>
  );
}

/** Everything the guard refused. Not counted: accepted, unheard (gateway down), our own commands, and
 *  DISCONNECTED (a blocked meter we switched off: its leftover messages are ignored, not an attack). */
function sumRejected(v: Record<string, number>) {
  return Object.entries(v).filter(([k]) => k !== "ACCEPTED" && k !== "NO_GATEWAY" && k !== "DISCONNECTED" && k !== "OFF_REPORT" && !k.startsWith("CMD_"))
    .reduce((a, [, n]) => a + n, 0);
}

function Stat({ label, value, tone, sub, subTone }: { label: string; value: number; tone?: string; sub?: string; subTone?: string }) {
  return (
    <div className="stat">
      <div className={`display stat-num ${tone ?? ""}`}>{value.toLocaleString("en-IN")}</div>
      <div className="label">{label}</div>
      {sub && <div className={`mono stat-sub ${subTone ?? ""}`}>{sub}</div>}
    </div>
  );
}

interface CaughtHome { id: number; label: string; name: string; why: string; critical: boolean; off: boolean; held: boolean; room: number; free_at: number | null }
interface Caught { now: number; homes: CaughtHome[]; off_limit: number; sent?: number[]; waiting?: number[] }

/** Blocked meters: alarm raised → inspector sent → readings refused → the operator may switch them OFF,
 *  inside the mass-blackout rules (max 3 per ward in any 10 minutes, so some wait for the next window). */
function CaughtPanel() {
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const select = useStore((s) => s.select);
  const slot = useStore((s) => s.slot);
  const [c, setC] = useState<Caught | null>(null);
  const [busy, setBusy] = useState(false);
  const [bump, setBump] = useState(0);

  useEffect(() => {
    let alive = true;
    fetch("/caught").then((r) => (r.ok ? r.json() : null)).then((d) => alive && d && setC(d)).catch(() => {});
    return () => { alive = false; };
  }, [slot, busy, bump]);
  useEffect(() => {                                   // the house pop-up blocked/unblocked one: refresh now
    const f = () => setBump((b) => b + 1);
    window.addEventListener("ss:caught", f);
    return () => window.removeEventListener("ss:caught", f);
  }, []);

  const homes = c?.homes ?? [];
  if (!homes.length) return null;
  const todo = homes.filter((h) => !h.off && !h.critical);
  const canNow = todo.filter((h) => h.room > 0 && !h.held);
  // the rules count per ward: in each ward, as many as that ward's free room
  const byWard = new Map<string, CaughtHome[]>();
  for (const h of canNow) byWard.set(h.label.split("-")[0], [...(byWard.get(h.label.split("-")[0]) ?? []), h]);
  const nowCount = [...byWard.values()].reduce((a, hs) => a + Math.min(hs.length, hs[0].room), 0);
  const waitAt = todo.map((h) => h.free_at).filter((t): t is number => t !== null);
  const opens = waitAt.length ? fmt(Math.min(...waitAt)) : null;

  const switchOff = async () => {
    setBusy(true);
    try {
      const r: Caught = await post("/caught/switch-off");
      const sent = r.sent?.length ?? 0, wait = r.waiting?.length ?? 0;
      notify(`${sent} blocked meter${sent === 1 ? "" : "s"} switched OFF.${wait ? ` ${wait} must wait: max ${r.off_limit} per ward in any 10 minutes.` : ""}`, wait ? "warn" : "ok");
      setC(r);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel caught">
      <div className="panel-head">
        <span className="label">Caught meters</span>
        <span className="label bad">{homes.length}</span>
      </div>
      <div className="panel-body">
        <div className="caught-steps mono small dim">Alarm, inspector, blocked, switched off. 👤 means blocked by hand.</div>
        <div className="caught-list">
        {homes.map((h) => (
          <button key={h.id} className="caught-row" onClick={() => select(h.id)}
                  title={h.why === "OPERATOR" ? "Blocked by the operator by hand" : `Blocked because: ${h.why}`}>
            <span className="mono">{h.label}{h.why === "OPERATOR" ? " 👤" : ""}</span>
            <span className="caught-chain">
              {h.why === "OPERATOR" ? <><i className="dim">–</i><i className="dim">–</i></> : <><i className="ok">✓</i><i className="ok">✓</i></>}
              <i className="ok">✓</i>
              <i className={h.off ? "ok" : h.held ? "warn" : "dim"}>{h.off ? "✓" : "–"}</i>
            </span>
            <span className={`mono small ${h.off ? "ok" : h.critical || h.held ? "warn" : "dim"}`}>
              {h.off ? "OFF" : h.critical ? "needs 2 officers" : h.held ? "held" : h.room > 0 ? "ready" : "waits"}
            </span>
          </button>
        ))}
        </div>
        {todo.length > 0 ? (
          <>
            <button className="btn danger caught-go" disabled={busy || nowCount === 0} onClick={switchOff}>
              {busy ? "Switching off…" : nowCount ? `⏻ Switch off ${nowCount} now` : "⏻ Waiting for the next 10-minute window"}
            </button>
            <div className="small dim">
              Rule: max {c?.off_limit ?? 3} homes OFF per ward in any 10 minutes.
              {todo.length > nowCount ? ` ${todo.length - nowCount} must wait${opens ? ` (next window ${opens} city time)` : ""}.` : ""}
            </div>
          </>
        ) : (
          <div className="small ok">All caught meters are OFF. Their leftover messages are ignored, so Rejected stops rising.</div>
        )}
      </div>
    </section>
  );
}

function GatewaysPanel() {
  const gateways = useStore((s) => s.gateways);
  const down = gateways.filter((g) => !g.up).length;
  if (!down) return null;                        // only shown when a ward gateway is offline
  return (
    <section className={`panel ${down ? "alarm" : ""}`}>
      <div className="panel-head">
        <span className="label">Ward gateways</span>
        <span className={`label ${down ? "bad" : "ok"}`}>{down ? `${down} OFFLINE` : `${gateways.length} ONLINE`}</span>
      </div>
      <div className="panel-body gws">
        {gateways.map((g) => (
          <div key={g.ward} className={`gw ${g.up ? "" : "down"}`}>
            <span className={`dot ${g.up ? "ok" : "bad"}`} />
            <span className="gw-name">{g.name}</span>
            <span className="mono small dim">{g.devices} meters</span>
            <span className={`mono small ${g.breaker_tripped ? "bad" : g.quarantined ? "warn" : "dim"}`}>
              {!g.up ? "offline" : g.breaker_tripped ? "breaker" : g.quarantined ? `${g.quarantined} quar.` : "ok"}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function CommandCenter() {
  const breaker = useStore((s) => s.breaker);
  const commands = useStore((s) => s.commands);
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const waiting = commands?.waiting ?? [];
  if (!breaker || !(breaker.tripped || waiting.length)) return <SecondKeyBanner />;   // quiet unless something waits
  return (
    <>
    <SecondKeyBanner />
    <section className={`panel ${breaker.tripped ? "alarm" : ""}`}>
      <div className="panel-head">
        <span className="label">Command centre</span>
        <span className={`label ${breaker.tripped ? "bad" : "ok"}`}>{breaker.tripped ? "BREAKER TRIPPED" : "BREAKER ARMED"}</span>
      </div>
      <div className="panel-body">
        <div className="mono small dim">At most {breaker.off_limit} switched off per 10 minutes; back on in batches of {breaker.on_batch}</div>
        {breaker.tripped && (
          <div className="held">
            <div><b className="display bad">{breaker.held}</b> <span className="mono">OFF commands held</span></div>
            <button className="btn danger" onClick={async () => {
              const r = await post("/breaker/release");
              notify(`Supervisor released ${r.released} held commands`, "warn");
            }}>Supervisor release</button>
          </div>
        )}
        {waiting.length > 0 && (
          <div className="mono small">Waiting for ACK: {waiting.map((w) => `#${w.device_id} ${w.action} (try ${w.tries})`).join(" · ")}</div>
        )}
      </div>
    </section>
    </>
  );
}

/** A critical OFF waits for a second, different operator. The server holds the city clock meanwhile. */
function SecondKeyBanner() {
  const wait = useStore((s) => s.secondKeyWait);
  const hold = useStore((s) => s.holdSeconds);
  const select = useStore((s) => s.select);
  if (!wait.length) return null;
  return (
    <section className="panel alarm secondkey">
      <div className="panel-body" style={{ paddingTop: 12 }}>
        <div className="label warn">Waiting for a second officer (city clock paused)</div>
        {wait.map((w) => (
          <div key={w.device_id} className="sk-row">
            <span>Switching off <b>{w.name || w.label}</b> needs a second, different officer.</span>
            <button className="btn primary" onClick={() => select(w.device_id)}>Open to approve</button>
          </div>
        ))}
        <div className="mono small dim">The city clock waits up to {hold} s for the second approval (in real life: 10 minutes).</div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- right rail
export function RightRail() {
  return (
    <aside className="rail right">
      <CasesPanel />
      <AlertsPanel />
      <EventLog />
    </aside>
  );
}

function AlertsPanel() {
  const alerts = useStore((s) => s.alerts);
  const select = useStore((s) => s.select);
  return (
    <section className="panel alerts">
      <div className="panel-head"><span className="label">Alerts</span><span className="label">{alerts.length}</span></div>
      <div className="panel-body scroll alert-list">
        {alerts.length === 0 && <div className="mono dim small">All quiet. Single glitches are healed silently; only patterns raise alerts.</div>}
        <AnimatePresence initial={false}>
          {[...alerts.filter((a) => CRITICAL_ALERTS.has(a.kind)).slice(0, 3),
            ...alerts.filter((a) => !CRITICAL_ALERTS.has(a.kind))].slice(0, 30).map((a) => {
            const w = alertWords(a);
            return (
              <motion.button key={a.id} layout initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }}
                             className={`alert ${alertTone(a.kind)}`} onClick={() => a.device_id !== null && select(a.device_id)}
                             title={a.detail}>
                <span className="aicon">{w.icon}</span>
                <span className="txt">
                  {CRITICAL_ALERTS.has(a.kind) && <span className="top-tag">Top priority</span>}
                  <b>{a.device_id !== null ? who(a.device_id) : "City"}</b> · {w.text}
                  {w.action && <span className="todo">→ {w.action}</span>}
                </span>
                <span className="mono at">{fmtDay(a.t)}</span>
              </motion.button>
            );
          })}
        </AnimatePresence>
      </div>
    </section>
  );
}

const QUIET = new Set(["ACCEPTED"]);

function EventLog() {
  const events = useStore((s) => s.events);
  const [onlyBad, setOnlyBad] = useState(false);
  const rows = useMemo(() => (onlyBad ? events.filter((e) => !QUIET.has(e.reason)) : events).slice(0, 80), [events, onlyBad]);
  return (
    <section className="panel grow">
      <div className="panel-head">
        <span className="label">Logbook</span>
        <button className={`btn tiny ${onlyBad ? "on" : ""}`} onClick={() => setOnlyBad(!onlyBad)}>{onlyBad ? "Rejections" : "All"}</button>
      </div>
      <div className="panel-body scroll log mono">
        {rows.map((e) => <LogRow key={e.id} e={e} />)}
      </div>
    </section>
  );
}

function LogRow({ e }: { e: EventRow }) {
  const tone = e.accepted ? "ok" : e.msg_class === "WITNESS" ? "warn" : "bad";
  return (
    <div className="lrow">
      <span className="dim">{fmt(e.t)}</span>
      <span className="dev">{e.device_id ?? "—"}</span>
      <span className="cls dim">{(e.msg_class ?? "").slice(0, 7)}</span>
      <span className={`rsn ${tone}`}>{e.reason}</span>
    </div>
  );
}

export function fmtDay(t: number) {
  return `D${Math.floor(t / 1440) + 1} ${fmt(t)}`;
}

export function fmt(t: number) {
  const m = Math.floor(t) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- inspector (click a building)
export function Inspector() {
  const selected = useStore((s) => s.selected);
  const meter = useStore((s) => (selected !== null ? s.meters[selected] : undefined));
  const slot = useStore((s) => s.slot);
  const select = useStore((s) => s.select);
  const [history, setHistory] = useState<EventRow[]>([]);

  useEffect(() => {
    if (selected === null) return;
    fetch(`/events?device=${selected}&limit=6`).then((r) => r.json()).then(setHistory).catch(() => {});
  }, [selected, slot]);

  return (
    <AnimatePresence>
      {meter && (
        <motion.section key="insp" className="panel inspector" initial={{ opacity: 0, y: 30 }}
                        animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 30 }}>
          <div className="panel-head">
            <span className="label">{meter.role === "house" ? `Meter ${meter.label} (#${meter.id})` : `Transformer ${meter.label}`}</span>
            <button className="btn insp-close" title="Close (or press Esc)" aria-label="Close"
                    onClick={() => { select(null); window.dispatchEvent(new Event("ss:overview")); }}>✕ Close</button>
          </div>
          <div className="panel-body">
            <div className="display insp-name">{meterName(meter)}</div>
            {meter.role === "house" ? <HouseFacts m={meter} /> : <TransformerFacts m={meter} />}
            <div className="hair" />
            <div className="label">Latest decisions</div>
            <div className="mono log mini">
              {history.slice().reverse().map((e) => <LogRow key={e.id} e={e} />)}
            </div>
            <div className="hair" />
            {meter.role === "house" ? <HouseActions m={meter} /> : <TransformerActions m={meter} />}
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function HouseFacts({ m }: { m: Meter }) {
  const trust = m.trust ?? 100;
  const tone = m.status === "QUARANTINED" ? "bad" : m.status === "SUSPECT" ? "warn" : "ok";
  return (
    <div className="facts">
      <div className="gauge">
        <div className="gauge-track"><div className={`gauge-fill ${tone}`} style={{ width: `${trust}%` }} /></div>
        <div className="mono"><b className={tone}>{trust.toFixed(0)}</b>/100 trust, <span className={tone}>{m.status}</span>
          {m.quarantine_reason ? ` (${m.quarantine_reason})` : ""}</div>
      </div>
      <div className="mono kv"><span className="dim">Relay</span><span className={m.relay_on ? "ok" : "bad"}>{m.relay_on ? "ON" : "OFF"}</span></div>
      <div className="mono kv"><span className="dim">Verified total</span><span>{m.total_wh !== null ? `${(m.total_wh / 1000).toFixed(2)} kWh` : "—"}</span></div>
      <div className="mono kv"><span className="dim">Kind</span><span>{m.kind.replace("_", " ")}{m.critical ? ", critical building" : ""}</span></div>
    </div>
  );
}

function TransformerFacts({ m }: { m: Meter }) {
  const r = useStore((s) => s.transformers[m.id]?.last_hour);
  return (
    <div className="facts">
      <div className="mono kv"><span className="dim">Line status</span><span className={m.status === "OK" ? "ok" : "bad"}>{m.status}</span></div>
      {r ? (
        <>
          <div className="mono kv"><span className="dim">Hour {r.hour} verdict</span><span>{r.status}</span></div>
          <div className="mono kv"><span className="dim">Sent / reported</span><span>{r.sent_kwh.toFixed(2)} / {r.houses_kwh.toFixed(2)} kWh</span></div>
          <div className="mono kv"><span className="dim">Expected loss</span><span>{r.expected_loss_kwh.toFixed(2)} kWh</span></div>
          <div className="mono kv"><span className="dim">Missing</span><span className={r.excess_kwh > 0.05 ? "bad" : ""}>{r.excess_kwh.toFixed(2)} kWh</span></div>
          {r.blamed.length > 0 && <div className="mono kv"><span className="dim">Blamed</span><span className="bad">{r.blamed.map((b) => `#${b.house} (${Math.round(b.share * 100)}%)`).join(", ")}</span></div>}
        </>
      ) : <div className="mono dim small">First hourly verdict after the first full hour.</div>}
    </div>
  );
}

function HouseActions({ m }: { m: Meter }) {
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const result = useStore((s) => s.commands?.results[String(m.id)]);
  const send = async (action: "ON" | "OFF", approver = 1, confirm = false) => {
    const r = await post("/command", { device_id: m.id, action, approver, confirm });
    const tone = r.status === "DONE" ? "ok" : r.status === "HELD" ? "bad" : "warn";
    notify(`#${m.id} ${action}: ${r.gate === "SEND" ? r.status : r.gate}`, tone);
  };
  const stealing = (m.truth.hides ?? 0) > 0;
  const blocked = m.status === "QUARANTINED";
  const cloned = m.quarantine_reason === "CLONE_DETECTED";
  const changeKey = async () => {
    const r = await post(`/keys/change/${m.id}`).catch(() => null);       // refusal already shown
    if (!r) return;
    window.dispatchEvent(new Event("ss:caught"));
    if (!r.issued) return notify(`${m.label}: ${r.why}`, "warn");
    notify(
      r.confirmed
        ? `${m.label}: new key confirmed by the meter (${r.old_key} → ${r.new_key}). Old key retired${r.unblocked ? ", block lifted" : ""}.`
        : `${m.label}: key change not confirmed (${r.status}). The meter keeps its old key.`,
      r.confirmed ? "ok" : "warn"
    );
  };
  const block = async (on: boolean) => {
    const r = await post(`/caught/${on ? "block" : "unblock"}/${m.id}`).catch(() => null);   // refusal already shown
    if (!r) return;
    window.dispatchEvent(new Event("ss:caught"));
    notify(on ? `${m.label} blocked: its readings are refused. Switch it OFF from "Caught meters" (max 3 per ward in 10 minutes).`
              : `${m.label} unblocked: its readings are accepted again.`, on ? "warn" : "ok");
  };
  return (
    <div className="actions">
      <div className="label">Operator</div>
      <div className="row">
        {cloned && !m.truth.cover_open ? (
          <button className="btn primary" onClick={changeKey}>🔑 Change key (the clone's copy stops working)</button>
        ) : m.critical ? (
          <span className="mono small dim">Critical building: one operator can't block it.</span>
        ) : blocked ? (
          <button className="btn" onClick={() => block(false)}>✓ Unblock (inspector found nothing)</button>
        ) : (
          <button className="btn danger" onClick={() => block(true)}>🚫 Block this meter</button>
        )}
      </div>
      <div className="row">
        <button className="btn" onClick={() => send("OFF")}>Switch OFF</button>
        <button className="btn" onClick={() => send("ON")}>Switch ON</button>
        {result === "NEEDS_SECOND_KEY" && (
          <button className="btn primary" onClick={() => send("OFF", 2, true)}>Approve as operator 2</button>
        )}
      </div>
      {result && <div className="mono small dim">Last command: <span className={result === "DONE" ? "ok" : "warn"}>{result}</span></div>}
      {!cloned && !m.truth.cover_open && (
        <div className="row"><button className="btn" onClick={changeKey} title="Send this meter a new key in a sealed command">🔑 Change key</button></div>
      )}
      {(m.key_changes ?? 0) > 0 && <div className="mono small key-note">Key changed {m.key_changes}× over the air. Older keys are retired.</div>}
      <div className="mono small dim">Done? Press ✕ Close (top right) or Esc.</div>
      <div className="label sim" style={{ marginTop: 10 }}>Simulation: play the attacker</div>
      <div className="row">
        <button className="btn sim" onClick={async () => {
          await post("/live/steal", { house_id: m.id, fraction: stealing ? 0 : 0.7 });
          notify(stealing ? `#${m.id} stopped lying` : `#${m.id} now hides 70% of its usage. Crypto will accept it. Watch the witness.`, "warn");
        }}>{stealing ? "Stop stealing" : "Rig meter (hide 70%)"}</button>
        <button className="btn sim" disabled={m.truth.cover_open} onClick={async () => {
          await post(`/live/cover/${m.id}`);
          notify(`#${m.id} cover opened: key wiped, ALARM sent`, "bad");
        }}>Open cover</button>
      </div>
    </div>
  );
}

function TransformerActions({ m }: { m: Meter }) {
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const hooked = (m.truth.hook_kw ?? 0) > 0;
  return (
    <div className="actions">
      <div className="label sim">Simulation: play the attacker</div>
      <div className="row">
        <button className="btn sim" onClick={async () => {
          await post("/live/hook", { transformer_id: m.id, kw: hooked ? 0 : 1.5 });
          notify(hooked ? `Hook removed from ${m.label}` : `Illegal 1.5 kW hook on ${m.label}: no meter sees it`, "warn");
        }}>{hooked ? "Remove hook" : "Add illegal hook (1.5 kW)"}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- toast
export function Toast() {
  const toast = useStore((s) => s.toast);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!toast) return;
    setShow(true);
    const id = setTimeout(() => setShow(false), 4200);
    return () => clearTimeout(id);
  }, [toast]);
  return (
    <AnimatePresence>
      {show && toast && (
        <motion.div key={toast.at} className={`toast ${toast.tone}`} initial={{ opacity: 0, y: -16, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -10 }}>
          <span className="dot" /> {toast.text}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
