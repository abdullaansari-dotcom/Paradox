// Demo page: the three edge cases, each explained slide by slide, then shown, then acted on.
//   1. Theft (one thief, or a group of 5): the transformer is the witness.
//   2. Cloning: two valid messages with one number means a copied key: block at once.
//   3. Mass blackout: a hacked control room is slowed down by 3 rules.
// ✕ Close (or Esc) inside a scenario goes back to the three cards. Every number comes from the API.

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { Cloning, HomesGraph, LiveThieves, PatientBlackout, SmallerNumber, prefetch, type Demo as Thieves } from "./SmartHackers";

type Scenario = "hub" | "theft" | "clone" | "blackout";

const CARDS: { key: Scenario; n: string; title: string; q: string }[] = [
  { key: "theft", n: "1", title: "Theft with a valid key", q: "One thief, or a group of 5 on one street, report less than they use. Every message is valid. How do we find them?" },
  { key: "clone", n: "2", title: "Cloning", q: "A copied meter sends its own message with the real meter's number. How do we catch it at once?" },
  { key: "blackout", n: "3", title: "Mass blackout", q: "A hacker inside the control room switches homes off, always just under the limit. How do we stop him?" },
];

export function DemoPage() {
  const open = useStore((s) => s.demoOpen);
  const setDemo = useStore((s) => s.setDemo);
  const [view, setView] = useState<Scenario>("hub");

  // Esc: back to the three cards first, then close
  useEffect(() => {
    const back = () => (view === "hub" ? setDemo(false) : setView("hub"));
    window.addEventListener("ss:demo-back", back);
    return () => window.removeEventListener("ss:demo-back", back);
  }, [view, setDemo]);

  // the recorded answers load the moment the page opens, so every slide is instant
  useEffect(() => {
    if (!open) return;
    for (const u of ["/demo/recorded/thieves?homes=5", "/demo/recorded/thieves?homes=1", "/demo/recorded/pattern",
                     "/demo/stolen-key", "/demo/clone?order=late", "/demo/creeping-blackout?pace=limit", "/demo/creeping-blackout?pace=slow"]) {
      prefetch(u).catch(() => {});
    }
  }, [open]);

  const card = CARDS.find((c) => c.key === view);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="modal-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.article className="panel proof dm" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}>
            <header className="proof-head">
              <div>
                <div className="label">{view === "hub" ? "Demo: three edge cases" : `Scenario ${card?.n} of 3`}</div>
                <h2 className="display pf-h">{view === "hub" ? "How we catch every one of them" : card?.title}</h2>
              </div>
              <button className="btn insp-close" onClick={() => (view === "hub" ? setDemo(false) : setView("hub"))}>
                ✕ {view === "hub" ? "Close" : "Close scenario"}
              </button>
            </header>
            {view === "hub" && (
              <div className="pf-menu dm-hub">
                {CARDS.map((c) => (
                  <motion.button key={c.key} className="pf-card" onClick={() => setView(c.key)} whileHover={{ y: -3 }}>
                    <div className="label bad">Scenario {c.n}</div>
                    <div className="display pf-card-t">{c.title}</div>
                    <div className="pf-card-q">{c.q}</div>
                    <div className="pf-card-f mono small"><span>Slides, at your pace</span><b>Open</b></div>
                  </motion.button>
                ))}
              </div>
            )}
            {view === "theft" && <Theft done={() => setView("hub")} />}
            {view === "clone" && <Clone done={() => setView("hub")} />}
            {view === "blackout" && <Blackout done={() => setView("hub")} />}
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ================================================================= slides
export interface Slide { title: string; body: ReactNode }

export function Slides({ slides, done, doneLabel = "✓ Done · back to scenarios" }: { slides: Slide[]; done: () => void; doneLabel?: string }) {
  const [i, setI] = useState(0);
  const last = i === slides.length - 1;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") setI((n) => Math.min(slides.length - 1, n + 1));
      else if (e.key === "ArrowLeft") setI((n) => Math.max(0, n - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [slides.length]);
  return (
    <div className="dm-slides">
      <ol className="dm-dots">
        {slides.map((s, k) => (
          <li key={s.title}>
            <button className={k === i ? "now" : k < i ? "done" : ""} onClick={() => setI(k)} title={s.title}>
              <span className="mono">{k < i ? "✓" : k + 1}</span><span className="dm-dot-t">{s.title}</span>
            </button>
          </li>
        ))}
      </ol>
      <AnimatePresence mode="wait">
        <motion.section key={i} className="dm-slide" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }}
                        transition={{ duration: 0.25 }}>
          <h3 className="display dm-title">{slides[i].title}</h3>
          {slides[i].body}
        </motion.section>
      </AnimatePresence>
      <footer className="dm-foot">
        <button className="btn" disabled={i === 0} onClick={() => setI(i - 1)}>◀ Back</button>
        <span className="mono small dim">Slide {i + 1} of {slides.length} · ← → keys work too</span>
        {last ? <button className="btn primary" onClick={done}>{doneLabel}</button>
              : <button className="btn primary" onClick={() => setI(i + 1)}>Next ▶</button>}
      </footer>
    </div>
  );
}

function useData<T>(url: string) {
  const [d, setD] = useState<T | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { prefetch<T>(url).then(setD).catch(() => setErr(true)); }, [url]);
  return { d, err };
}

function Missing() {
  return <div className="pf-err">The prepared demo data is not loaded. Restart the API (it prepares the demo at startup, about 45 s).</div>;
}

export function P({ children }: { children: ReactNode }) {
  return <p className="dm-p">{children}</p>;
}

// ================================================================= 1. theft
interface Pattern { learn_days: number; homes: { id: number; label: string; kind: string; days: number[][] }[] }

function Theft({ done }: { done: () => void }) {
  const five = useData<Thieves>("/demo/recorded/thieves?homes=5");
  const one = useData<Thieves>("/demo/recorded/thieves?homes=1");
  const pattern = useData<Pattern>("/demo/recorded/pattern");
  const [group, setGroup] = useState(true);
  const [live, setLive] = useState(false);
  const run = group ? five.d : one.d;
  const street = five.d;
  const day = street?.diary.find((x) => x.hours >= 24 && x.missing_share > 0.01);
  const lossKwh = day ? day.sent_kwh - day.missing_kwh : 0;

  const slides: Slide[] = [
    {
      title: "Suppose the hacker has the key",
      body: (
        <>
          <P>Everything so far stops an outsider. But what if a home owner gets hold of <b>his own meter's secret key</b>? Now every
            message he sends has a <b>valid seal</b>. All 7 checks say yes.</P>
          <div className="dm-two">
            <div className="dm-box bad"><b>What he wants</b><span>A smaller electricity bill.</span></div>
            <div className="dm-box"><b>What he can try</b><span>1. Send a smaller number.<br />2. Make the number grow slower.</span></div>
          </div>
        </>
      ),
    },
    {
      title: "Try 1: send a smaller number",
      body: <SmallerNumber notes={false} />,
    },
    {
      title: "Try 2: report 20% less, every time",
      body: (
        <>
          <P>The total still goes up, only slower. Every message is valid, every number goes up. <b>No message check can see this.</b></P>
          <P>We need a witness that does not belong to the home owner. <b>The transformer.</b></P>
        </>
      ),
    },
    {
      title: "The transformer is the witness",
      body: !street ? (five.err ? <Missing /> : <Loading />) : (
        <>
          <P>Every street's transformer has its own meter. It measures every unit of energy it <b>sends</b> to the street. Energy
            cannot vanish (conservation of energy): what leaves the transformer = what the homes use + a little lost as heat in the wires.</P>
          {day && (
            <div className="dm-energy mono">
              <div><span>Transformer sent ({street.transformer.label}, day {day.day})</span><b>{day.sent_kwh.toFixed(1)} kWh</b></div>
              <div><span>Homes reported + normal wire loss</span><b>{lossKwh.toFixed(1)} kWh</b></div>
              <div className="bad"><span>Missing</span><b>{day.missing_kwh.toFixed(1)} kWh ({(day.missing_share * 100).toFixed(1)}%)</b></div>
            </div>
          )}
          <P>Too much is missing, every day. <b>Someone on this street is stealing.</b></P>
        </>
      ),
    },
    {
      title: "But the transformer can't tell who",
      body: !street ? <Loading /> : (
        <>
          <P>The transformer sees only the street's total. These are the {street.homes.length} homes on {street.transformer.label}. Every one of
            them sends perfectly valid messages. Which one is lying?</P>
          <div className="dm-homes">
            {street.homes.map((h) => <span key={h.id} className="dm-home mono">{h.label.split("-").pop()}<i>?</i></span>)}
          </div>
        </>
      ),
    },
    {
      title: "So we learn every home's day",
      body: !pattern.d ? (pattern.err ? <Missing /> : <Loading />) : (
        <>
          <P>For the first {pattern.d.learn_days} days SilentShield simply learns: how much each home uses, hour by hour. Here are 3 real homes
            from the simulation, as the gateway saw them. Thin lines are single days; the thick line is that home's <b>usual</b>.</P>
          <DayChart p={pattern.d} band={false} />
        </>
      ),
    },
    {
      title: "People are not robots",
      body: !pattern.d ? <Loading /> : (
        <>
          <P>The same home uses a different amount every day. Someone goes to a birthday party, so one evening is half the usual.
            <b> One low day proves nothing.</b> The shaded band is how far each home moves around on its own.</P>
          <DayChart p={pattern.d} band />
          <P>So we never block on one day. We keep a file on every home and watch <b>for several days</b>. In this demo we learn for
            {" "}{pattern.d.learn_days} days; a real city would learn for longer.</P>
        </>
      ),
    },
    {
      title: "Honest homes bounce. Thieves stay below.",
      body: (
        <>
          <div className="pf-ctl">
            <button className={`btn ${group ? "" : "on"}`} onClick={() => { setGroup(false); setLive(false); }}>One thief</button>
            <button className={`btn ${group ? "on" : ""}`} onClick={() => { setGroup(true); setLive(false); }}>Group of 5 on one street</button>
            <button className="btn" onClick={() => setLive((v) => !v)}>{live ? "◀ Back to the recorded graph" : "▶ Watch it happen live"}</button>
          </div>
          {live ? <LiveThieves notes={false} homes={group ? 5 : 1} /> : !run ? <Loading /> : (
            <>
              <P>Every line is one home, compared with <b>its own usual</b>. Honest homes go up one day and down the next. A home that
                stays <b>12% or more below</b> its usual, day after day, is named. Still below about 2.5 days later, it is blocked.</P>
              <HomesGraph demo={run} />
            </>
          )}
        </>
      ),
    },
    {
      title: "Named, blocked, switched off",
      body: !run ? <Loading /> : (
        <>
          <TheftResult run={run} homes={group ? 5 : 1} />
          {five.d && <SwitchOff ids={five.d.homes.filter((h) => h.rigged).map((h) => h.id)}
                                title="The group of 5 is the street running in the control room right now. Switch its blocked meters off:" />}
        </>
      ),
    },
  ];
  return <Slides slides={slides} done={done} />;
}

function TheftResult({ run, homes }: { run: Thieves; homes: number }) {
  const rigged = run.homes.filter((h) => h.rigged);
  const named = rigged.filter((h) => h.named_day);
  const blocked = rigged.filter((h) => h.quarantined_day);
  const firstName = named.length ? Math.min(...named.map((h) => h.named_day!)) : null;
  const firstBlock = blocked.length ? Math.min(...blocked.map((h) => h.quarantined_day!)) : null;
  return (
    <div className="dm-steps">
      <Step n="1" tone="warn" t={`Day ${run.case?.opened_day ?? "–"}: street flagged`} s="The transformer sees energy missing." />
      <Step n="2" tone="warn" t={`Day ${firstName ?? "–"}: ${named.length} of ${homes} named · inspector sent`} s="They stayed clearly below their own usual." />
      <Step n="3" tone="bad" t={`Day ${firstBlock ?? "–"}: ${blocked.length} blocked`} s="Every message from those meters is now refused." />
      <Step n="4" tone="ok" t={`${run.innocents_blamed} innocent homes blamed`} s="Honest homes bounce around; they never stay below." />
      {homes > 1 && named.length < homes && (
        <div className="small dim">The one not named hid just under the bar on most days. That's the honest limit: a very small, very careful
          thief takes longer to catch. The street stays flagged, so the inspector checks it anyway.</div>
      )}
    </div>
  );
}

function Step({ n, t, s, tone }: { n: string; t: string; s: string; tone: string }) {
  return (
    <div className={`dm-step ${tone}`}>
      <span className="mono">{n}</span>
      <div><b>{t}</b><div className="small dim">{s}</div></div>
    </div>
  );
}

function Loading() {
  return <div className="small dim"><span className="pf-spin sm" /> Loading…</div>;
}

const HOME_COLORS = ["var(--packet)", "var(--ok)", "var(--warn)"];

/** 24-hour usage of 3 homes on the learning days: thin = one day, thick = average; band = min..max. */
function DayChart({ p, band }: { p: Pattern; band: boolean }) {
  const W = 760, H = 250, L = 48, R = 14, T = 12, B = 30;
  const max = Math.max(1, ...p.homes.flatMap((h) => h.days.flat()));
  const x = (hr: number) => L + (hr / 23) * (W - L - R);
  const y = (wh: number) => T + (1 - wh / max) * (H - T - B);
  const path = (v: number[]) => v.map((w, hr) => `${x(hr)},${y(w)}`).join(" ");
  const avg = (h: Pattern["homes"][number]) => Array.from({ length: 24 }, (_, hr) => h.days.reduce((a, d) => a + d[hr], 0) / h.days.length);
  return (
    <div className="pf-box">
      <svg className="sh-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Hourly usage of three homes">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - R} y1={y(max * f)} y2={y(max * f)} className="grid" />
            <text x={L - 6} y={y(max * f) + 4} className="ax" textAnchor="end">{Math.round(max * f)}</text>
          </g>
        ))}
        {[0, 6, 12, 18, 23].map((hr) => <text key={hr} x={x(hr)} y={H - 10} className="ax" textAnchor="middle">{hr === 23 ? "11 pm" : hr === 0 ? "midnight" : hr === 12 ? "noon" : `${hr > 12 ? hr - 12 : hr} ${hr < 12 ? "am" : "pm"}`}</text>)}
        {p.homes.map((h, k) => {
          const lo = Array.from({ length: 24 }, (_, hr) => Math.min(...h.days.map((d) => d[hr])));
          const hi = Array.from({ length: 24 }, (_, hr) => Math.max(...h.days.map((d) => d[hr])));
          return (
            <g key={h.id} style={{ color: HOME_COLORS[k % 3] }}>
              {band
                ? <polygon points={`${path(hi)} ${lo.map((w, hr) => `${x(hr)},${y(w)}`).reverse().join(" ")}`} fill="currentColor" opacity={0.16} />
                : h.days.map((d, di) => <polyline key={di} points={path(d)} fill="none" stroke="currentColor" strokeWidth={1} opacity={0.35} />)}
              <polyline points={path(avg(h))} fill="none" stroke="currentColor" strokeWidth={2.6} />
            </g>
          );
        })}
      </svg>
      <div className="mono small sh-legend">
        {p.homes.map((h, k) => <span key={h.id}><i className="lg" style={{ background: HOME_COLORS[k % 3] }} /> {h.label} ({h.kind.replace("_", " ")})</span>)}
        <span className="dim">Wh per hour · {band ? "band = lowest to highest day" : "thin = one day, thick = usual"}</span>
      </div>
    </div>
  );
}

// ================================================================= switch-off (live city)
interface CaughtHome { id: number; label: string; off: boolean; held: boolean; critical: boolean; room: number; why: string }

function SwitchOff({ ids, title }: { ids: number[]; title: string }) {
  const post = useStore((s) => s.post);
  const notify = useStore((s) => s.notify);
  const slot = useStore((s) => s.slot);
  const [homes, setHomes] = useState<CaughtHome[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    fetch("/caught").then((r) => (r.ok ? r.json() : null)).then((d) => d && setHomes(d.homes.filter((h: CaughtHome) => ids.includes(h.id)))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(",")]);
  useEffect(load, [load, slot]);
  const todo = homes.filter((h) => !h.off && !h.critical);
  const now = Math.min(todo.length, todo[0]?.room ?? 0);
  const go = async () => {
    setBusy(true);
    try {
      const r = await post("/caught/switch-off", { ids });
      const n = r.sent?.length ?? 0, w = r.waiting?.length ?? 0;
      notify(`${n} meter${n === 1 ? "" : "s"} switched OFF.${w ? ` ${w} must wait: max 3 per ward in any 10 minutes.` : ""}`, w ? "warn" : "ok");
      load();
    } finally {
      setBusy(false);
    }
  };
  if (!homes.length) return <div className="small dim">No blocked meter from this run in the live city right now.</div>;
  return (
    <div className="dm-off">
      <div className="small">{title}</div>
      <div className="dm-off-row">
        {homes.map((h) => (
          <span key={h.id} className={`dm-chip mono ${h.off ? "ok" : "bad"}`}>{h.label} · {h.off ? "OFF" : h.why === "CLONE_DETECTED" ? "blocked: clone" : "blocked"}</span>
        ))}
      </div>
      {todo.length ? (
        <>
          <button className="btn danger" disabled={busy || now === 0} onClick={go}>
            {busy ? "Switching off…" : now ? `⏻ Switch off ${now} now` : "⏻ Waiting for the next 10-minute window"}
          </button>
          <div className="small dim">Max 3 homes OFF per ward in any 10 minutes (our own blackout rule applies to us too).
            {todo.length > now ? ` ${todo.length - now} must wait for the next window.` : ""}</div>
        </>
      ) : <div className="small ok">All OFF. Their leftover messages are ignored, so the Rejected counter stops rising.</div>}
    </div>
  );
}

// ================================================================= 2. cloning
interface CloneLiveResult { house: number; label: string; token: number; fake_total_wh: number; verdict: string }

function Clone({ done }: { done: () => void }) {
  const slides: Slide[] = [
    {
      title: "What is a clone?",
      body: (
        <>
          <P>A hacker copies one meter, <b>including its secret key</b>, into his own little device. Now there are two devices with the
            same key: the real meter on the wall, and the clone in his pocket. The clone's messages have a <b>valid seal</b>.</P>
          <div className="dm-two">
            <div className="dm-box"><b>Real meter</b><span>key 🔑 · sends the true total</span></div>
            <div className="dm-box bad"><b>Clone</b><span>same key 🔑 · sends whatever the hacker wants</span></div>
          </div>
        </>
      ),
    },
    {
      title: "Every message has a number, used once",
      body: (
        <>
          <P>Each message carries a <b>token number</b>: …, #121, #122, #123, … The meter never uses a number twice, not even after a power
            cut. The gateway remembers which numbers it has already received.</P>
          <P>When it rains, a real message can be <b>delayed</b>. For a moment there is a gap: the gateway has not received #122 yet.
            That gap is what the clone waits for.</P>
        </>
      ),
    },
    {
      title: "Step by step",
      body: <Cloning notes={false} bare />,
    },
    {
      title: "Now on the live city",
      body: <CloneLive />,
    },
  ];
  return <Slides slides={slides} done={done} />;
}

function CloneLive() {
  const post = useStore((s) => s.post);
  const slot = useStore((s) => s.slot);
  const [sent, setSent] = useState<CloneLiveResult | null>(null);
  const [status, setStatus] = useState<{ why: string } | null>(null);
  const [changed, setChanged] = useState<{ old_key: string; new_key: string | null; confirmed: boolean; first_message: number } | null>(null);
  const [retry, setRetry] = useState<{ verdict: string; old_epoch_verdict: string } | null>(null);
  const HOUSE = 47;

  useEffect(() => {
    fetch("/caught").then((r) => r.json()).then((d) => setStatus(d.homes.find((h: CaughtHome) => h.id === HOUSE) ?? null)).catch(() => {});
  }, [slot]);

  const blocked = !!status || !!changed;          // after the key change the block is lifted, keep the story on screen
  return (
    <>
      <P>Press the button: the clone of meter <b>W1-T4-H02</b> sends the real meter's <b>next</b> number to the real gateway, saying almost
        nothing was used. Within 15 city minutes the real meter sends its own message with that same number.</P>
      <div className="pf-ctl">
        <button className="btn primary" disabled={!!sent || blocked} onClick={async () => setSent(await post("/demo/clone-live"))}>
          🕵️ Send the clone's message
        </button>
        {blocked && !sent && <span className="small dim">This meter is already blocked in the live city.</span>}
      </div>
      {sent && (
        <div className="dm-steps">
          <Step n="1" tone="warn" t={`Clone sends #${sent.token}: “${sent.fake_total_wh.toLocaleString("en-IN")} Wh”`} s={`Valid seal, number not seen yet → gateway says ${sent.verdict} for now.`} />
          <Step n="2" tone={blocked ? "bad" : "warn"} t={blocked ? `Real meter sends #${sent.token} too, with different content` : "Waiting for the real meter's next reading…"}
                s={blocked ? "Two valid messages, one number. Rain can delay a message but can't rewrite it: a copied key." : "Every 15 city minutes."} />
          {blocked && <Step n="3" tone="bad" t="CLONE DETECTED → meter blocked + top-priority alert" s="Both the clone and the meter are refused until the meter gets a new key." />}
          {blocked && (
            <Step n="4" tone={changed?.confirmed ? "ok" : "warn"}
                  t={changed ? (changed.confirmed ? `New key confirmed: ${changed.old_key} → ${changed.new_key}` : "Key change not confirmed") : "v5: change the meter's key over the air"}
                  s={changed ? `Sent inside a sealed command; the meter's reply under the new key confirmed it. From message #${changed.first_message} only the new key works. Block lifted.`
                             : "The new key travels locked under the meter's own command key. The clone never sees it."} />
          )}
          {retry && <Step n="5" tone="ok" t={`The thief tries again: ${retry.verdict} · ${retry.old_epoch_verdict}`}
                          s="New numbers fail the seal; old numbers hit a retired key. The copied key is useless." />}
        </div>
      )}
      {blocked && (
        <div className="pf-ctl">
          {!changed && <button className="btn primary" onClick={async () => setChanged(await post(`/keys/change/${HOUSE}`))}>🔑 Change its key</button>}
          {changed?.confirmed && !retry && <button className="btn sim" onClick={async () => setRetry(await post("/demo/clone-retry"))}>🕵️ Thief tries again</button>}
        </div>
      )}
      {blocked && !changed && <SwitchOff ids={[HOUSE]} title="Or keep it blocked and switch it off until an inspector arrives:" />}
    </>
  );
}

// ================================================================= 3. mass blackout
function Blackout({ done }: { done: () => void }) {
  const slides: Slide[] = [
    {
      title: "The hacker is inside the control room",
      body: (
        <>
          <P>He breaks into the city's control server. Now he can send <b>real</b> ON/OFF orders. Each one has a perfect seal, because
            the control room really is allowed to send them. <b>Crypto says yes to every order.</b></P>
          <P>His goal: switch off as much of the city as possible.</P>
        </>
      ),
    },
    {
      title: "The old safety rule, and how he fools it",
      body: (
        <>
          <P>Old rule: <b>at most 3 homes per ward OFF in any 10 minutes</b>. All at once would be stopped. So he is patient: 3 homes,
            wait 10 minutes, 3 more, wait… Every single round is legal.</P>
          <P>After 4 hours almost the whole city is dark, and <b>no alarm ever rang</b>.</P>
        </>
      ),
    },
    {
      title: "Our 3 rules (every ward)",
      body: (
        <ol className="rules3">
          <li><span className="mono">Rule 1</span><b>Max 3 homes OFF in any 10 minutes (5%)</b><span className="small dim">Stops the all-at-once attack.</span></li>
          <li><span className="mono">Rule 2</span><b>Max 6 in any hour (10%)</b><span className="small dim">Stops the patient hacker who slices the attack into legal pieces.</span></li>
          <li><span className="mono">Rule 3</span><b>Never more than 12 kept OFF (20%)</b><span className="small dim">A hard ceiling, however slowly he goes.</span></li>
          <li><span className="mono">+</span><b>Hospitals need a second officer</b><span className="small dim">One person alone can never switch a critical building off.</span></li>
        </ol>
      ),
    },
    {
      title: "Play the attack",
      body: <PatientBlackout notes={false} bare />,
    },
  ];
  return <Slides slides={slides} done={done} />;
}
