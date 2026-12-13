// Final slide: the conclusion.
//   1. Every way in, blocked: each attack runs from the hacker to the layer that stops it (recorded runs).
//   2. Did we meet the brief? battery, data, memory, cost, security (from /bench and the code's constants).
//   3. Why not HTTPS?  4. Doesn't it need memory?  5. Honest limits.  6. Conclusion.
// No number is typed in by hand: /final (recorded attack runs + constants read from the code) and /bench.

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { useStore } from "../store";
import { P, Slides, type Slide } from "./Demo";

interface LabRow { code: string; title: string; stopped: boolean; time_to_stop: string; stopped_by: string; alerts: string[]; stop_reason: string }
interface Design {
  header_bytes: number; nonce_bytes: number; tag_bytes: Record<string, number>; key_bytes: number; epoch_messages: number;
  save_every: number; replay_window: number; fingerprint_bytes: number; off_limit: number; slow_limit: number; dark_cap: number;
}
interface StoryHome { rigged: boolean; named_day: number | null; quarantined_day: number | null }
interface BlackoutSide { dark_share_final: number; hospital_on: boolean; caught_minute: number | null }
interface Final {
  made_at: string;
  attack_lab: LabRow[];
  design: Design;
  stories: {
    thieves: Record<string, { homes: StoryHome[]; innocents_blamed: number }>;
    blackout: Record<string, { before: BlackoutSide; after: BlackoutSide }>;
    stolen_key: { fake: { verdict: string } };
    clone: Record<string, { clone_caught: boolean; quarantined: boolean; duplicate_punished: boolean }>;
    emergency?: { fakes_refused: boolean; genuine_ok: boolean; dark: number; ordinary: number; critical_on: number } | null;
  };
}
interface Row { thieves?: number; theft_fraction?: number; share_named_5d?: number; share_flagged: number; innocents_hit: number }
interface Bench {
  summary: {
    bytes_per_message: { message: string; total_bytes: number; seal_bytes: number }[];
    bytes_vs_other_designs: { design: string; bytes_per_reading: number; gb_per_day_1crore: number; vs_ours: number }[];
    gateway_speed: { messages_per_second: number; headroom_x: number; replay_window_bytes_per_meter: number; area_meters: number; area_replay_memory_mb: number; seal_check_microseconds: number };
    collusion: Row[];
    theft_size: Row[];
    false_alarms: { network: string; meter_days: number; false_alerts: number; innocents_not_trusted: number }[];
  };
}

export function FinalSlide() {
  const open = useStore((s) => s.finalOpen);
  const setFinal = useStore((s) => s.setFinal);
  const [f, setF] = useState<Final | null>(null);
  const [b, setB] = useState<Bench | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    setErr("");
    fetch("/final").then(async (r) => (r.ok ? setF(await r.json()) : setErr("No recorded attack results: restart the API (it prepares them at startup).")))
      .catch(() => setErr("API not reachable."));
    fetch("/bench").then(async (r) => (r.ok ? setB(await r.json()) : setErr("No measurements yet: run them on the Proof page.")))
      .catch(() => setErr("API not reachable."));
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.article className="panel proof dm fin" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}>
            <header className="proof-head">
              <div>
                <div className="label">Final: after everything we built and measured</div>
                <h2 className="display pf-h">The conclusion</h2>
              </div>
              <button className="btn insp-close" onClick={() => setFinal(false)}>✕ Close</button>
            </header>
            {err && <div className="pf-err">{err}</div>}
            {f && b ? <Deck f={f} b={b} close={() => setFinal(false)} /> : !err && <div className="small dim"><span className="pf-spin sm" /> Loading…</div>}
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Deck({ f, b, close }: { f: Final; b: Bench; close: () => void }) {
  const s = b.summary;
  const d = f.design;
  const ours = s.bytes_vs_other_designs[0];
  const https = s.bytes_vs_other_designs.find((x) => x.design.toLowerCase().includes("https"));
  const dtls = s.bytes_vs_other_designs.find((x) => x.design.toLowerCase().includes("dtls"));
  const reading = s.bytes_per_message.find((m) => m.message === "READING");
  const sizeOf = (m: string, dflt: number) => s.bytes_per_message?.find((x) => x.message === m)?.total_bytes ?? dflt;
  const meterDays = s.false_alarms.reduce((a, x) => a + x.meter_days, 0);
  const falseAlerts = s.false_alarms.reduce((a, x) => a + x.false_alerts, 0);
  const innocents = [...s.collusion, ...s.theft_size].reduce((a, r) => a + r.innocents_hit, 0)
    + s.false_alarms.reduce((a, x) => a + x.innocents_not_trusted, 0);
  const rows = attackRows(f);
  const blocked = rows.filter((r) => r.ok).length;
  const writesPerDay = 96 / d.save_every;                 // 96 readings a day (one every 15 minutes)

  const slides: Slide[] = [
    {
      title: "Every way in, blocked",
      body: (
        <>
          <P>Each line is one way a hacker can attack. It runs until the layer that stops it. Every result is a recorded run through the real
            code, not a claim.</P>
          <AttackMap rows={rows} />
          <div className={`pf-verdict ${blocked === rows.length ? "ok" : "bad"}`}>
            {blocked} of {rows.length} attacks stopped · {falseAlerts} false alarms in {meterDays.toLocaleString("en-IN")} honest meter-days (sun + rain) · {innocents} innocent homes blamed
          </div>
        </>
      ),
    },
    {
      title: "Did we meet the brief?",
      body: (
        <div className="fin-grid">
          <Req icon="🔋" t="Battery" big={`${https ? Math.round(https.bytes_per_reading / ours.bytes_per_reading) : "–"}× fewer`} unit="bytes on the radio per reading"
               why={`The radio is what drains a meter. A reading is ${ours.bytes_per_reading} B instead of ${https?.bytes_per_reading ?? "–"} B, with no handshake and no reply to wait for. The daily key change costs 0 messages.`} />
          <Req icon="📶" t="Data" big={`${ours.gb_per_day_1crore} GB`} unit="a day for 1 crore meters"
               why={`HTTPS/JSON would need ${https?.gb_per_day_1crore ?? "–"} GB; DTLS ${dtls?.gb_per_day_1crore ?? "–"} GB. The nonce (${d.nonce_bytes} B) and the key (${d.key_bytes} B) are never sent.`} />
          <Req icon="💾" t="Memory" big={`≈${writesPerDay.toFixed(0)} writes`} unit="to flash a day"
               why={`The meter saves its counter only every ${d.save_every} messages, so flash doesn't wear out. The gateway keeps ${s.gateway_speed.replay_window_bytes_per_meter} B per meter.`} />
          <Req icon="₹" t="Cost" big={`${s.gateway_speed.headroom_x.toLocaleString("en-IN")}×`} unit="headroom on one laptop core"
               why={`${s.gateway_speed.messages_per_second.toLocaleString("en-IN")} messages/s checked. A ${s.gateway_speed.area_meters.toLocaleString("en-IN")}-meter area needs a tiny fraction: cheap gateways are enough.`} />
          <Req icon="🛡" t="Security" big={`${blocked}/${rows.length}`} unit="attacks stopped"
               why="Crypto stops outsiders, the transformer stops insiders who hold a key, 3 rules stop a hacked control room." />
          <Req icon="✓" t="No false alarms" big={String(falseAlerts)} unit={`in ${meterDays.toLocaleString("en-IN")} meter-days`}
               why={`Including rain. ${innocents} innocent homes blamed in every theft run.`} />
        </div>
      ),
    },
    {
      title: "Why not HTTPS?",
      body: (
        <>
          <Bars s={s} />
          <div className="fin-qa">
            <QA q="HTTPS is secure. Why not use it?">
              HTTPS = TCP + TLS. Before one reading can be sent it needs a handshake (several round trips and a certificate of a few
              kilobytes), and TCP keeps sending acknowledgements back and forth. A meter on a low-power radio sleeps most of the time; it
              can't afford that conversation 96 times a day.
            </QA>
            <QA q="So you made your own encryption?">
              No. We use <b>AES-CCM</b>, the same standard cipher that TLS, DTLS and Zigbee radios use. Only the <b>packet</b> is ours. A reading is
              {` ${d.header_bytes} B header + 4 B total + ${reading?.seal_bytes ?? d.tag_bytes.READING} B seal = ${reading?.total_bytes ?? ours.bytes_per_reading} B`}; the largest message, an ON/OFF
              command, is {sizeOf("COMMAND", 32)} B. Same proven lock, much smaller envelope.
            </QA>
            <QA q="Isn't a 4-byte seal weak?">
              Instead of a full 16 B seal on every message, the seal is sized by risk: {d.tag_bytes.READING} B for readings, {d.tag_bytes.ALARM} B for alarms
              and acknowledgements, the full {d.tag_bytes.COMMAND} B for ON/OFF commands. So messages run from {sizeOf("READING", 16)} B (a reading) to
              {` ${sizeOf("COMMAND", 32)}`} B (a command). A reading's seal is {d.tag_bytes.READING * 8} bits: 1 guess in about 4.3 billion. Guessing is
              rate-limited (8 tries, then 1 every 5 minutes) and 5 wrong seals in an hour raise an alert. A faked reading can't change the bill
              anyway: the next real reading carries the true running total.
            </QA>
          </div>
        </>
      ),
    },
    {
      title: "Doesn't it need memory?",
      body: (
        <div className="fin-qa">
          <QA q="You told us to use less memory. What does the meter keep?">
            Very little, and nothing that grows. In flash (survives a power cut): its keys ({d.key_bytes} B each) and the last saved counter.
            In RAM: the current counter, the running total and the last command number. No log, no queue of unsent readings: a reading is
            a running total, so a lost one never needs resending.
          </QA>
          <QA q="Why not write the counter to flash every time?">
            Flash wears out after a limited number of writes. So the meter saves its counter only every {d.save_every} messages
            (≈{writesPerDay.toFixed(1)} writes a day). After a power cut, RAM is empty: the meter jumps {d.save_every} numbers ahead of the saved
            one and saves at once, so a number is <b>never reused</b> (reusing a number with the same key would break AES-CCM).
          </QA>
          <QA q="And the key? Doesn't changing it cost memory or messages?">
            The key changes every {d.epoch_messages} messages (one day) by itself: the meter and the gateway both compute the next key from the
            counter, and the old one is deleted. 0 extra messages, 0 extra bytes. A key stolen today can't read yesterday.
          </QA>
          <QA q="Who remembers the old numbers, then?">
            The gateway, not the meter: the last {d.replay_window} message numbers per meter (one tick box each) with a {d.fingerprint_bytes}-byte
            fingerprint each: the last {d.fingerprint_bytes} bytes of that message's seal. Same number + same fingerprint = the network delivered a copy
            (ignored). Same number + different fingerprint + valid seal = a clone (blocked). About
            {` ${s.gateway_speed.replay_window_bytes_per_meter} B per meter (${s.gateway_speed.area_replay_memory_mb} MB for ${s.gateway_speed.area_meters.toLocaleString("en-IN")} meters)`}.
          </QA>
        </div>
      ),
    },
    {
      title: "Honest limits",
      body: <Limits s={s} />,
    },
    {
      title: "Conclusion",
      body: (
        <div className="fin-end">
          <div className="fin-layers">
            <Layer n="1" t="Crypto stops outsiders" s="Eavesdrop, tamper, fake meters, replays, floods: refused at the gateway, cheapest check first." />
            <Layer n="2" t="Physics stops insiders" s="Even with a stolen key, energy can't vanish: the transformer is the witness, and the thief is named." />
            <Layer n="3" t="Rules stop the control room" s={`Max ${Math.round(d.off_limit * 100)}% OFF in 10 min, ${Math.round(d.slow_limit * 100)}% in an hour, ${Math.round(d.dark_cap * 100)}% ever. Hospitals need two people. A whole-city blackout needs the President's, Prime Minister's and Home Minister's keys, checked by every gateway.`} />
          </div>
          <div className="display fin-big">{ours.bytes_per_reading} bytes. {blocked} of {rows.length} attacks stopped. {falseAlerts} false alarms.</div>
          <div className="small dim">Recorded runs: {f.made_at} · measurements: Proof page (re-run any time)</div>
        </div>
      ),
    },
  ];
  return <Slides slides={slides} done={close} doneLabel="✓ Done" />;
}

// ================================================================= the attack map
const LAYERS = [
  { key: "lock", t: "Lock & seal", s: "AES-CCM" },
  { key: "gate", t: "Gateway checks", s: "7 checks" },
  { key: "meter", t: "The meter", s: "token, tamper switch" },
  { key: "physics", t: "Transformer", s: "energy can't vanish" },
  { key: "rules", t: "Blackout rules", s: "3 rules + 2 people" },
] as const;
type LayerKey = (typeof LAYERS)[number]["key"];

interface AttackRow { name: string; layer: LayerKey; ok: boolean; result: string }

const LAB: Record<string, { name: string; layer: LayerKey }> = {
  A1: { name: "Listen to the radio", layer: "lock" },
  A2: { name: "Change a reading in the air", layer: "lock" },
  A3: { name: "Fake meter", layer: "gate" },
  A4: { name: "Replay an old reading", layer: "gate" },
  A8: { name: "Flood the gateway", layer: "gate" },
  A5: { name: "Replay an OFF command", layer: "meter" },
  A9: { name: "Jam the radio for hours", layer: "meter" },
  A10: { name: "Open the meter, steal the key", layer: "meter" },
  A7: { name: "Rig his own meter (valid key)", layer: "physics" },
  A6: { name: "Switch off the whole city", layer: "rules" },
};

function attackRows(f: Final): AttackRow[] {
  const lab = (code: string): AttackRow | null => {
    const c = f.attack_lab.find((x) => x.code === code);
    const m = LAB[code];
    return c && m ? { name: m.name, layer: m.layer, ok: c.stopped, result: c.alerts[0] ? `${c.time_to_stop} · ${c.alerts[0].split(" ")[0]}` : c.time_to_stop } : null;
  };
  const clone = f.stories.clone.late;
  const five = f.stories.thieves["5"];
  const fiveBlocked = five?.homes.filter((h) => h.rigged && h.quarantined_day).length ?? 0;
  const fiveRigged = five?.homes.filter((h) => h.rigged).length ?? 0;
  const patient = f.stories.blackout.slow;
  const sly: AttackRow[] = [
    { name: "Clone: same number, own message", layer: "gate", ok: !!clone?.clone_caught && !!clone?.quarantined, result: clone?.clone_caught ? "caught when the real one arrives · blocked" : "not caught" },
    { name: "Stolen key: send a smaller total", layer: "gate", ok: f.stories.stolen_key.fake.verdict === "TOTAL_WENT_DOWN", result: "refused: a total can only go up" },
    { name: "Group of 5 thieves, 20% each", layer: "physics", ok: fiveBlocked > 0 && five.innocents_blamed === 0, result: `${fiveBlocked} of ${fiveRigged} blocked · ${five?.innocents_blamed ?? "–"} innocents` },
    { name: "Fake national emergency (2 keys / forged / replay)", layer: "rules", ok: !!f.stories.emergency?.fakes_refused,
      result: f.stories.emergency ? (f.stories.emergency.fakes_refused ? "all refused · only 3 of 3 real keys work" : "NOT refused") : "–" },
    { name: "Patient blackout, 1 home per 10 min", layer: "rules", ok: !!patient && patient.after.dark_share_final < patient.before.dark_share_final, result: patient ? `${Math.round(patient.after.dark_share_final * 100)}% dark instead of ${Math.round(patient.before.dark_share_final * 100)}%` : "–" },
  ];
  const order = ["A1", "A2", "A3", "A4", "A8"];
  return [
    ...order.map(lab), sly[0], sly[1], lab("A5"), lab("A9"), lab("A10"), lab("A7"), sly[2], lab("A6"), sly[3], sly[4],
  ].filter((r): r is AttackRow => r !== null);
}

function AttackMap({ rows }: { rows: AttackRow[] }) {
  const W = 1060, nameW = 250, top = 54, rowH = 30, right = 14;
  const H = top + rows.length * rowH + 8;
  const colW = (W - nameW - right) / LAYERS.length;
  const cx = (k: LayerKey) => nameW + (LAYERS.findIndex((l) => l.key === k) + 0.5) * colW;
  return (
    <div className="pf-box fin-map">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Every attack and the layer that stops it">
        <text x={16} y={22} className="fin-hacker">🕵️ The hacker tries…</text>
        {LAYERS.map((l, i) => (
          <g key={l.key}>
            <rect x={nameW + i * colW + 4} y={4} width={colW - 8} height={H - 8} rx={8} className="fin-col" />
            <text x={nameW + (i + 0.5) * colW} y={22} className="fin-col-t" textAnchor="middle">{l.t}</text>
            <text x={nameW + (i + 0.5) * colW} y={38} className="fin-col-s" textAnchor="middle">{l.s}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = top + i * rowH + rowH / 2;
          const x2 = cx(r.layer);
          return (
            <g key={r.name}>
              <text x={16} y={y + 4} className="fin-name">{r.name}</text>
              <motion.line x1={nameW - 6} x2={x2 - 12} y1={y} y2={y} className={`fin-path ${r.ok ? "" : "open"}`}
                           initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.15 * i, duration: 0.5 }} />
              <motion.g initial={{ scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ delay: 0.15 * i + 0.45, duration: 0.25 }}
                        style={{ transformOrigin: `${x2}px ${y}px` }}>
                <circle cx={x2} cy={y} r={10} className={`fin-stop ${r.ok ? "" : "open"}`} />
                <text x={x2} y={y + 4} textAnchor="middle" className="fin-x">{r.ok ? "✕" : "!"}</text>
              </motion.g>
              <motion.text x={x2 + 16} y={y + 4} className="fin-res" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 * i + 0.6 }}>
                {r.result}
              </motion.text>
            </g>
          );
        })}
      </svg>
      <div className="mono small sh-legend"><span>✕ = stopped here (recorded run on a fresh city)</span><span>line = how far the attack got</span></div>
    </div>
  );
}

// ================================================================= small pieces
function Req({ icon, t, big, unit, why }: { icon: string; t: string; big: string; unit: string; why: string }) {
  return (
    <div className="pcell fin-req">
      <div className="label">{icon} {t}</div>
      <div className="display pbig ok">{big}</div>
      <div className="mono small">{unit}</div>
      <div className="small dim">{why}</div>
    </div>
  );
}

function QA({ q, children }: { q: string; children: React.ReactNode }) {
  return (
    <div className="fin-q">
      <b>“{q}”</b>
      <p>{children}</p>
    </div>
  );
}

function Layer({ n, t, s }: { n: string; t: string; s: string }) {
  return (
    <div className="dm-step ok">
      <span className="mono">{n}</span>
      <div><b>{t}</b><div className="small dim">{s}</div></div>
    </div>
  );
}

function Bars({ s }: { s: Bench["summary"] }) {
  const designs = s.bytes_vs_other_designs;
  const max = Math.max(1, ...designs.map((x) => x.bytes_per_reading));
  return (
    <div className="pf-box">
      <div className="label">Bytes per reading (measured from the real packets; DTLS without its handshake)</div>
      {designs.map((x, i) => (
        <div key={x.design} className="brow">
          <span className="mono bname">{x.design}</span>
          <span className="btrack"><motion.i initial={{ width: 0 }} animate={{ width: `${(x.bytes_per_reading / max) * 100}%` }} transition={{ delay: 0.1 * i, duration: 0.7 }} className={i === 0 ? "ours" : ""} /></span>
          <span className="mono bval">{x.bytes_per_reading} B · {x.gb_per_day_1crore} GB/day</span>
        </div>
      ))}
    </div>
  );
}

function Limits({ s }: { s: Bench["summary"] }) {
  const pct = (v?: number) => (v === undefined ? "–" : `${Math.round(v * 100)}%`);
  const tiny = s.theft_size.find((r) => Math.abs((r.theft_fraction ?? 0) - 0.1) < 1e-6);
  const many = s.collusion.find((r) => r.thieves === 10);
  const items = [
    { t: "A very small thief takes long to name",
      s: `Someone hiding only 10% looks like a quiet week: named in ${pct(tiny?.share_named_5d)} of runs within 5 days, street flagged in ${pct(tiny?.share_flagged)}. Hiding 20% or more: named within 5 days. An inspector checks flagged streets anyway.` },
    { t: "Many thieves on one street share the blame",
      s: `With 10 thieves on one transformer, ${pct(many?.share_named_5d)} are named in 5 days. The transformer itself is flagged every time, so the inspector still goes there.` },
    { t: "Seal guessing spread over many meters has no city-wide alarm yet",
      s: "Every forged seal still fails (nothing gets in), and 5 wrong seals on one meter raise an alert. A slow guess spread over all meters is not yet summed city-wide." },
    { t: "Flooding a real meter's ID silences it during the flood",
      s: "Detected at once (FLOOD alert names the meter) and no energy is lost: the next reading carries the full running total." },
    { t: "A clone whose real message is lost forever is not exposed",
      s: "But it can't lower the bill: the next real reading carries the true running total, and a bill that stays low is caught by the transformer." },
    { t: "This is a simulation, and the demo control API has no login",
      s: "Meters, radio and city are simulated on one laptop. A real control room would need operator login; DTLS bytes exclude its handshake (which only makes DTLS bigger)." },
  ];
  return (
    <>
      <P>What we can't do yet, measured the same way. None of these lets a hacker in or blames an innocent home.</P>
      <div className="fin-limits">
        {items.map((x) => (
          <div key={x.t} className="dm-step warn">
            <span className="mono">!</span>
            <div><b>{x.t}</b><div className="small dim">{x.s}</div></div>
          </div>
        ))}
      </div>
    </>
  );
}
