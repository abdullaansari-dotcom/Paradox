// Phase 7: Attack Lab — 10 attacks (A1..A10) + CONTROL run on fresh simulated cities.

import { CommandIssuer } from "../commands/issuer.ts";
import { demoMasterKey, deriveDeviceKey } from "../crypto/keys.ts";
import {
  Action,
  ALARM_CODE_NAMES,
  CMD_RESULT_NAMES,
  HEADER_SIZE,
  MsgClass,
  TAG_BYTES,
  decodeAck,
  encodeTotal,
  openMessage,
  peekHeader,
  sealMessage,
} from "../crypto/packet.ts";
import { Gate } from "../gateway/breaker.ts";
import type { LinkConfig } from "../net/link.ts";
import { bengaluruRainLink, perfectLink } from "../net/link.ts";
import { SeededRng } from "../rng.ts";
import { Simulation } from "../sim/runner.ts";

export const VICTIM = 47;
export const THIEF = 17;
export const HOSPITAL = 1;

export interface Card {
  code: string;
  title: string;
  attacker: string;
  defence: string;
  reasons: Record<string, number>;
  alerts: string[];
  stopped: boolean;
  time_to_stop: string;
  stopped_by: string;
  notes: string[];
  visual: Record<string, unknown>;
}

const GATES = [
  "Is it a real message?",
  "Is it one of our meters?",
  "Is the meter blocked?",
  "Is it new (not a repeat)?",
  "Does the seal match?",
  "Is it arriving too fast?",
  "Does the number make sense?",
];

const GATE_OF: Record<string, number> = {
  MALFORMED: 1,
  BAD_VERSION: 1,
  BAD_CLASS: 1,
  UNKNOWN_DEVICE: 2,
  QUARANTINED: 3,
  DUPLICATE: 4,
  TOO_OLD: 4,
  TAG_FAIL: 5,
  EPOCH_TOO_FAR: 5,
  RETIRED_KEY: 5,
  CLONE_DETECTED: 5,
  RATE_LIMIT: 6,
  TOTAL_WENT_DOWN: 7,
  IMPOSSIBLE_JUMP: 7,
};

function gates(stop: number | null): { n: number; name: string; state: "pass" | "stop" | "skip" }[] {
  return GATES.map((name, idx) => {
    const n = idx + 1;
    const state = stop === null || n < stop ? "pass" : n === stop ? "stop" : "skip";
    return { n, name, state };
  });
}

function packetView(packet: Uint8Array, highlight: number[] = []): Record<string, unknown> {
  const h = peekHeader(packet);
  const seal = typeof h === "string" ? 4 : TAG_BYTES[h.msgClass];
  const n = packet.length;
  const parts = [
    { name: "Version", start: 0, end: 1, readable: true },
    { name: "Type", start: 1, end: 2, readable: true },
    { name: "Meter ID", start: 2, end: 4, readable: true },
    { name: "Token", start: 4, end: HEADER_SIZE, readable: true },
    { name: "Locked data", start: HEADER_SIZE, end: n - seal, readable: false },
    { name: "Seal", start: n - seal, end: n, readable: false },
  ];
  return {
    hex: Array.from(packet, (b) => b.toString(16).padStart(2, "0")),
    parts,
    highlight,
    size: n,
  };
}

function fresh(link?: LinkConfig): Simulation {
  return new Simulation({ link: link ?? perfectLink() });
}

function alertsList(sim: Simulation, since: number = -1): string[] {
  return sim.gateway.log
    .alerts()
    .filter((a) => a.t >= since)
    .map((a) => (a.device_id !== null ? `${a.kind} (#${a.device_id})` : a.kind));
}

function readingFrom(sim: Simulation, deviceId: number): Buffer {
  sim.step();
  const packet = sim.fleet.meters.get(deviceId)!.report();
  if (!packet) throw new Error("meter produced no reading");
  return packet;
}

function receiveAll(sim: Simulation, packets: Uint8Array[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of packets) {
    const v = sim.gateway.receive(p, sim.now).verdict;
    counts[v] = (counts[v] ?? 0) + 1;
  }
  return counts;
}

function ackResult(sim: Simulation, ackPacket: Buffer | null): string {
  if (!ackPacket) return "NO_ACK (ignored)";
  const opened = openMessage(ackPacket, sim.store.keyFor);
  if (!opened.payload) return "NO_ACK (ignored)";
  sim.gateway.receive(ackPacket, sim.now);
  return CMD_RESULT_NAMES[decodeAck(opened.payload).result];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function a1Eavesdrop(): Card {
  const sim = fresh();
  sim.runHours(2);
  const meter = sim.fleet.meters.get(VICTIM)!;
  const packet = readingFrom(sim, VICTIM);
  const plain = encodeTotal(Math.trunc(meter.totalWh));
  const visible = packet.includes(plain);
  const wrong = openMessage(packet, (h) => deriveDeviceKey(demoMasterKey(999), h.deviceId));
  const total = Math.trunc(meter.totalWh);
  const visual = {
    scene: "lock",
    try: `Listen to the radio and read how much electricity house #${VICTIM} uses.`,
    wanted: `House #${VICTIM} has used ${(total / 1000).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} kWh so far`,
    seen: Array.from(packet.subarray(HEADER_SIZE, HEADER_SIZE + plain.length), (b) =>
      b.toString(16).padStart(2, "0")
    ).join(" "),
    packet: packetView(
      packet,
      Array.from({ length: plain.length }, (_, i) => HEADER_SIZE + i)
    ),
    gates: null,
    stop_label: "Encryption (the lock)",
    stop_reason:
      "The usage number is locked. Without the meter's own key it is just random-looking bytes.",
    result: "Nothing learned: the attacker only sees that a meter spoke.",
  };
  return {
    code: "A1",
    title: "Eavesdrop",
    attacker: `Recorded house #${VICTIM}'s reading off the air to learn its usage (when is nobody home?).`,
    defence: `The ${plain.length}-byte total is encrypted: the real number ${total} Wh does not appear anywhere in the packet, and opening it with a guessed key fails.`,
    reasons: { PLAINTEXT_VISIBLE: visible ? 1 : 0, [wrong.reason]: 1 },
    alerts: [],
    stopped: !visible && !wrong.ok,
    time_to_stop: "always (nothing to read)",
    stopped_by: "Phase 2: AES-CCM lock",
    notes: [
      "Honest limit: the attacker still sees THAT a meter talks every 15 min, and its ID.",
      "Every reading is the same size, so size leaks nothing about usage.",
    ],
    visual,
  };
}

export function a2Tamper(): Card {
  const sim = fresh();
  sim.runHours(2);
  const original = readingFrom(sim, VICTIM);
  const packet = Buffer.from(original);
  packet[9] ^= 0x40;
  const verdicts = receiveAll(sim, [packet]);
  const visual = {
    scene: "packet",
    try: `Catch house #${VICTIM}'s reading in the air and change one bit to lower the bill.`,
    packet: packetView(packet, [9]),
    original: packetView(original, [9]),
    flip: {
      byte: 9,
      before: original[9].toString(16).padStart(2, "0"),
      after: packet[9].toString(16).padStart(2, "0"),
    },
    gates: gates(GATE_OF.TAG_FAIL),
    stop_label: GATES[GATE_OF.TAG_FAIL - 1],
    stop_reason: "The seal no longer matches the message: someone changed it on the way.",
    result: "Message thrown away. The next reading carries the true running total, so the bill is right.",
  };
  return {
    code: "A2",
    title: "Tamper in the air",
    attacker: `Caught house #${VICTIM}'s reading and flipped a bit to change its total.`,
    defence:
      "The seal no longer matches, so the gateway throws the message away. The real total arrives with the next reading (running totals), so no bill is changed.",
    reasons: verdicts,
    alerts: alertsList(sim),
    stopped: verdicts.TAG_FAIL === 1 && Object.keys(verdicts).length === 1,
    time_to_stop: "instant (same message)",
    stopped_by: "Phase 2: AES-CCM seal",
    notes: [],
    visual,
  };
}

export function a3FakeMeter(): Card {
  const sim = fresh();
  sim.runHours(1);
  const fakeKey = deriveDeviceKey(demoMasterKey(999), VICTIM);
  const fakes: Buffer[] = [sealMessage(fakeKey, MsgClass.READING, 999, 1, encodeTotal(5))];
  for (let i = 0; i < 5; i++) {
    fakes.push(sealMessage(fakeKey, MsgClass.READING, VICTIM, 1000 + i, encodeTotal(5)));
  }
  const verdicts = receiveAll(sim, fakes);
  const alerts = alertsList(sim);
  const f1 = fakes[1];
  const visual = {
    scene: "packet",
    try: `Build a fake meter and pretend to be house #${VICTIM}, reporting almost no usage.`,
    packet: packetView(
      f1,
      Array.from({ length: 4 }, (_, i) => f1.length - 4 + i)
    ),
    gates: gates(GATE_OF.TAG_FAIL),
    stop_label: GATES[GATE_OF.TAG_FAIL - 1],
    stop_reason: `The fake doesn't have house #${VICTIM}'s secret key, so its seal is wrong. A made-up meter ID (999) is stopped even earlier, at check 2.`,
    result: "All 6 fakes refused. Five wrong seals in an hour is a pattern: a human is alerted.",
  };
  return {
    code: "A3",
    title: "Fake meter (spoof)",
    attacker: `Built a fake device: one message from unknown ID 999, five pretending to be house #${VICTIM}, each with a guessed key and a tiny total.`,
    defence:
      "Unknown ID rejected at check 2. The impostor's seals fail (it doesn't have #47's key), and five failures in an hour is a pattern, so a human is alerted.",
    reasons: verdicts,
    alerts,
    stopped:
      verdicts.UNKNOWN_DEVICE === 1 &&
      verdicts.TAG_FAIL === 5 &&
      alerts.some((a) => a.includes("SEAL_GUESSING")),
    time_to_stop: "instant; alert on the 5th try",
    stopped_by: "Phase 2 keys + Phase 4 alert rules",
    notes: [],
    visual,
  };
}

export function a4ReplayReading(): Card {
  const sim = fresh();
  sim.runHours(2);
  const old = sim.fleet.meters.get(VICTIM)!.report()!;
  sim.gateway.receive(old, sim.now);
  const firstVerdict = sim.gateway.receive(old, sim.now).verdict;
  sim.runDays(1);
  const later = receiveAll(sim, [old, old, old]);
  const verdicts: Record<string, number> = { ...later };
  verdicts[firstVerdict] = (verdicts[firstVerdict] ?? 0) + 1;
  const alerts = alertsList(sim);
  const ward = sim.gateway.wardOf.get(VICTIM)!;
  const latest = sim.gateway.wards.get(ward)!.windows.get(VICTIM)?.highest ?? 0;
  const hdr = peekHeader(old);
  const oldToken = typeof hdr === "string" ? 0 : hdr.counter;
  const visual = {
    scene: "packet",
    try: `Record house #${VICTIM}'s low reading and play it back a day later to roll the bill back.`,
    packet: packetView(old, [4, 5, 6, 7]),
    token: { replayed: oldToken, latest },
    gates: gates(GATE_OF.TOO_OLD),
    stop_label: GATES[GATE_OF.TOO_OLD - 1],
    stop_reason: `Every message has a token number that only goes up. Token #${oldToken} was used long ago, so this copy is old news.`,
    result: "All 4 copies refused (1 duplicate, 3 too old). Three in an hour raises a replay alert.",
  };
  return {
    code: "A4",
    title: "Replay an old reading",
    attacker: `Recorded house #${VICTIM}'s low reading and played it back: once immediately, then three times a day later, hoping to roll the bill back.`,
    defence:
      "Immediately: same token, same bytes = DUPLICATE. A day later the token is far behind the window = TOO_OLD. Three in an hour = REPLAY_ATTACK alert.",
    reasons: verdicts,
    alerts,
    stopped:
      verdicts.DUPLICATE === 1 &&
      verdicts.TOO_OLD === 3 &&
      alerts.some((a) => a.includes("REPLAY_ATTACK")),
    time_to_stop: "instant",
    stopped_by: "Phase 4: anti-replay window",
    notes: [],
    visual,
  };
}

export function a5ReplayCommand(): Card {
  const sim = fresh();
  sim.runHours(1);
  const meter = sim.fleet.meters.get(VICTIM)!;
  const cityHall = new CommandIssuer(sim.store);
  const off = cityHall.issue(VICTIM, Action.OFF, sim.now)!;
  const offAck = meter.handleCommand(off, sim.now)!;
  cityHall.onAck(VICTIM, decodeAck(openMessage(offAck, sim.store.keyFor).payload!));
  const on = cityHall.issue(VICTIM, Action.ON, sim.now + 5)!;
  meter.handleCommand(on, sim.now + 5);
  const replayNow = ackResult(sim, meter.handleCommand(off, sim.now + 10));
  sim.runHours(3);
  const replayLate = ackResult(sim, meter.handleCommand(off, sim.now));
  const visual = {
    scene: "packet",
    try: `Record a real, sealed OFF command for house #${VICTIM} and play it again later to cut their power.`,
    packet: packetView(off, [4, 5, 6, 7]),
    gates: null,
    stop_label: "The meter's own safety rules",
    stop_reason:
      "The meter remembers the last command token it obeyed. An older token is a replay, and every command expires after 10 minutes anyway.",
    result: "Power stays ON. The seal was genuine, but the command was old.",
    steps: [
      { label: "Real OFF (bill unpaid)", state: "pass" },
      { label: "Real ON (bill paid)", state: "pass" },
      { label: "Replayed OFF, 10 min later", state: "stop", why: replayNow },
      { label: "Replayed OFF, 3 h later", state: "stop", why: replayLate },
    ],
  };
  return {
    code: "A5",
    title: "Replay a command",
    attacker: `Recorded a real, sealed OFF sent to house #${VICTIM}. After power was restored, played it again (10 min later and 3 hours later) to cut their power.`,
    defence:
      "The meter remembers the last command token: an older one is REPLAY. Commands are also only valid for 10 minutes. The power stays ON.",
    reasons: { [`meter: ${replayNow}`]: 1, [`meter (3 h later): ${replayLate}`]: 1 },
    alerts: alertsList(sim),
    stopped: meter.relayOn && replayNow === "REPLAY",
    time_to_stop: "instant",
    stopped_by: "Phase 5: command token + expiry",
    notes: [],
    visual,
  };
}

export function a6MassDisconnect(): Card {
  const sim = fresh();
  sim.runHours(1);
  const hacked = new CommandIssuer(sim.store);
  const gatesCounter: Record<string, number> = {};
  for (const hid of sim.city.houses.keys()) {
    const packet = hacked.issue(hid, Action.OFF, sim.now)!;
    const gate = sim.gateway.sendCommand(hid, Action.OFF, packet, sim.now);
    gatesCounter[gate] = (gatesCounter[gate] ?? 0) + 1;
    if (gate === Gate.SEND) {
      sim.fleet.meters.get(hid)!.handleCommand(packet, sim.now);
    }
  }
  let dark = 0;
  for (const hid of sim.city.houses.keys()) {
    if (!sim.fleet.meters.get(hid)!.relayOn) dark += 1;
  }
  const hospitalOn = sim.fleet.meters.get(HOSPITAL)!.relayOn;
  const total = sim.city.houses.size;
  const letThrough = gatesCounter[Gate.SEND] ?? 0;
  const ward = sim.gateway.wards.values().next().value!.breaker;
  const rules = [
    {
      rule: `Max ${ward.offLimit} homes OFF per ward in any 10 minutes (5%)`,
      hit: sim.gateway.breaker.tripped,
      note: "This attack hits it at once. Everything over waits for a supervisor.",
    },
    {
      rule: `Max ${ward.slowLimit} per ward in any hour (10%)`,
      hit: false,
      note: "Stops a patient hacker who stays just under rule 1 (Proof, Hacker 2).",
    },
    {
      rule: `Never more than ${ward.darkCap} per ward kept OFF (20%)`,
      hit: false,
      note: "A hard ceiling, however slowly he goes.",
    },
  ];
  const visual = {
    scene: "breaker",
    try: `Take over the control room and switch off all ${total} buildings at once.`,
    gates: null,
    stop_label: "Circuit breaker at each ward gateway",
    stop_reason:
      "Every ward gateway has 3 rules: at most 5% of its homes OFF in any 10 minutes (3 homes), " +
      "at most 10% in any hour (6), and never more than 20% kept OFF (12). An all-at-once " +
      "attack hits the 10-minute rule first; anything over waits for a supervisor. " +
      "The hospital needs a second officer.",
    result: `${dark} buildings dark instead of ${total}.`,
    counts: [
      { label: "OFF commands sent", value: total, tone: "bad" },
      { label: "let through", value: letThrough, tone: "warn" },
      { label: "held for a supervisor", value: total - letThrough, tone: "ok" },
      { label: "actually dark", value: dark, tone: "warn" },
    ],
    hospital_on: hospitalOn,
    rules,
  };
  const reasons: Record<string, number> = { "houses dark": dark };
  for (const [k, v] of Object.entries(gatesCounter)) reasons[`gateway: ${k}`] = v;
  return {
    code: "A6",
    title: "Hacked control room: mass blackout",
    attacker: `Took over the control server and sent a perfectly sealed OFF to all ${total} buildings.`,
    defence:
      `Each ward's gateway let only 5% of its homes through in 10 min (3 per ward, ${letThrough} across the 3 wards), ` +
      `held the rest for a supervisor and raised an alert. Two more rules stop a slower attacker: max 10% per hour and ` +
      `never more than 20% OFF (see Proof, Hacker 2). The hospital refused: one operator can't cut it. ${dark} homes went dark instead of ${total}.`,
    reasons,
    alerts: alertsList(sim),
    stopped: dark <= sim.gateway.breaker.offLimit && hospitalOn,
    time_to_stop: "instant",
    stopped_by: "Phase 5: circuit breaker + two-person rule",
    notes: ["'Authenticated' is not the same as 'safe': every one of these commands had a valid seal."],
    visual,
  };
}

export function a7CapturedMeter(): Card {
  const sim = fresh();
  sim.runDays(2);
  const start = sim.now;
  sim.steal(THIEF, 0.7);
  let hours = 0;
  const tid = sim.city.houses.get(THIEF)!.transformerId;
  const series: Record<string, unknown>[] = [];
  while (!sim.gateway.isQuarantined(THIEF) && hours < 48) {
    const reports = sim.runHours(1);
    hours += 1;
    for (const r of reports) {
      if (r.transformerId === tid && r.status !== "UNCERTAIN" && r.status !== "INCOMPLETE") {
        series.push({
          hour: hours,
          sent_kwh: round2(r.sentKwh),
          reported_kwh: round2(r.housesKwh),
          expected_loss_kwh: round2(r.expectedLossKwh),
          blamed: r.blamed.some(([h]) => h === THIEF),
        });
      }
    }
    if (series.length > 0) {
      series[series.length - 1].trust = Math.round(sim.gateway.trust.getScore(THIEF) * 10) / 10;
    }
  }
  const rows = sim.gateway.log.forDevice(THIEF).filter((r) => r.t >= start);
  const cryptoOk = rows.filter((r) => r.accepted && r.reason === "ACCEPTED").length;
  const caught = sim.gateway.getQuarantinedReason(THIEF) === "TRUST_LOW";
  const innocents = sim.gateway.trust
    .allStatuses()
    .filter(([h, s]) => h !== THIEF && s !== "TRUSTED");
  const visual = {
    scene: "theft",
    try: `The owner of house #${THIEF} rigs his own meter to report only 30% of what he uses. Same key, perfect seals.`,
    gates: gates(null),
    stop_label: "Transformer witness (physics)",
    stop_reason:
      "All 7 checks say 'genuine', because the seal really is valid. But the transformer " +
      "sent more energy than its homes reported, and #17's drop explains the gap.",
    result: `House #${THIEF} quarantined after ${hours} hours. No honest home was blamed.`,
    series,
    thief: THIEF,
    transformer: sim.city.transformers.get(tid)!.label,
    suspect_below: 40,
    quarantine_below: 20,
  };
  return {
    code: "A7",
    title: "Owner rigs his own meter (valid key, lies)",
    attacker: `House #${THIEF}'s owner made his meter report only 30% of what he really uses. Same key, perfect seals, fresh tokens: every crypto check says 'genuine'.`,
    defence:
      `Crypto accepted all ${cryptoOk} of his lying readings. Physics did not: transformer W1-T2 ` +
      `sent more than its houses reported, and #17's drop explained the gap, hour after hour. Trust fell to SUSPECT, then QUARANTINED.`,
    reasons: {
      "crypto: ACCEPTED": cryptoOk,
      "witness: blamed hours": sim.gateway.trust.getBlames(THIEF),
    },
    alerts: alertsList(sim, start),
    stopped: caught && innocents.length === 0,
    time_to_stop: caught ? `${hours} h` : "not caught in 48 h",
    stopped_by: "Phase 6: transformer witness + trust score",
    notes: [
      "Small thieves (10-30%) hide in one hour's normal wobble; Phase 6b multi-day tracking observes the homes on a flagged transformer for days to name them (see the Proof tab).",
      "Many thieves on one transformer: each builds up his own evidence over days (Phase 6b).",
    ],
    visual,
  };
}

export function a8Flood(): Card {
  const sim = fresh();
  sim.runHours(1);
  const rng = new SeededRng(7);
  const junk: Uint8Array[] = [];
  for (let i = 0; i < 500; i++) junk.push(rng.randBytes(rng.randint(1, 40)));
  const key = deriveDeviceKey(demoMasterKey(999), VICTIM);
  const nxt = sim.fleet.meters.get(VICTIM)!.counter + 1;
  for (let i = 0; i < 500; i++) {
    junk.push(sealMessage(key, MsgClass.READING, VICTIM, nxt + (i % 60), encodeTotal(1)));
  }
  const t0 = performance.now();
  const verdicts = receiveAll(sim, junk);
  const burstMs = performance.now() - t0;
  const cryptoRuns = verdicts.TAG_FAIL ?? 0;
  sim.runHours(1);
  const real: Record<string, number> = {};
  for (const d of sim.lastDecisions) {
    if (d.deviceId === VICTIM) {
      real[d.verdict] = (real[d.verdict] ?? 0) + 1;
    }
  }
  const victimOk = (real.ACCEPTED ?? 0) > 0 && (real.RATE_LIMIT ?? 0) === 0;
  const alerts = alertsList(sim);
  const byGate = new Map<number, number>();
  for (const [verdict, n] of Object.entries(verdicts)) {
    const g = GATE_OF[verdict] ?? 0;
    byGate.set(g, (byGate.get(g) ?? 0) + n);
  }
  const visual = {
    scene: "flood",
    try: `Fire ${junk.length} messages at the gateway in one burst, half of them pretending to be house #${VICTIM}, to choke it and silence the real meter.`,
    gates: gates(null).map((g) => ({ ...g, stopped: byGate.get(g.n) ?? 0 })),
    stop_label: "Cheapest checks first + seal before ticket (v5)",
    stop_reason:
      `Junk dies at the first, cheapest checks. The fakes die at the seal: they never spend house #${VICTIM}'s tickets, so the real meter still gets through.`,
    result:
      `${cryptoRuns} fakes broke at the seal in ${burstMs.toFixed(0)} ms for the whole burst. ` +
      `House #${VICTIM}'s real reading: accepted. Seal-guessing alerts raised.`,
    counts: [...byGate.entries()]
      .filter(([g]) => g > 0)
      .sort((a, b) => a[0] - b[0])
      .map(([g, n]) => ({ label: `stopped at check ${g}`, value: n, tone: "ok" })),
    total: junk.length,
  };
  return {
    code: "A8",
    title: "Flood the gateway",
    attacker: `Fired ${junk.length} messages in one burst: 500 random junk, 500 well-formed fakes as house #${VICTIM}.`,
    defence:
      `Cheap checks first: junk dies at the format/version/ID checks without any crypto. v5: the ` +
      `${cryptoRuns} fakes reach the seal check and all fail there (the whole burst took ${burstMs.toFixed(0)} ms), ` +
      `so they never spend house #${VICTIM}'s rate-limit tickets. The real meter's next reading was ` +
      `${victimOk ? "accepted" : "NOT accepted"}.`,
    reasons: verdicts,
    alerts,
    stopped: victimOk && (verdicts.ACCEPTED ?? 0) === 0 && alerts.some((a) => a.includes("SEAL_GUESSING")),
    time_to_stop: "instant",
    stopped_by: "v5: seal before ticket + ward-wide broken-seal watch",
    notes: [
      "v4 spent the ticket BEFORE the seal: this same flood silenced the real meter (red team R02). Fixed in v5.",
      "Honest limit: a flood big enough to overload the gateway's processor is radio jamming, outside what any message format can stop.",
    ],
    visual,
  };
}

export function a9Blackout(): Card {
  const sim = fresh();
  sim.runDays(1);
  const cityHall = new CommandIssuer(sim.store);
  const stuck = cityHall.issue(VICTIM, Action.OFF, sim.now)!;
  sim.link.down = true;
  sim.runHours(2);
  sim.link.down = false;
  const lateResult = ackResult(sim, sim.fleet.meters.get(VICTIM)!.handleCommand(stuck, sim.now));
  sim.runHours(4);
  const meterTotal = Math.trunc(sim.fleet.meters.get(VICTIM)!.totalWh);
  const latest = sim.gateway.latestTotal(VICTIM);
  const healed = latest !== null && Math.abs(latest[1] - meterTotal) < 1;
  const statuses: Record<string, number> = {};
  for (const r of sim.reports) {
    if (r.hour >= 24) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  }
  const timeline = [];
  for (let h = 24; h < 31; h++) {
    const st: Record<string, number> = {};
    for (const r of sim.reports) {
      if (r.hour === h) st[r.status] = (st[r.status] ?? 0) + 1;
    }
    timeline.push({ hour: h - 24, statuses: st });
  }
  const alerts = alertsList(sim);
  const reasons: Record<string, number> = {
    "meter: late command": lateResult === "EXPIRED" ? 1 : 0,
    "bill matches meter after blackout": healed ? 1 : 0,
  };
  for (const [k, v] of Object.entries(statuses)) reasons[`witness: ${k}`] = v;
  const visual = {
    scene: "blackout",
    try: "Cut the radio network for 2 hours, right after a command was sent.",
    gates: null,
    stop_label: "Running totals + command expiry",
    stop_reason:
      "Each reading is a running total (like a car's odometer), so the first reading after the blackout carries everything. The late command has expired.",
    result: "Bill matches the meter. Blind hours marked UNCERTAIN, no false theft alarm.",
    timeline,
    late_command: lateResult,
    bill_matches: healed,
  };
  return {
    code: "A9",
    title: "Network blackout (2 hours)",
    attacker: "Cut the radio network for 2 hours, right after a command was sent.",
    defence:
      "Readings sent during the blackout are lost, but the first reading after it carries the full " +
      "running total, so no energy goes missing from anyone's bill. The witness marks the blind hours " +
      "UNCERTAIN instead of shouting 'theft'. The stuck command arrives 2 hours late and is refused as EXPIRED.",
    reasons,
    alerts,
    stopped: healed && lateResult === "EXPIRED" && alerts.length === 0,
    time_to_stop: "self-heals on the next reading",
    stopped_by: "Phase 3 running totals + Phase 5 expiry + Phase 6 error bars",
    notes: [
      "Honest scope: this is a meter-to-gateway blackout. A queue for gateway-to-cloud sync is not built.",
    ],
    visual,
  };
}

export function a10OpenCover(): Card {
  const sim = fresh();
  sim.runHours(1);
  const meter = sim.fleet.meters.get(VICTIM)!;
  const alarm = meter.openCover()!;
  const d = sim.gateway.receive(alarm, sim.now);
  const keyLeft = meter.flash.key !== null || meter.flash.commandKey !== null;
  const after = meter.report();
  const alarmName = d.alarm ? ALARM_CODE_NAMES[d.alarm] : "";
  const visual = {
    scene: "cover",
    try: `Open house #${VICTIM}'s meter to pull out its secret key.`,
    packet: packetView(alarm, []),
    gates: gates(null),
    stop_label: "Tamper switch in the meter",
    stop_reason: "Opening the cover trips a switch: the meter seals one last ALARM, then wipes its keys.",
    result: "The thief gets an empty box. The gateway quarantines the meter.",
    keys: { before: "KEY PRESENT", after: keyLeft ? "STILL THERE" : "WIPED" },
  };
  return {
    code: "A10",
    title: "Open the meter cover",
    attacker: `Opened house #${VICTIM}'s meter to pull out its secret key.`,
    defence:
      "The tamper switch fired: the meter sealed one last ALARM, then wiped both keys. The gateway accepted the alarm and quarantined the meter. The thief gets an empty box.",
    reasons: {
      [`gateway: ${d.verdict} (${alarmName})`]: 1,
      "keys left in meter": keyLeft ? 1 : 0,
      "readings after opening": after !== null ? 1 : 0,
    },
    alerts: alertsList(sim),
    stopped: !keyLeft && after === null && sim.gateway.isQuarantined(VICTIM),
    time_to_stop: "instant",
    stopped_by: "Phase 3 tamper switch + Phase 4 quarantine",
    notes: [],
    visual,
  };
}

export function controlRun(): Card {
  const sim = fresh(bengaluruRainLink());
  sim.runDays(1);
  const s = sim.link.stats;
  const alerts = alertsList(sim);
  const reasons: Record<string, number> = {};
  for (const r of sim.reports) reasons[r.status] = (reasons[r.status] ?? 0) + 1;
  const visual = {
    scene: "quiet",
    try: "No attack. A normal rainy day: messages dropped, repeated, damaged and late.",
    gates: null,
    stop_label: "Every layer, quietly",
    stop_reason:
      "Damaged messages fail the seal, repeats are spotted, late ones are put in the right hour, and unclear hours are skipped instead of judged.",
    result: "No alarms, nobody blamed. This proves the alarms come from attacks, not from noise.",
    counts: [
      { label: "dropped", value: s.dropped, tone: "info" },
      { label: "repeated", value: s.duplicated, tone: "info" },
      { label: "damaged", value: s.corrupted, tone: "info" },
      { label: "late", value: s.delayed, tone: "info" },
      { label: "alarms", value: alerts.length, tone: "ok" },
    ],
  };
  return {
    code: "CONTROL",
    title: "No attack (rainy day)",
    attacker: "Nothing. A normal day on a bad network: drops, duplicates, corrupted and late messages.",
    defence: `Network chaos (${s.dropped} dropped, ${s.duplicated} duplicated, ${s.corrupted} corrupted, ${s.delayed} late) was rejected or healed quietly. Nobody was alerted or blamed.`,
    reasons,
    alerts,
    stopped: alerts.length === 0,
    time_to_stop: "-",
    stopped_by: "all phases, quietly",
    notes: ["This is what proves the alarms above come from attacks, not from noise."],
    visual,
  };
}

export const ATTACKS: Record<string, () => Card> = {
  A1: a1Eavesdrop,
  A2: a2Tamper,
  A3: a3FakeMeter,
  A4: a4ReplayReading,
  A5: a5ReplayCommand,
  A6: a6MassDisconnect,
  A7: a7CapturedMeter,
  A8: a8Flood,
  A9: a9Blackout,
  A10: a10OpenCover,
  CONTROL: controlRun,
};

export function runAttack(code: string): Card {
  const fn = ATTACKS[code.toUpperCase()];
  if (!fn) throw new Error(`unknown attack ${code}`);
  return fn();
}

export function runAllAttacks(): Card[] {
  return Object.values(ATTACKS).map((fn) => fn());
}
