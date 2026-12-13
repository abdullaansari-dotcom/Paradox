// v5: what changed since v4, each upgrade shown with live numbers from the running city.
// 1. seal before ticket (a flood can't silence a real meter)   2. change a stolen key over the air
// 3. ward keys (the master key never sits on a gateway)         4. random send delay (no rush second)
// Backend: gateway/verify.py, crypto/keys.py (CityKeys, KeyStore.begin_rekey), sim/runner.py (JITTER_S),
// api/live.py (change_key, clone_retry, keys_view).

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
import { useStore } from "../store";

interface KeysView { master_on_gateways: boolean; wards: { ward: number; name: string; ward_key: string; meters: number }[]; changed: { house: number; changes: number }[] }
interface Spread { meters: number; busiest_second: number; busiest_second_without_delay: number; delay_max_s: number }
interface KeyChange {
  house: number; label: string; name: string; issued: boolean; reached_meter: boolean; confirmed: boolean; status: string;
  start_epoch: number; first_message: number; old_key: string; new_key: string | null; changes: number;
  was_blocked: string | null; unblocked: boolean; command_bytes: number; why?: string;
}
interface CloneLive { house: number; label: string; token: number; verdict: string }
interface Retry { house: number; label: string; token: number; verdict: string; old_epoch_verdict: string; key_changes: number }
interface V5State { version: string; keys: KeysView; send_spread: Spread; last_key_change: KeyChange | null }

const CLONE_HOUSE = 47;

export function WhatsNew() {
  const open = useStore((s) => s.whatsNewOpen);
  const setOpen = useStore((s) => s.setWhatsNew);
  const slot = useStore((s) => s.slot);
  const [st, setSt] = useState<V5State | null>(null);

  const load = useCallback(() => {
    fetch("/state").then((r) => (r.ok ? r.json() : null)).then((d) => d && setSt(d)).catch(() => {});
  }, []);
  useEffect(() => { if (open) load(); }, [open, load, Math.floor(slot / 4)]);      // refresh every simulated hour

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.article className="panel proof dm wn" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}>
            <header className="proof-head">
              <div>
                <div className="label">SilentShield v5 · four upgrades, every number live from the running city</div>
                <h2 className="display pf-h">What's new in v5</h2>
              </div>
              <button className="btn insp-close" onClick={() => setOpen(false)}>✕ Close</button>
            </header>
            {!st ? <div className="small dim"><span className="pf-spin sm" /> Loading…</div> : (
              <div className="wn-grid">
                <Flood close={() => setOpen(false)} />
                <KeyChangeDemo refresh={load} last={st.last_key_change} />
                <WardKeys k={st.keys} />
                <Jitter s={st.send_spread} />
                <div className="wn-note small dim">
                  v4 is unchanged and still available (git tag <span className="mono">v4</span>, ports 8000 / 5173). v5 runs on 8001 / 5174.
                </div>
              </div>
            )}
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Card({ n, title, was, now, children }: { n: string; title: string; was: string; now: string; children?: React.ReactNode }) {
  return (
    <section className="wn-card">
      <div className="wn-top"><span className="wn-n mono">{n}</span><h3 className="display">{title}</h3></div>
      <div className="wn-vs">
        <div className="wn-was"><span className="label">v4</span><p>{was}</p></div>
        <div className="wn-now"><span className="label">v5</span><p>{now}</p></div>
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- 1. flood
function Flood({ close }: { close: () => void }) {
  const runAttack = useStore((s) => s.runAttack);
  return (
    <Card n="1" title="A flood can't silence a real meter"
          was="A meter gets 8 rate-limit tickets. They were spent before the seal check, so fakes with a real meter's ID used up its tickets and the real readings were refused."
          now="The seal is checked first. Fakes fail the seal and never touch the meter's tickets. Broken seals are also counted across the whole ward, so guesses spread over many meters still raise an alert.">
      <ol className="wn-order mono small">
        {["Proper message", "Installed", "Not blocked", "Replay window (look only)", "Seal", "Rate limit", "Totals sanity"].map((t, i) => (
          <li key={t} className={i === 4 ? "ok" : i === 5 ? "warn" : ""}>{i + 1}. {t}</li>
        ))}
      </ol>
      <button className="btn primary" onClick={() => { close(); void runAttack("A8"); }}>≋ Run the flood (attack A8)</button>
    </Card>
  );
}

// ---------------------------------------------------------------- 2. key change
function KeyChangeDemo({ refresh, last }: { refresh: () => void; last: KeyChange | null }) {
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const meter = useStore((s) => s.meters[CLONE_HOUSE]);
  const [clone, setClone] = useState<CloneLive | null>(null);
  const [change, setChange] = useState<KeyChange | null>(null);
  const [retry, setRetry] = useState<Retry | null>(null);
  const [busy, setBusy] = useState("");
  const blocked = meter?.quarantine_reason === "CLONE_DETECTED";
  const shown = change ?? (last?.house === CLONE_HOUSE ? last : null);

  const run = async <T,>(label: string, path: string, set: (v: T) => void) => {
    setBusy(label);
    try { set(await post(path)); refresh(); } catch { /* refusal already shown */ } finally { setBusy(""); }
  };

  return (
    <Card n="2" title="Change a stolen key over the air"
          was="A cloned meter could only be blocked. The copied key stayed valid until an inspector replaced the meter."
          now="The control room sends the meter a new key inside a sealed command. The gateway keeps the old key until the meter's first message under the new key arrives, then retires it. The thief's copy is dead.">
      <div className="wn-steps">
        <div className="wn-step">
          <button className="btn sim" disabled={!!busy || !!clone} onClick={() => run<CloneLive>("clone", "/demo/clone-live", (r) => {
            setClone(r); notify(`Clone of ${r.label} sent #${r.token}: ${r.verdict}. The real meter's reading arrives next and exposes it.`, "warn");
          })}>🕵️ 1. Clone meter {meter?.label ?? CLONE_HOUSE}</button>
          <span className="small dim">{!clone ? "Simulation: a thief copies the meter's key." :
            shown?.unblocked ? "Caught as a clone, blocked, then fixed by the key change." :
            blocked ? "Caught: two devices use one key. Meter blocked." : "Waiting for the real meter's next reading…"}</span>
        </div>
        <div className="wn-step">
          <button className="btn primary" disabled={!!busy || !clone || !blocked} onClick={() => run<KeyChange>("change", `/keys/change/${CLONE_HOUSE}`, (r) => {
            setChange(r);
            notify(r.confirmed ? `${r.label}: new key confirmed by the meter. Old key retired${r.unblocked ? ", block lifted" : ""}.` : `Key change not confirmed: ${r.status}`, r.confirmed ? "ok" : "warn");
          })}>🔑 2. Change its key</button>
          <span className="small dim">{shown ? <>Key <span className="mono">{shown.old_key}</span> → <span className="mono ok">{shown.new_key ?? "pending"}</span> · {shown.command_bytes}-byte sealed command · starts at message #{shown.first_message}{shown.unblocked ? " · block lifted" : ""}</> : "Sealed command with the new key; confirmed by the meter's reply."}</span>
        </div>
        <div className="wn-step">
          <button className="btn sim" disabled={!!busy || !shown?.confirmed} onClick={() => run<Retry>("retry", "/demo/clone-retry", (r) => {
            setRetry(r); notify(`Thief tried again: ${r.verdict} and ${r.old_epoch_verdict}. The copied key is useless.`, "ok");
          })}>🕵️ 3. Thief tries again</button>
          <span className="small dim">{retry ? <>New message: <b className="ok">{retry.verdict}</b> · old-key message: <b className="ok">{retry.old_epoch_verdict}</b></> : "Uses the key copied before the change."}</span>
        </div>
      </div>
      <p className="small dim wn-limit">Limit: this works because the meter still has its own command key. If the thief copied the whole meter
        (both keys), only an inspector replacing the meter fixes it. A meter whose cover was opened has its keys wiped and is refused here.</p>
    </Card>
  );
}

// ---------------------------------------------------------------- 3. ward keys
function WardKeys({ k }: { k: KeysView }) {
  return (
    <Card n="3" title="Ward keys: the master key stays off the gateways"
          was="Every gateway held the city master key. One stolen gateway could make every meter's key in the city."
          now="The master key is used once, to make one key per ward. Each gateway gets only its own ward's key. A stolen gateway exposes one ward, not the city.">
      <table className="wn-table mono small">
        <thead><tr><th>Gateway</th><th>Holds key</th><th>Meters</th></tr></thead>
        <tbody>
          <tr className="dim"><td>City master</td><td>{k.master_on_gateways ? <span className="bad">on gateways</span> : <span className="ok">not on any gateway</span>}</td><td>–</td></tr>
          {k.wards.map((w) => <tr key={w.ward}><td>{w.name}</td><td>ward key · {w.ward_key}</td><td>{w.meters}</td></tr>)}
        </tbody>
      </table>
      <p className="small dim">Key fingerprints only (first 4 bytes of a SHA-256 hash). The keys themselves are never shown.
        {k.changed.length > 0 && <> Meters with a changed key: {k.changed.map((c) => `#${c.house}`).join(", ")}.</>}</p>
    </Card>
  );
}

// ---------------------------------------------------------------- 4. send delay
function Jitter({ s }: { s: Spread }) {
  const pct = (n: number) => `${Math.max(2, (n / s.meters) * 100)}%`;
  return (
    <Card n="4" title="Meters no longer all talk in the same second"
          was={`All ${s.meters} meters sent at exactly :00, :15, :30, :45, so the radio and the gateway saw everything in one second.`}
          now={`Each meter waits a random 0–${Math.round(s.delay_max_s)} seconds before sending. The order of messages is unchanged; only the rush is gone.`}>
      <div className="wn-bars mono small">
        <div className="wn-bar"><span>Busiest second, v4</span><i className="bad" style={{ width: pct(s.busiest_second_without_delay) }} /><b>{s.busiest_second_without_delay}</b></div>
        <div className="wn-bar"><span>Busiest second, v5</span><i className="ok" style={{ width: pct(s.busiest_second) }} /><b>{s.busiest_second}</b></div>
      </div>
      <p className="small dim">Measured on the last 15-minute round of the live city.</p>
    </Card>
  );
}
