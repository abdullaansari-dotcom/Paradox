// Case files: two real grid attacks replayed against our city, told like a short film on blueprint paper.
// Every number on screen comes from GET /casefiles (recorded by demo_prep.case_files at startup).
// History lines are from public reporting; where the record is thin or disputed, the film says so.

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";

interface Mass { ordered: number; sent: number; held: number; dark: number; dark_share: number; tripped_wards: number[] }
export interface CaseFiles {
  ukraine: {
    mass: Mass; total_homes: number;
    hospital: { name: string; status: string; still_on: boolean };
    patient: { hours: number; without: number; with: number; cap: number };
    flood: { fired: number; reached_seal: number; flood_alert: boolean };
    emergency: { two_keys: string; forged: string; replay: string; fakes_refused: boolean; critical_on: number };
  };
  venezuela: {
    capital: Mass; capital_homes: number; dark: number; dark_hours: number;
    new_theft_cases: number; false_alerts: string[]; critical_on: number;
    restore: { minutes: number; biggest_batch: number; still_dark: number; steps: number[] };
    bills_match: number; meters: number;
  };
}

/** What the drawing shows in one scene. Anything left out is simply not drawn. */
interface Draw {
  phish?: boolean;           // poisoned email reaches the office PC
  creds?: boolean;           // stolen operator login
  owned?: boolean;           // control room is in the attacker's hands
  orders?: "all" | "capital";// OFF orders fly from the control room
  dark?: [number, number, number];   // share of homes dark per ward (0..1)
  hospitalTry?: boolean;
  slow?: boolean;
  flood?: boolean;
  seals?: boolean;           // the 3 officials' keys
  restore?: boolean;
  substation?: "cyber" | "bomb";     // the high-voltage substation outside our scope
}
interface Scene {
  when: string;
  title: string;
  then?: string;             // what happened in real life
  ours?: string;             // what our recorded run did
  verdict?: "through" | "stopped" | "outside";
  draw: Draw;
}

const pc = (x: number) => `${Math.round(x * 1000) / 10}%`;

function ukraineScenes(d: CaseFiles["ukraine"]): Scene[] {
  const m = d.mass;
  const share = m.dark_share;
  return [
    { when: "Spring 2015", title: "A letter with poison inside",
      then: "Emails with booby-trapped Office attachments install BlackEnergy malware inside three Ukrainian power companies.",
      ours: "Not stopped. SilentShield guards meters and their gateways, not office email. The attackers are in.",
      verdict: "through", draw: { phish: true } },
    { when: "Summer to winter 2015", title: "They wait. They learn.",
      then: "For months they map the network and steal the logins operators use to reach the control system.",
      ours: "Not stopped. They can now log in as a real operator, and every command they send carries a valid seal.",
      verdict: "through", draw: { phish: true, creds: true, owned: true } },
    { when: "23 December 2015, 15:30", title: "The cursor moves on its own",
      then: "Operators watch their mouse pointers move by themselves. Breakers open at about 30 substations. Roughly 225,000 customers lose power.",
      ours: `Our hacked control room orders all ${m.ordered} homes OFF at once. The ward gateways let ${m.sent} through (at most 5% of a ward per 10 minutes), hold the other ${m.held}, trip, and call the humans. ${m.dark} of ${m.ordered} homes go dark: ${pc(share)}.`,
      verdict: "stopped", draw: { owned: true, orders: "all", dark: [share, share, share] } },
    { when: "15:31", title: "Then the hospital",
      then: "In 2015 a hijacked operator session could open breakers directly.",
      ours: `One stolen account orders ${d.hospital.name} OFF. The gateway answers: ${d.hospital.status === "NEEDS_SECOND_KEY" ? "a second officer must approve it" : d.hospital.status}. The hospital stays on.`,
      verdict: "stopped", draw: { owned: true, hospitalTry: true, dark: [share, share, share] } },
    { when: "Hours later", title: "Patience",
      then: "A careful attacker could switch areas off slowly, hoping nobody notices.",
      ours: `One home per ward every 10 minutes for ${d.patient.hours} hours. With no rules that ends at ${pc(d.patient.without)} of the city dark. Ours stops it at ${pc(d.patient.with)}, the hard cap.`,
      verdict: "stopped", draw: { owned: true, slow: true, dark: [d.patient.with, d.patient.with, d.patient.with] } },
    { when: "Same afternoon", title: "Blind the defenders",
      then: "They flood the call centres with fake calls so customers can't report the outage, and wipe the operators' computers.",
      ours: `They flood a gateway with ${d.flood.fired.toLocaleString("en-IN")} messages in one burst. Junk dies at the cheapest checks; ${d.flood.reached_seal} fakes fail the seal and never use up the real meter's tickets, so its next reading is still accepted. The gateway raises a seal-guessing alert.`,
      verdict: "stopped", draw: { owned: true, flood: true, dark: [share, share, share] } },
    { when: "Last try", title: "Pretend to be the government",
      then: "Not part of the 2015 attack. We test it because our system has a national-emergency switch.",
      ours: `A whole-city blackout needs the President's, Prime Minister's and Home Minister's keys. Two keys: refused. A forged key: refused. Replaying an old order: refused. Even a genuine order can't touch the hospital, signals or water pump.`,
      verdict: "stopped", draw: { owned: true, seals: true, dark: [share, share, share] } },
  ];
}

function caracasScenes(d: CaseFiles["venezuela"]): Scene[] {
  const c = d.capital;
  return [
    { when: "3 January 2026, before dawn", title: "Caracas goes dark",
      then: "As U.S. forces move to capture Nicolás Maduro, large parts of Caracas lose power. Reports differ on how long: minutes for most, up to 36 hours near the military base.",
      draw: { substation: "cyber", dark: [1, 0, 0] } },
    { when: "Two explanations", title: "What cut the power?",
      then: "U.S. officials, speaking anonymously to the New York Times, say a cyberattack did. Venezuela's utility, Corpoelec, says the Panamericana and Escuela Militar substations were bombed. Both may be true. Neither is fully public.",
      draw: { substation: "bomb", dark: [1, 0, 0] } },
    { when: "Path one", title: "Through the meters' remote switch",
      then: "If an attacker used the utility's control room to switch homes off remotely…",
      ours: `…our gateway stands in the way. Every home in the capital ward ordered OFF: ${c.sent} of ${c.ordered} let through, ${c.held} held, breaker tripped, humans alerted. ${pc(c.dark_share)} of the ward goes dark.`,
      verdict: "stopped", draw: { owned: true, orders: "capital", dark: [c.dark_share, 0, 0] } },
    { when: "Path two", title: "Through the substations' own controls",
      then: "If the attack hit the control systems of the high-voltage substations themselves…",
      ours: "…that is outside SilentShield. We protect meters and the gateways in front of them, not transmission substations. We won't claim otherwise.",
      verdict: "outside", draw: { substation: "cyber", dark: [1, 0, 0] } },
    { when: "Path three", title: "Bombs",
      then: "Corpoelec says Escuela Militar was destroyed by two bombs and took 96 hours to rebuild.",
      ours: "No software stops a bomb. What we can do is make the dark hours safe and the recovery clean.",
      verdict: "outside", draw: { substation: "bomb", dark: [1, 1, 1] } },
    { when: `${d.dark_hours} hours in the dark`, title: "Nothing false, nothing lost",
      ours: `We kept our whole city off for ${d.dark_hours} hours. False theft cases: ${d.new_theft_cases}. False alarms: ${d.false_alerts.length}. Hospital, signals and water pump: ${d.critical_on} of 3 still on.`,
      verdict: "stopped", draw: { dark: [1, 1, 1] } },
    { when: "The lights come back", title: "No surge, no wrong bills",
      ours: `Power returns in batches, at most ${d.restore.biggest_batch} homes every 15 minutes, so thousands of fridges don't start at once. All homes back in ${d.restore.minutes} minutes. Bills that match the meter: ${d.bills_match} of ${d.meters}.`,
      verdict: "stopped", draw: { restore: true, dark: [0, 0, 0] } },
  ];
}

// ------------------------------------------------------------------ the drawing
const W = 1000, H = 540;
const GW_Y = [130, 270, 410];
const HOUSES = 14;                                   // drawn per ward (each stands for ~4 real homes)

function Ink({ d, color = "var(--cf-chalk)", w = 2, delay = 0, dash }: { d: string; color?: string; w?: number; delay?: number; dash?: string }) {
  const still = useReducedMotion();
  return (
    <motion.path d={d} fill="none" stroke={color} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round"
                 strokeDasharray={dash} initial={still || dash ? false : { pathLength: 0 }} animate={{ pathLength: 1 }}
                 transition={{ duration: 0.9, delay, ease: "easeInOut" }} />
  );
}

function House({ x, y, lit, big }: { x: number; y: number; lit: boolean; big?: boolean }) {
  const s = big ? 1.6 : 1;
  const w = 16 * s, h = 14 * s;
  return (
    <g transform={`translate(${x},${y})`}>
      <path d={`M0 0 L${w / 2} ${-8 * s} L${w} 0 L${w} ${h} L0 ${h} Z`} fill="none" stroke="var(--cf-chalk)" strokeWidth={1.4} />
      <motion.rect x={w * 0.3} y={h * 0.25} width={w * 0.4} height={h * 0.38}
                   animate={{ fill: lit ? "#ffe9a8" : "rgba(4,18,34,.9)", opacity: lit ? 1 : 0.9 }} transition={{ duration: 0.6 }}
                   stroke="var(--cf-chalk)" strokeWidth={0.8} />
      {big && <path d={`M${w / 2 - 4} ${-12 * s - 6} h8 M${w / 2} ${-12 * s - 10} v8`} stroke="var(--cf-red)" strokeWidth={2.4} />}
    </g>
  );
}

function Blueprint({ draw, scene }: { draw: Draw; scene: number }) {
  const dark = draw.dark ?? [0, 0, 0];
  const owned = draw.owned;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="cf-svg" role="img" aria-label="Drawing of the attack">
      <defs>
        <filter id="pencil">
          <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="4" />
          <feDisplacementMap in="SourceGraphic" scale="3.2" />
        </filter>
        <marker id="arrow-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--cf-red)" />
        </marker>
      </defs>
      <g filter="url(#pencil)" key={scene}>
        {/* office + control room */}
        <Ink d="M60 60 h150 v90 h-150 z M75 75 h60 v40 h-60 z M160 80 h35 M160 95 h35 M160 110 h25" w={1.6} />
        <text x="60" y="172" className="cf-tag">utility office</text>
        <Ink d="M60 220 h170 v130 h-170 z M80 240 h130 v60 h-130 z M95 320 h100" w={2} delay={0.1}
             color={owned ? "var(--cf-red)" : "var(--cf-chalk)"} />
        <text x="60" y="372" className={`cf-tag ${owned ? "red" : ""}`}>control room{owned ? ": taken over" : ""}</text>
        {owned && <Ink d="M88 250 l40 35 M128 250 l-40 35" color="var(--cf-red)" w={2.6} delay={0.5} />}

        {/* the city side: gateways and homes */}
        {GW_Y.map((y, i) => (
          <g key={i}>
            <Ink d={`M230 285 C 320 285, 340 ${y}, 430 ${y}`} w={1.3} delay={0.15 + i * 0.1} />
            <Ink d={`M480 ${y} H 560`} w={1.3} delay={0.25 + i * 0.1} />
            <path d={`M455 ${y - 30} l26 10 v20 c0 18 -14 28 -26 34 c-12 -6 -26 -16 -26 -34 v-20 z`}
                  fill="rgba(255,194,75,.12)" stroke="var(--cf-sodium)" strokeWidth={2.2} />
            <text x="455" y={y + 54} textAnchor="middle" className="cf-tag sodium">ward {i + 1} gateway</text>
            {Array.from({ length: HOUSES }, (_, k) => {
              const darkN = Math.round(dark[i] * HOUSES);
              const hospital = i === 0 && k === 0;
              return <House key={k} x={575 + k * 28} y={y - 8} big={hospital} lit={hospital || k >= darkN} />;
            })}
          </g>
        ))}
        <text x={575} y={GW_Y[0] - 40} className="cf-tag">hospital</text>

        {/* the attack, layer by layer */}
        {draw.phish && (
          <g>
            <Ink d="M10 20 h40 v26 h-40 z M10 20 l20 15 l20 -15" color="var(--cf-red)" w={1.8} />
            <Ink d="M52 34 C 70 34, 70 70, 75 75" color="var(--cf-red)" w={1.6} delay={0.4} dash="4 5" />
          </g>
        )}
        {draw.creds && (
          <g>
            <Ink d="M140 190 a9 9 0 1 0 0.1 0 M149 190 h26 m-8 0 v8 m-8 -8 v6" color="var(--cf-red)" w={2} delay={0.2} />
            <Ink d="M135 150 C 135 170, 140 175, 140 181" color="var(--cf-red)" w={1.4} delay={0.6} dash="3 5" />
          </g>
        )}
        {(draw.orders === "all" || draw.orders === "capital") && GW_Y.map((y, i) => {
          if (draw.orders === "capital" && i > 0) return null;
          return (
            <g key={`o${i}`}>
              {[0, 1, 2, 3, 4].map((k) => (
                <motion.circle key={k} r={4} fill="var(--cf-red)"
                               initial={{ cx: 230, cy: 285, opacity: 0 }}
                               animate={{ cx: [230, 330, 430], cy: [285, (285 + y) / 2, y], opacity: [0, 1, 1] }}
                               transition={{ duration: 1.4, delay: 0.3 + k * 0.25 + i * 0.1, repeat: 2, repeatDelay: 0.6 }} />
              ))}
              <Ink d={`M500 ${y - 34} v68`} color="var(--cf-sodium)" w={4} delay={1.4} />
              <text x={505} y={y - 40} className="cf-tag sodium">held</text>
            </g>
          );
        })}
        {draw.hospitalTry && (
          <g>
            <Ink d={`M230 260 C 330 200, 380 ${GW_Y[0] - 30}, 440 ${GW_Y[0] - 20}`} color="var(--cf-red)" w={2} dash="6 6" />
            <Ink d={`M500 ${GW_Y[0] - 40} l22 22 M522 ${GW_Y[0] - 40} l-22 22`} color="var(--cf-sodium)" w={3} delay={0.8} />
            <text x={420} y={GW_Y[0] - 52} className="cf-tag sodium">second officer?</text>
          </g>
        )}
        {draw.slow && (
          <g>
            <Ink d="M300 440 a34 34 0 1 0 0.1 0 M300 474 v-24 l14 10" color="var(--cf-red)" w={2} />
            <text x="262" y="520" className="cf-tag">1 home every 10 min</text>
          </g>
        )}
        {draw.flood && GW_Y.slice(1, 2).map((y) => (
          <g key="f">
            {Array.from({ length: 16 }, (_, k) => (
              <motion.circle key={k} r={2.5} fill="var(--cf-red)"
                             initial={{ cx: 300, cy: 470 + (k % 4) * 8 }}
                             animate={{ cx: [300, 430], cy: [470 + (k % 4) * 8, y + (k % 5) * 6 - 12], opacity: [1, 0] }}
                             transition={{ duration: 0.9, delay: k * 0.08, repeat: Infinity, repeatDelay: 0.4 }} />
            ))}
            <text x="290" y="510" className="cf-tag red">1,000 messages / burst</text>
          </g>
        ))}
        {draw.seals && (
          <g>
            {["President", "Prime Minister", "Home Minister"].map((n, k) => (
              <g key={n} transform={`translate(${260 + k * 70}, 450)`}>
                <circle r="22" fill="none" stroke="var(--cf-chalk)" strokeWidth={1.6} />
                <text y="42" textAnchor="middle" className="cf-tag">{n}</text>
                <Ink d={k === 2 ? "M-10 -10 l20 20 M10 -10 l-20 20" : "M-10 0 l7 8 l13 -16"}
                     color={k === 2 ? "var(--cf-red)" : "var(--cf-sage)"} w={3} delay={0.4 + k * 0.3} />
              </g>
            ))}
          </g>
        )}
        {draw.restore && GW_Y.map((y, i) => (
          <motion.path key={i} d={`M560 ${y + 22} H 960`} stroke="var(--cf-sage)" strokeWidth={2} fill="none"
                       initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 2.2, delay: i * 0.6 }} />
        ))}
        {draw.substation && (
          <g transform="translate(700, 4)">
            <Ink d="M0 0 h170 v72 h-170 z" color="var(--cf-chalk)" w={1} dash="5 6" />
            <Ink d="M14 10 h64 v44 h-64 z M24 18 l10 14 l-10 14 M48 18 v28 M62 18 v28" w={1.8} />
            <text x="88" y="26" className="cf-tag">high-voltage</text>
            <text x="88" y="42" className="cf-tag">substation</text>
            <text x="88" y="62" className="cf-tag dim">outside SilentShield</text>
            {draw.substation === "bomb" && (
              <Ink d="M46 30 l8 -24 l5 18 l16 -13 l-6 18 l21 2 l-19 10 l13 15 l-19 -5 l-3 19 l-8 -18 l-15 11 l3 -18 l-19 -2 l18 -8 z"
                   color="var(--cf-red)" w={2.2} delay={0.3} />
            )}
          </g>
        )}
      </g>
    </svg>
  );
}

// ------------------------------------------------------------------ the film
function Typed({ text }: { text: string }) {
  const still = useReducedMotion();
  const [n, setN] = useState(still ? text.length : 0);
  useEffect(() => {
    if (still) { setN(text.length); return; }
    setN(0);
    const t = setInterval(() => setN((k) => (k >= text.length ? (clearInterval(t), k) : k + 2)), 18);
    return () => clearInterval(t);
  }, [text, still]);
  return <>{text.slice(0, n)}</>;
}

export function CaseFilm({ which, data, onClose }: { which: "ukraine" | "venezuela"; data: CaseFiles; onClose: () => void }) {
  const scenes = useMemo(() => (which === "ukraine" ? ukraineScenes(data.ukraine) : caracasScenes(data.venezuela)), [which, data]);
  const [i, setI] = useState(-1);                    // -1 = title card, scenes.length = the ending
  const [playing, setPlaying] = useState(false);
  const last = scenes.length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopImmediatePropagation(); onClose(); }
      else if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); e.stopImmediatePropagation(); setI((k) => Math.min(last, k + 1)); }
      else if (e.key === "ArrowLeft") { e.stopImmediatePropagation(); setI((k) => Math.max(-1, k - 1)); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [last, onClose]);

  useEffect(() => {                                  // autoplay: long enough to read both columns
    if (!playing || i >= last) { if (i >= last) setPlaying(false); return; }
    const t = setTimeout(() => setI((k) => k + 1), i < 0 ? 2500 : 9000);
    return () => clearTimeout(t);
  }, [playing, i, last]);

  const scene = i >= 0 && i < last ? scenes[i] : null;
  const title = which === "ukraine"
    ? { no: "Case file 1", place: "Western Ukraine", date: "23 December 2015", hook: "Hackers took over the control rooms of three power companies and switched off the lights of about 225,000 customers. We gave them our city." }
    : { no: "Case file 2", place: "Caracas, Venezuela", date: "3 January 2026", hook: "The capital went dark during a military raid. What's public is incomplete, so we replay what software can face, and say plainly where it can't help." };

  return (
    <motion.div className="cf" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <header className="cf-top">
        <span className="cf-no">{title.no}</span>
        <span className="cf-place">{title.place}</span>
        <div className="cf-ctl">
          <button className="cf-btn" onClick={() => { if (i >= last) setI(-1); setPlaying((p) => !p); }}>{playing ? "Pause" : i >= last ? "Watch again" : "Play"}</button>
          <button className="cf-btn" onClick={onClose}>Close</button>
        </div>
      </header>

      <AnimatePresence mode="wait">
        {i < 0 ? (
          <motion.section key="title" className="cf-title" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="cf-date">{title.date}</div>
            <p className="cf-hook">{title.hook}</p>
            <button className="cf-start" onClick={() => { setI(0); setPlaying(true); }}>Start the replay</button>
            <span className="cf-hint">or step through with the arrow keys</span>
          </motion.section>
        ) : scene ? (
          <motion.section key={i} className="cf-scene" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.35 }}>
            <div className="cf-when">{scene.when}</div>
            <h2 className="cf-h">{scene.title}</h2>
            <Blueprint draw={scene.draw} scene={i} />
            <div className="cf-cols">
              {scene.then && (
                <div className="cf-col">
                  <div className="cf-colh">{which === "ukraine" ? "What happened" : "What's reported"}</div>
                  <p><Typed text={scene.then} /></p>
                </div>
              )}
              {scene.ours && (
                <motion.div className={`cf-col ours ${scene.verdict ?? ""}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                            transition={{ delay: scene.then ? 1.6 : 0.3 }}>
                  <div className="cf-colh">Against SilentShield <em>{scene.verdict === "through" ? "they get through" : scene.verdict === "outside" ? "outside our reach" : scene.verdict === "stopped" ? "stopped" : ""}</em></div>
                  <p>{scene.ours}</p>
                </motion.div>
              )}
            </div>
          </motion.section>
        ) : (
          <motion.section key="end" className="cf-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {which === "ukraine" ? <UkraineEnd d={data.ukraine} /> : <CaracasEnd d={data.venezuela} />}
          </motion.section>
        )}
      </AnimatePresence>

      <nav className="cf-ruler" aria-label="Scenes">
        {[-1, ...scenes.map((_, k) => k), last].map((k) => (
          <button key={k} className={`cf-tick ${k === i ? "on" : ""} ${k < i ? "past" : ""}`} onClick={() => { setPlaying(false); setI(k); }}
                  aria-label={k < 0 ? "Title" : k === last ? "Ending" : scenes[k].title}>
            <span>{k < 0 ? "start" : k === last ? "end" : scenes[k].when}</span>
          </button>
        ))}
      </nav>
    </motion.div>
  );
}

function UkraineEnd({ d }: { d: CaseFiles["ukraine"] }) {
  return (
    <>
      <h2 className="cf-h big">They took the control room. They did not take the city.</h2>
      <div className="cf-score">
        <div>
          <div className="cf-colh">How far they got</div>
          <ul>
            <li>Inside the office network</li>
            <li>Logged in as a real operator</li>
            <li>Sending commands with valid seals</li>
          </ul>
        </div>
        <div>
          <div className="cf-colh">Where they stopped</div>
          <p className="cf-big-line">At the ward gateway.</p>
          <p>It doesn't trust the control room. It counts every OFF and enforces the rules on its own.</p>
        </div>
        <div>
          <div className="cf-colh">The damage</div>
          <table className="cf-t"><tbody>
            <tr><td>2015</td><td>about 225,000 customers, out for up to 6 hours</td></tr>
            <tr><td>Ours, at once</td><td className="mono">{d.mass.dark} of {d.mass.ordered} homes ({pc(d.mass.dark_share)})</td></tr>
            <tr><td>Ours, if patient</td><td className="mono">at most {pc(d.patient.cap)} of a ward</td></tr>
            <tr><td>Hospitals</td><td className="mono">0 switched off</td></tr>
          </tbody></table>
        </div>
      </div>
    </>
  );
}

function CaracasEnd({ d }: { d: CaseFiles["venezuela"] }) {
  return (
    <>
      <h2 className="cf-h big">Software can't stop a bomb. It can refuse to be the switch.</h2>
      <div className="cf-score">
        <div>
          <div className="cf-colh">What we stop</div>
          <ul>
            <li>Mass switch-off through the meters: <span className="mono">{pc(d.capital.dark_share)}</span> of the capital ward, not 100%</li>
            <li>False theft alarms while dark: <span className="mono">{d.new_theft_cases}</span></li>
            <li>Hospitals, signals, pumps off: <span className="mono">{3 - d.critical_on}</span></li>
          </ul>
        </div>
        <div>
          <div className="cf-colh">What we can't</div>
          <ul>
            <li>Bombs on substations</li>
            <li>Attacks on high-voltage substation controls</li>
          </ul>
        </div>
        <div>
          <div className="cf-colh">When power returns</div>
          <ul>
            <li>Back in batches: <span className="mono">{d.restore.minutes} min</span>, at most <span className="mono">{d.restore.biggest_batch}</span> homes per 15 min</li>
            <li>Bills that match the meter: <span className="mono">{d.bills_match} of {d.meters}</span></li>
          </ul>
        </div>
      </div>
      <p className="cf-src">Sources: Corpoelec statements (via El Pitazo, Diario Primicia), The New York Times and SecurityWeek reporting on U.S. officials' accounts. The cyber role is reported, not independently confirmed.</p>
    </>
  );
}
