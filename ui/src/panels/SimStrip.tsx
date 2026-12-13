// SIMULATION-only controls, in orange, so nobody mistakes them for the product.
// "We press attack. We never press defend."

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { useStore } from "../store";
import type { Card, CardVisual, Gate, PacketView } from "../types";

export const ATTACKS: { code: string; name: string; hint: string }[] = [
  { code: "A1", name: "Eavesdrop", hint: "Listen to the radio and try to read a home's usage" },
  { code: "A2", name: "Tamper", hint: "Change one bit of a reading while it flies through the air" },
  { code: "A3", name: "Fake meter", hint: "A device we never installed pretends to be a meter" },
  { code: "A4", name: "Replay reading", hint: "Record yesterday's low reading and send it again" },
  { code: "A5", name: "Replay OFF", hint: "Record a real switch-off command and play it again later" },
  { code: "A6", name: "Mass blackout", hint: "A hacked control room tries to switch off every building" },
  { code: "A7", name: "Rigged meter", hint: "The owner rigs his own meter: valid key, but it lies about usage" },
  { code: "A8", name: "Flood", hint: "1,000 messages at once, half faking a real meter, to silence it" },
  { code: "A9", name: "Radio blackout", hint: "The radio network is dead for 2 hours" },
  { code: "A10", name: "Open cover", hint: "Open the meter box to steal the secret key" },
  { code: "CONTROL", name: "No attack", hint: "A normal rainy day: it must raise no alarm at all" },
];

const SPEEDS: { v: number; label: string }[] = [
  { v: 0.5, label: "1 s = 7 min" }, { v: 2, label: "1 s = 30 min" }, { v: 8, label: "1 s = 2 h" }, { v: 24, label: "1 s = 6 h" },
];

const DEFAULT_HINT = "Hover any button to see what it does.";

export function SimStrip() {
  const { post, runAttack, cardLoading, link, speed, paused, godView, setGodView, gateways, skipDays, skipping } = useStore();
  const [open, setOpen] = useState(false);       // folded by default: the control room stays clean for the demo
  const [hint, setHint] = useState(DEFAULT_HINT);
  const setSpeed = async (v: number) => { await post("/sim/speed", { slots_per_second: v }); useStore.setState({ speed: v }); };
  // The hint line has a FIXED height (app.css .sim-hint): the strip is pinned to the bottom, so a hint that
  // grew would push every button up, out from under the mouse → mouseleave → shrink → mouseenter… (flicker).
  // No `title` either: the browser tooltip would repeat the same text on top of the hint line.
  const h = (text: string) => ({ onMouseEnter: () => setHint(text), onMouseLeave: () => setHint(DEFAULT_HINT) });

  return (
    <div className={`simstrip ${open ? "" : "closed"}`}>
      <button className="sim-tab" onClick={() => setOpen(!open)}>
        <span className="dot sim" /> Simulation <span className="dim">(not part of the product)</span> {open ? "▾" : "▴"}
      </button>
      {open && (
        <div className="sim-body-wrap">
          <div className="sim-body">
            <div className="sim-group">
              <div className="label sim">Attack lab · press one to watch an attack and how it is stopped</div>
              <div className="attack-grid">
                {ATTACKS.map((a) => (
                  <button key={a.code} className="atk" disabled={!!cardLoading} onClick={() => runAttack(a.code)} {...h(`${a.code}: ${a.hint}. Runs on its own fresh city.`)}>
                    <span className="mono code">{a.code}</span>
                    <span className="nm">{cardLoading === a.code ? "running…" : a.name}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="sim-sep" />
            <div className="sim-group time">
              <div className="label sim">Time · city time per real second</div>
              <div className="row">
                <button className={`btn sim ${paused ? "on" : ""}`} {...h(paused ? "Start the city clock again." : "Freeze the city clock.")} onClick={async () => {
                  await post(paused ? "/sim/resume" : "/sim/pause"); useStore.setState({ paused: !paused });
                }}>{paused ? "▶ Resume" : "❚❚ Pause"}</button>
                {SPEEDS.map((s) => (
                  <button key={s.v} className={`btn sim ${speed === s.v ? "on" : ""}`} onClick={() => setSpeed(s.v)}
                          {...h(`City speed: one real second = ${s.label.split("= ")[1]} of city time.`)}>{s.label.split("= ")[1]}</button>
                ))}
              </div>
              <div className="row">
                <button className="btn sim" disabled={!!skipping} onClick={() => skipDays(1)}
                        {...h("Jump one day ahead. The guard keeps learning each home's normal life.")}>{skipping === 1 ? "Skipping…" : "Skip 1 day"}</button>
                <button className="btn sim" disabled={!!skipping} onClick={() => skipDays(5)}
                        {...h("Jump five days ahead, then see who was caught (Theft cases, top right).")}>{skipping === 5 ? "Skipping…" : "Skip 5 days"}</button>
                <button className="btn sim" {...h("Put the prepared demo city back: 7 days of history, the caught meters blocked.")} onClick={async () => {
                  await post("/sim/reset?prepared=true"); useStore.setState({ alerts: [], events: [], selected: null, cases: [] }); window.dispatchEvent(new Event("ss:overview"));
                }}>↺ Demo city</button>
              </div>
            </div>
            <div className="sim-sep" />
            <div className="sim-group world">
              <div className="label sim">World · click a building to attack it</div>
              <div className="row">
                <button className={`btn sim ${godView ? "on" : ""}`} onClick={() => setGodView(!godView)}
                        {...h("Audience only: show the hidden truth the guard cannot see (rigged meters, hooks, open covers).")}>
                  {godView ? "Hide the truth" : "Show the truth"}</button>
                <button className={`btn sim ${link?.weather === "rain" ? "on" : ""}`} {...h("Bad network / rain: messages get lost, damaged and late. A relay meter that retries or switches route can also deliver the same message twice: the gateway drops that copy quietly.")}
                        onClick={() => post("/link/weather", { weather: link?.weather === "rain" ? "perfect" : "rain" })}>☂ Bad network / rain</button>
                <button className={`btn sim ${link?.outage ? "on" : ""}`} {...h("Cut every meter's radio. Nothing is lost: totals catch up when it returns.")}
                        onClick={() => post("/link/outage", { down: !link?.outage })}>{link?.outage ? "Restore radio" : "Cut radio"}</button>
              </div>
              <div className="row">
                <span className="label sim gw-kill">Gateway off:</span>
                {gateways.map((g) => (
                  <button key={g.ward} className={`btn sim ${g.up ? "" : "on"}`} onClick={() => post(`/gateway/${g.ward}`, { up: !g.up })}
                          {...h(g.up ? `Switch off the ${g.name} gateway: only that ward goes blind, the others keep working.` : `Switch the ${g.name} gateway back on.`)}>
                    {g.up ? g.name : `↺ ${g.name}`}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="sim-hint mono">{hint}</div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- attack card: 4 beats
const BEATS = ["What the attacker tries", "What travels on the air", "How it is stopped", "Result"];

export function AttackCard() {
  const card = useStore((s) => s.card);
  const close = useStore((s) => s.closeCard);
  const [beat, setBeat] = useState(0);
  const [auto, setAuto] = useState(true);
  useEffect(() => { setBeat(0); setAuto(true); }, [card]);
  useEffect(() => {
    if (!card || !auto || beat >= 3) return;
    const id = setTimeout(() => setBeat((b) => b + 1), beat === 2 ? 3200 : 2600);
    return () => clearTimeout(id);
  }, [card, auto, beat]);
  useEffect(() => {
    if (!card) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") { setAuto(false); setBeat((b) => Math.min(3, b + 1)); }
      if (e.key === "ArrowLeft") { setAuto(false); setBeat((b) => Math.max(0, b - 1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [card]);

  return (
    <AnimatePresence>
      {card && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}>
          <motion.article className="panel card" initial={{ y: 40, opacity: 0, scale: 0.98 }} animate={{ y: 0, opacity: 1, scale: 1 }}
                          exit={{ y: 20, opacity: 0 }} transition={{ type: "spring", stiffness: 160, damping: 20 }}
                          onClick={(e) => e.stopPropagation()}>
            <header className="card-head">
              <span className="mono card-code">{card.code}</span>
              <h2 className="display">{card.title}</h2>
              <span className={`verdict ${card.stopped ? "ok" : "bad"}`}>{card.code === "CONTROL" ? (card.stopped ? "QUIET" : "NOISY") : card.stopped ? "STOPPED" : "GOT THROUGH"}</span>
            </header>
            <nav className="beats">
              {BEATS.map((b, i) => (
                <button key={b} className={`beat-tab ${i === beat ? "on" : ""} ${i < beat ? "done" : ""}`} onClick={() => { setAuto(false); setBeat(i); }}>
                  <span className="mono">{i + 1}</span> {b}
                </button>
              ))}
            </nav>
            <div className="beat-stage">
              <AnimatePresence mode="wait">
                <motion.div key={beat} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.25 }}>
                  {beat === 0 && <BeatTry card={card} />}
                  {beat === 1 && <BeatAir v={card.visual} />}
                  {beat === 2 && <BeatChecks v={card.visual} />}
                  {beat === 3 && <BeatResult card={card} />}
                </motion.div>
              </AnimatePresence>
            </div>
            <details className="eng">
              <summary className="label">Details for engineers</summary>
              <p className="mono small">{card.defence}</p>
              <div className="chips">{Object.entries(card.reasons).map(([k, v]) => <span key={k} className="chip mono">{k} <b>{v}</b></span>)}</div>
              {card.alerts.length > 0 && <div className="chips">{card.alerts.map((a, i) => <span key={i} className="chip mono warn">{a}</span>)}</div>}
              {card.notes.length > 0 && <ul className="notes mono">{card.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
              <div className="mono small dim">Stopped by: {card.stopped_by}</div>
            </details>
            <footer className="card-foot">
              <span className="mono small dim">← → to step · Esc to close</span>
              <div className="row">
                {beat > 0 && <button className="btn" onClick={() => { setAuto(false); setBeat(beat - 1); }}>← Back</button>}
                {beat < 3 ? <button className="btn primary" onClick={() => { setAuto(false); setBeat(beat + 1); }}>Next →</button>
                  : <button className="btn primary" onClick={close}>Done</button>}
              </div>
            </footer>
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const SCENE_ICON: Record<CardVisual["scene"], string> = {
  lock: "👂", packet: "✉", breaker: "⏻", theft: "🏠", flood: "≋", blackout: "📡", cover: "🔓", quiet: "☂",
};

function BeatTry({ card }: { card: Card }) {
  const v = card.visual;
  return (
    <div className="beat-try">
      <div className="big-icon">{SCENE_ICON[v.scene]}</div>
      <div>
        <div className="label sim">Attacker</div>
        <p className="plain">{v.try}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- beat 2: what travels on the air
function BeatAir({ v }: { v: CardVisual }) {
  if (v.scene === "lock" && v.packet) {
    return (
      <div className="air">
        <Bytes p={v.packet} />
        <div className="wanted-seen">
          <div className="ws want"><div className="label">What the attacker wants</div><div className="display">{v.wanted}</div></div>
          <div className="ws-arrow">→</div>
          <div className="ws seen"><div className="label">What he actually sees</div><div className="mono gib">{v.seen}</div>
            <div className="mono small dim">random-looking bytes: no usage, no pattern</div></div>
        </div>
      </div>
    );
  }
  if (v.flip && v.original && v.packet) {
    return (
      <div className="air">
        <div className="label">Before (genuine)</div><Bytes p={v.original} />
        <div className="label" style={{ marginTop: 10 }}>After the attacker flips one bit</div><Bytes p={v.packet} />
        <div className="mono small">Byte {v.flip.byte}: <b>{v.flip.before}</b> → <b className="bad">{v.flip.after}</b>. The seal at the end was made for the old bytes.</div>
      </div>
    );
  }
  if (v.packet) {
    return (
      <div className="air">
        <Bytes p={v.packet} />
        {v.token && <div className="mono small">Token on this copy: <b className="bad">#{v.token.replayed}</b> · newest token the gateway has seen: <b className="ok">#{v.token.latest}</b></div>}
        {v.steps && <Steps steps={v.steps} />}
        {v.keys && <KeySwap keys={v.keys} />}
      </div>
    );
  }
  if (v.scene === "breaker" && v.counts) return <BreakerPic v={v} />;
  if (v.scene === "theft" && v.series) return <TheftPic v={v} part="energy" />;
  if (v.scene === "flood" && v.counts) return <FloodPic v={v} />;
  if (v.scene === "blackout" && v.timeline) return <BlackoutPic v={v} />;
  if (v.counts) return <Counts counts={v.counts} />;
  return <p className="plain">{v.try}</p>;
}

const PART_TONE: Record<string, string> = { Version: "hdr", Type: "hdr", "Meter ID": "hdr", Token: "hdr", "Locked data": "lock", Seal: "seal" };

function Bytes({ p }: { p: PacketView }) {
  return (
    <div className="bytes">
      <div className="tiles">
        {p.parts.map((part) => (
          <div key={part.name} className={`part ${PART_TONE[part.name] ?? ""}`}>
            <div className="tile-row">
              {p.hex.slice(part.start, part.end).map((b, i) => (
                <motion.span key={i} className={`tile mono ${p.highlight.includes(part.start + i) ? "hl" : ""}`}
                             initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: (part.start + i) * 0.03 }}>{b}</motion.span>
              ))}
            </div>
            <div className="part-name mono">{part.name}{part.readable ? "" : part.name === "Seal" ? " · proves nobody changed it" : " · locked"}</div>
          </div>
        ))}
      </div>
      <div className="mono small dim">{p.size} bytes on the air, the real message from the simulation.</div>
    </div>
  );
}

function Steps({ steps }: { steps: NonNullable<CardVisual["steps"]> }) {
  return (
    <ol className="cmd-steps">
      {steps.map((s, i) => (
        <li key={i} className={s.state}><span className="mono">{s.state === "pass" ? "✓" : "✕"}</span> {s.label}{s.why ? <span className="mono small bad"> · meter says {s.why}</span> : null}</li>
      ))}
    </ol>
  );
}

function KeySwap({ keys }: { keys: { before: string; after: string } }) {
  return (
    <div className="keyswap">
      <div className="kbox ok"><span className="kicon">🔑</span><span className="mono">{keys.before}</span><span className="label">cover closed</span></div>
      <span className="ws-arrow">→</span>
      <div className="kbox bad"><span className="kicon">∅</span><span className="mono">{keys.after}</span><span className="label">cover opened</span></div>
    </div>
  );
}

function Counts({ counts }: { counts: NonNullable<CardVisual["counts"]> }) {
  return (
    <div className="counts">
      {counts.map((c) => (
        <div key={c.label} className="cnt"><div className={`display ${c.tone}`}>{c.value.toLocaleString("en-IN")}</div><div className="label">{c.label}</div></div>
      ))}
    </div>
  );
}

function BreakerPic({ v }: { v: CardVisual }) {
  const c = Object.fromEntries((v.counts ?? []).map((x) => [x.label, x.value]));
  const sent = c["OFF commands sent"] ?? 0, through = c["let through"] ?? 0;
  return (
    <div className="breaker-pic">
      <div className="arrows">
        {Array.from({ length: Math.min(sent, 180) }).map((_, i) => (
          <motion.i key={i} className={i < through ? "thru" : "held"} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.004 }} />
        ))}
      </div>
      <Counts counts={v.counts ?? []} />
      {v.rules && (
        <ol className="rules3">
          {v.rules.map((r, i) => (
            <li key={r.rule} className={r.hit ? "hit" : ""}>
              <span className="mono">Rule {i + 1}</span><b>{r.rule}</b><span className="small dim">{r.hit ? "✓ stopped this attack · " : ""}{r.note}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="mono small">{v.hospital_on ? "The hospital stayed ON: one operator alone can't switch it off." : ""}</div>
    </div>
  );
}

function TheftPic({ v, part }: { v: CardVisual; part: "energy" | "trust" }) {
  const pts = v.series ?? [];
  const W = 620, H = 150, pad = 26;
  const max = Math.max(0.1, ...pts.map((p) => p.sent_kwh));
  const bw = (W - pad * 2) / Math.max(1, pts.length);
  if (part === "energy") {
    return (
      <div className="theft-pic">
        <svg viewBox={`0 0 ${W} ${H + 24}`} className="chart">
          {pts.map((p, i) => {
            const x = pad + i * bw;
            const hs = (p.sent_kwh / max) * H, hr = ((p.reported_kwh + p.expected_loss_kwh) / max) * H;
            return (
              <g key={i}>
                <rect x={x + 3} y={H - hs} width={bw / 2 - 4} height={hs} className="sent" rx="2" />
                <rect x={x + bw / 2} y={H - hr} width={bw / 2 - 4} height={hr} className="rep" rx="2" />
                {hs - hr > 2 && <rect x={x + bw / 2} y={H - hs} width={bw / 2 - 4} height={hs - hr} className="gap" rx="2" />}
                <text x={x + bw / 2} y={H + 16} className="tick">h{p.hour}</text>
              </g>
            );
          })}
        </svg>
        <div className="legend mono small"><i className="k sent" /> transformer sent <i className="k rep" /> homes reported + normal loss <i className="k gap" /> missing</div>
        <div className="mono small dim">Transformer {v.transformer}, hour by hour after house #{v.thief} was rigged.</div>
      </div>
    );
  }
  const tp = pts.filter((p) => p.trust !== undefined);
  const y = (t: number) => 10 + (1 - t / 100) * (H - 20);
  const path = tp.map((p, i) => `${i ? "L" : "M"} ${pad + (i + 0.5) * ((W - pad * 2) / Math.max(1, tp.length))} ${y(p.trust as number)}`).join(" ");
  return (
    <div className="theft-pic">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart">
        <rect x={pad} y={y(40)} width={W - pad * 2} height={y(20) - y(40)} className="zone-warn" />
        <rect x={pad} y={y(20)} width={W - pad * 2} height={y(0) - y(20)} className="zone-bad" />
        <text x={W - pad} y={y(40) - 4} className="tick end">40 · suspect: inspector</text>
        <text x={W - pad} y={y(20) - 4} className="tick end">20 · quarantined</text>
        <motion.path d={path} className="trust-line" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.6 }} />
      </svg>
      <div className="mono small dim">Trust score of house #{v.thief}: drops every hour the missing energy matches its drop.</div>
    </div>
  );
}

function FloodPic({ v }: { v: CardVisual }) {
  const total = v.total ?? 1;
  return (
    <div className="flood-pic">
      <div className="display">{total.toLocaleString("en-IN")} messages in one burst</div>
      <div className="flood-bars">
        {(v.counts ?? []).map((c) => (
          <div key={c.label} className="fb"><span className="mono small">{c.label}</span>
            <span className="fbt"><motion.i initial={{ width: 0 }} animate={{ width: `${(c.value / total) * 100}%` }} transition={{ duration: 0.9 }} /></span>
            <span className="mono">{c.value}</span></div>
        ))}
      </div>
    </div>
  );
}

function BlackoutPic({ v }: { v: CardVisual }) {
  return (
    <div className="blackout-pic">
      <div className="bo-strip">
        {(v.timeline ?? []).map((t) => {
          const blind = (t.statuses.UNCERTAIN ?? 0) + (t.statuses.INCOMPLETE ?? 0);
          return <div key={t.hour} className={`bo-h ${blind ? "blind" : "ok"}`}><span className="mono">h{t.hour}</span><span className="label">{blind ? "blind: skipped" : "checked"}</span></div>;
        })}
      </div>
      <div className="mono small">Late command: <b className="ok">{v.late_command}</b> · Bill matches the meter: <b className={v.bill_matches ? "ok" : "bad"}>{v.bill_matches ? "yes" : "no"}</b></div>
    </div>
  );
}

// ---------------------------------------------------------------- beat 3: the guard's checks
function BeatChecks({ v }: { v: CardVisual }) {
  const [lit, setLit] = useState(0);
  const gates = v.gates;
  useEffect(() => {
    if (!gates) return;
    setLit(0);
    const id = setInterval(() => setLit((n) => (n >= gates.length ? n : n + 1)), 280);
    return () => clearInterval(id);
  }, [gates]);
  return (
    <div className="checks">
      {gates ? (
        <div className="gates">
          {gates.map((g: Gate, i) => (
            <div key={g.n} className={`gate ${i < lit ? g.state : "wait"}`}>
              <span className="gn mono">{g.n}</span>
              <span className="gname">{g.name}</span>
              <span className="gmark mono">{i < lit ? (g.state === "pass" ? "✓" : g.state === "stop" ? "✕ STOP" : "—") : ""}</span>
              {g.stopped ? <span className="mono small">{g.stopped} stopped</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {v.scene === "theft" && <TheftPic v={v} part="trust" />}
      <div className={`stopper ${gates?.every((g) => g.state === "pass") && v.scene !== "flood" ? "after" : ""}`}>
        <div className="label">{gates?.every((g) => g.state === "pass") && v.scene !== "flood" ? "All 7 checks passed. Then:" : "Stopped by"}</div>
        <div className="display stop-label">{v.stop_label}</div>
        <p className="plain">{v.stop_reason}</p>
      </div>
    </div>
  );
}

function BeatResult({ card }: { card: Card }) {
  const v = card.visual;
  return (
    <div className="result">
      <div className={`result-badge ${card.stopped ? "ok" : "bad"}`}>{card.code === "CONTROL" ? (card.stopped ? "QUIET" : "NOISY") : card.stopped ? "STOPPED" : "GOT THROUGH"}</div>
      <p className="plain big-plain">{v.result}</p>
      <div className="res-meta">
        <div><div className="label">Time to stop</div><div className="display">{card.time_to_stop}</div></div>
        <div><div className="label">Alerts for a human</div><div className="display">{card.alerts.length}</div></div>
      </div>
    </div>
  );
}
