// National emergency: the ONE way to black out the whole city at once.
// The control room writes an order; President, Prime Minister and Home Minister each sign it with their
// own key (Ed25519); every ward gateway checks all 3 signatures itself, then real OFF commands go out.
// Hospitals, signals and water pumps stay ON. Backend: commands/emergency.py, LiveCity.emergency_*.

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
import { useStore } from "../store";

interface Official { key: string; name: string; public_key: string; signed: boolean; signature: string | null }
interface WardResult { ward: number; name: string; ok: boolean; reason: string; off?: number; confirmed_off?: number; kept_on?: string[]; critical_refused?: string[] }
interface View {
  officials: Official[];
  order: { number: number; text: string; expires_at: number; expired: boolean; message_hex: string } | null;
  last: { order: number; ok: boolean; forged: string | null; replay: boolean; wards: WardResult[] } | null;
  dark_by_order: number; restoring: number; homes: number; dark_now: number; can_replay: boolean; now: number;
}

const ICON: Record<string, string> = { PRESIDENT: "🏛", PRIME_MINISTER: "🇮🇳", HOME_MINISTER: "🛡" };

function why(reason: string, officials: Official[]): string {
  const name = (k: string) => officials.find((o) => o.key === k)?.name ?? k;
  if (reason.startsWith("MISSING_SIGNATURE:")) return `missing signature: ${reason.split(":")[1].split(",").map(name).join(", ")}`;
  if (reason.startsWith("BAD_SIGNATURE:")) return `forged signature: ${name(reason.split(":")[1])} (doesn't match their public key)`;
  return ({ ORDER_REUSED: "this order was already carried out (replay)", ORDER_EXPIRED: "the order expired (valid 5 minutes)",
            GATEWAY_DOWN: "gateway is down", NOT_THIS_WARD: "order is not for this ward", VERIFIED_3_OF_3: "verified 3 of 3" } as Record<string, string>)[reason] ?? reason;
}

export function EmergencyPage() {
  const open = useStore((s) => s.emergencyOpen);
  const setEmergency = useStore((s) => s.setEmergency);
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const slot = useStore((s) => s.slot);
  const [v, setV] = useState<View | null>(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    fetch("/emergency").then((r) => (r.ok ? r.json() : null)).then((d) => d && setV(d)).catch(() => {});
  }, []);
  useEffect(() => { if (open) load(); }, [open, slot, load]);

  const act = async (label: string, path: string) => {
    setBusy(label);
    try {
      const r: View = await post(path);
      if (r) setV(r);
      if (path.includes("execute") && r?.last) {
        notify(r.last.ok ? `Order #${r.last.order} verified 3 of 3 by every gateway: the city is going dark.`
                         : `Refused by the gateways: ${why(r.last.wards.find((w) => !w.ok)?.reason ?? "", r.officials)}.`,
               r.last.ok ? "warn" : "ok");
      }
    } finally {
      setBusy("");
    }
  };

  const signed = v?.officials.filter((o) => o.signed).length ?? 0;
  const order = v?.order;
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.article className="panel proof dm em" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}>
            <header className="proof-head">
              <div>
                <div className="label bad">National emergency · the only way to black out the whole city at once</div>
                <h2 className="display pf-h">Three keys. All three.</h2>
              </div>
              <button className="btn insp-close" onClick={() => setEmergency(false)}>✕ Close</button>
            </header>
            {!v ? <div className="small dim"><span className="pf-spin sm" /> Loading…</div> : (
              <div className="em-body">
                <p className="dm-p">Normally our 3 rules never let more than 20% of a ward go dark, so a hacked control room can't black out the
                  city. In a real national emergency, the <b>President</b>, the <b>Prime Minister</b> and the <b>Home Minister</b> must each sign the
                  order with their own key. <b>Every ward gateway checks all three signatures itself.</b></p>
                <p className="dm-p em-rule">🏥 <b>Executive rule: a national emergency never switches off a hospital, water pump or traffic signal.</b> Each
                  gateway keeps its own list of critical sites and refuses any emergency OFF aimed at one, even with all 3 valid signatures.</p>

                <div className="em-city mono">
                  <span>City now: <b className={v.dark_now > v.homes / 2 ? "bad" : ""}>{v.dark_now} of {v.homes}</b> buildings OFF</span>
                  {v.dark_now > v.homes / 2 && <span className="dim">Switched-off meters still report every 15 minutes (their total stops growing): that's how the control room knows they are really off, so "Verified" keeps counting.</span>}
                  {v.restoring > 0 && <span className="warn">Restoring: {v.restoring} homes waiting, back ON in batches (10% of a ward every 5 min)</span>}
                  {v.dark_by_order > 0 && v.restoring === 0 && (
                    <button className="btn primary" disabled={!!busy} onClick={() => act("lift", "/emergency/lift")}>⏻ Lift the emergency: power back in batches</button>
                  )}
                </div>

                <section className="em-step">
                  <div className="label">Step 1: the control room writes the order</div>
                  {order ? (
                    <div className="em-order">
                      <b className="mono">{order.text}</b>
                      <span className={`small ${order.expired ? "bad" : "dim"}`}>
                        {order.expired ? "Expired: write a new order." : "The city clock waits while the officials sign."} Each official signs these exact bytes:
                      </span>
                      <code className="mono small em-hex">{order.message_hex}</code>
                    </div>
                  ) : <div className="small dim">No open order.</div>}
                  <button className="btn" disabled={!!busy} onClick={() => act("order", "/emergency/order")}>📝 {order ? "Write a new order" : "Write the order"}</button>
                </section>

                <section className="em-step">
                  <div className="label">Step 2: each official signs with their own key ({signed} of 3)</div>
                  <div className="em-keys">
                    {v.officials.map((o) => (
                      <div key={o.key} className={`em-key ${o.signed ? "ok" : ""}`}>
                        <div className="em-key-t">{ICON[o.key]} {o.name}</div>
                        <div className="mono small dim">public key {o.public_key}…</div>
                        {o.signed ? (
                          <div className="mono small ok">✓ signed · {o.signature}…</div>
                        ) : (
                          <button className="btn primary" disabled={!order || order.expired || !!busy}
                                  onClick={() => act(o.key, `/emergency/sign/${o.key}`)}>🔑 Sign with the {o.name}'s key</button>
                        )}
                      </div>
                    ))}
                  </div>
                </section>

                <section className="em-step">
                  <div className="label">Step 3: send it, and every ward gateway checks all 3 signatures</div>
                  <div className="row em-go">
                    <button className="btn danger em-big" disabled={!order || !!busy} onClick={() => act("go", "/emergency/execute")}>
                      🚨 Send the order to the ward gateways {signed < 3 ? `(only ${signed} of 3 signed)` : ""}
                    </button>
                  </div>
                  <div className="row em-try">
                    <span className="label sim">Simulation · try to cheat:</span>
                    <button className="btn sim" disabled={!order || !!busy} onClick={() => act("forge", "/emergency/execute?forge=HOME_MINISTER")}>
                      🕵️ Hacked control room fakes the Home Minister's signature</button>
                    <button className="btn sim" disabled={!order || order.expired || signed < 3 || !!busy}
                            onClick={() => act("sneak", "/emergency/execute?sneak_critical=true")}>
                      🏥 Hacked control room adds the hospital, pump and signals to the order</button>
                    <button className="btn sim" disabled={!v.can_replay || !!busy} onClick={() => act("replay", "/emergency/execute?replay=true")}>
                      ↻ Re-send the last order (replay)</button>
                  </div>
                </section>

                {v.last && (
                  <section className={`em-result ${v.last.ok ? "bad" : "ok"}`}>
                    <div className="label">{v.last.ok ? `Order #${v.last.order} carried out` : `Order #${v.last.order} refused`}
                      {v.last.forged ? " · forged signature attempt" : ""}{v.last.replay ? " · replay attempt" : ""}</div>
                    {v.last.wards.map((w) => (
                      <div key={w.ward} className={`dm-step ${w.ok ? "bad" : "ok"}`}>
                        <span className="mono">{w.ok ? "⏻" : "✕"}</span>
                        <div>
                          <b>{w.name} gateway: {why(w.reason, v.officials)}</b>
                          <div className="small dim">
                            {w.ok ? `${w.off} real OFF commands sent · ${w.confirmed_off} meters confirmed OFF with sealed ACKs`
                                    + (w.kept_on?.length ? ` · kept ON: ${w.kept_on.join(", ")}` : "")
                                    + (w.critical_refused?.length ? ` · REFUSED by the gateway: OFF to ${w.critical_refused.join(", ")}` : "")
                                  : "Nothing switched off. Alert sent to the operators."}
                          </div>
                        </div>
                      </div>
                    ))}
                  </section>
                )}
              </div>
            )}
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
