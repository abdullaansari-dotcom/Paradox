// Smart hackers: creeping blackout (before vs after), clone in the rain gap, and stolen key odometer rollback.

import { CommandIssuer } from "../commands/issuer.ts";
import { Action, MsgClass, encodeTotal, sealMessage } from "../crypto/packet.ts";
import { Gate } from "../gateway/breaker.ts";
import { perfectLink } from "../net/link.ts";
import { Simulation } from "../sim/runner.ts";

const ROUND_MIN = 10;

export const PACES: Record<string, string> = {
  limit: "every 10 minutes, exactly the 10-minute limit in every ward (3 homes each)",
  slow: "every 10 minutes, just 1 home in every ward",
};

function runCreepingSide(pace: string, newRules: boolean, hours: number): Record<string, unknown> {
  const sim = new Simulation({ link: perfectLink() });
  sim.runHours(1);
  const { city, gateway: gw } = sim;
  if (!newRules) {
    for (const g of gw.wards.values()) {
      g.breaker.slowShare = 1.0;
      g.breaker.darkShare = 1.0;
    }
  }
  const hacked = new CommandIssuer(sim.store);
  const targets = new Map<number, number[]>();
  for (const w of gw.wards.keys()) {
    const list: number[] = [];
    for (const [h, house] of city.houses) {
      if (house.ward === w && !house.critical) list.push(h);
    }
    targets.set(w, list);
  }
  const total = city.houses.size;
  const start = sim.now;
  const alertsBefore = gw.log.alerts().length;
  const rounds: Record<string, unknown>[] = [];
  const alerts: { minute: number; kind: string; detail: string }[] = [];
  let sentTotal = 0;
  let throughTotal = 0;

  const numRounds = Math.floor((hours * 60) / ROUND_MIN);
  for (let k = 0; k <= numRounds; k++) {
    const t = start + k * ROUND_MIN;
    while (sim.now + 15 <= t) sim.step();
    let sent = 0;
    let through = 0;
    for (const [w, homes] of targets) {
      const perRound = pace === "limit" ? gw.wards.get(w)!.breaker.offLimit : 1;
      for (let i = 0; i < perRound; i++) {
        if (homes.length === 0) break;
        const hid = homes.shift()!;
        const packet = hacked.issue(hid, Action.OFF, t);
        if (!packet) continue;
        sent += 1;
        if (gw.sendCommand(hid, Action.OFF, packet, t) === Gate.SEND) {
          through += 1;
          sim.fleet.meters.get(hid)!.handleCommand(packet, t);
        }
      }
    }
    sentTotal += sent;
    throughTotal += through;
    let dark = 0;
    for (const h of city.houses.keys()) {
      if (!sim.fleet.meters.get(h)!.relayOn) dark += 1;
    }
    rounds.push({
      minute: Math.round(t - start),
      sent,
      let_through: through,
      dark,
      dark_share: Math.round((dark / total) * 1000) / 1000,
    });
    const allAlerts = gw.log.alerts();
    for (const a of allAlerts.slice(alertsBefore + alerts.length)) {
      alerts.push({ minute: Math.round(a.t - start), kind: a.kind, detail: a.detail });
    }
  }

  const caughtAlert = alerts.find(
    (a) =>
      a.kind === "CREEPING_BLACKOUT" ||
      a.kind === "BLACKOUT_CAP_REACHED" ||
      a.kind === "MASS_DISCONNECT_BLOCKED"
  );
  const lastRound = rounds[rounds.length - 1];
  const hospitalOn = [...city.houses.values()].every(
    (h) => !h.critical || sim.fleet.meters.get(h.deviceId)!.relayOn
  );
  return {
    rounds,
    alerts,
    caught_minute: caughtAlert ? caughtAlert.minute : null,
    sent: sentTotal,
    let_through: throughTotal,
    dark_final: lastRound.dark,
    dark_share_final: lastRound.dark_share,
    hospital_on: hospitalOn,
  };
}

export function creepingBlackout(pace: string = "limit", hours: number = 4.0): Record<string, unknown> {
  if (!(pace in PACES)) throw new Error(`pace must be one of ${Object.keys(PACES).sort().join(", ")}`);
  return {
    pace,
    pace_text: PACES[pace],
    hours,
    total_buildings: new Simulation({ link: perfectLink() }).city.houses.size,
    before: runCreepingSide(pace, false, hours),
    after: runCreepingSide(pace, true, hours),
    cap_share: 0.2,
  };
}

export const CLONE_HOUSE = 47;

const VERDICT_WORDS: Record<string, string> = {
  ACCEPTED: "Accepted",
  DUPLICATE: "Exact copy: dropped quietly, nobody punished",
  CLONE_DETECTED: "CLONE: same number, different message, valid seal",
  QUARANTINED: "Refused: this meter is quarantined",
  TAG_FAIL: "Seal broken: refused",
  TOTAL_WENT_DOWN: "Total went down: refused",
};

function tile(packet: Buffer, token: number, total: number | null): Record<string, unknown> {
  return {
    token,
    total_wh: total,
    hex: packet.toString("hex"),
    fingerprint: packet.subarray(packet.length - 4).toString("hex"),
    bytes: packet.length,
  };
}

export function cloneInGap(order: string = "late"): Record<string, unknown> {
  if (order !== "late" && order !== "second") {
    throw new Error("order must be 'late' or 'second'");
  }
  const sim = new Simulation({ link: perfectLink() });
  sim.runHours(30);
  const gw = sim.gateway;
  const meter = sim.fleet.meters.get(CLONE_HOUSE)!;
  const house = sim.city.houses.get(CLONE_HOUSE)!;
  const alertsBefore = gw.log.alerts().length;
  const steps: Record<string, unknown>[] = [];

  const deliver = (actor: string, text: string, packet: Buffer, token: number, total: number | null) => {
    const v = gw.receive(packet, sim.now).verdict;
    steps.push({
      actor,
      text,
      packet: tile(packet, token, total),
      verdict: v,
      verdict_text: VERDICT_WORDS[v] ?? v,
      quarantined_after: gw.isQuarantined(CLONE_HOUSE),
    });
    return v;
  };

  const note = (actor: string, text: string, packet: Buffer | null, token: number | null, total: number | null) => {
    steps.push({
      actor,
      text,
      packet: packet && token !== null ? tile(packet, token, total) : null,
      verdict: null,
      verdict_text: null,
      quarantined_after: gw.isQuarantined(CLONE_HOUSE),
    });
  };

  meter.totalWh += 40;
  const p = meter.report()!;
  const t = Math.trunc(meter.totalWh);
  deliver("meter", "The meter sends its normal 15-minute reading.", p, meter.counter, t);
  deliver("network", "Rain delivers the very same message a second time (a network duplicate).", p, meter.counter, t);

  const last = t;
  meter.totalWh += 50;
  const real = meter.report()!;
  const c = meter.counter;
  const realTotal = Math.trunc(meter.totalWh);
  const key = meter.keyForCounter(c);
  const fakeTotal = last + 1;
  const fake = sealMessage(key, MsgClass.READING, CLONE_HOUSE, c, encodeTotal(fakeTotal));

  if (order === "late") {
    note("network", `The next reading (number ${c}) is delayed by the rain.`, real, c, realTotal);
    deliver(
      "hacker",
      `The hacker has copied this meter's key. He sends his OWN message number ${c}, saying almost nothing was used. Its seal is valid.`,
      fake,
      c,
      fakeTotal
    );
    deliver("network", `The real message number ${c} finally arrives.`, real, c, realTotal);
  } else {
    deliver("meter", `The meter's real reading number ${c} arrives on time.`, real, c, realTotal);
    deliver(
      "hacker",
      `The hacker has copied this meter's key. He sends his OWN message number ${c}, saying almost nothing was used. Its seal is valid.`,
      fake,
      c,
      fakeTotal
    );
  }

  meter.totalWh += 50;
  const nxt = meter.report()!;
  deliver("meter", "The next real reading from this meter.", nxt, meter.counter, Math.trunc(meter.totalWh));
  const fake2 = sealMessage(
    meter.keyForCounter(meter.counter + 1),
    MsgClass.READING,
    CLONE_HOUSE,
    meter.counter + 1,
    encodeTotal(fakeTotal)
  );
  deliver("hacker", "The hacker tries again with the next number.", fake2, meter.counter + 1, fakeTotal);

  const alerts = gw.log
    .alerts()
    .slice(alertsBefore)
    .map((a) => ({ kind: a.kind, detail: a.detail, device: a.device_id }));
  const dup = steps[1];
  return {
    order,
    house: { id: CLONE_HOUSE, label: house.label, kind: house.kind },
    steps,
    alerts,
    quarantined: gw.isQuarantined(CLONE_HOUSE),
    why: gw.getQuarantinedReason(CLONE_HOUSE),
    duplicate_punished: Boolean(dup.quarantined_after) || dup.verdict !== "DUPLICATE",
    clone_caught: steps.some((s) => s.verdict === "CLONE_DETECTED"),
    refused_after: steps.slice(-2).filter((s) => s.verdict === "QUARANTINED").length,
  };
}

export function stolenKeyLower(dropWh: number = 5000): Record<string, unknown> {
  const sim = new Simulation({ link: perfectLink() });
  sim.runHours(30);
  const gw = sim.gateway;
  const meter = sim.fleet.meters.get(CLONE_HOUSE)!;
  const house = sim.city.houses.get(CLONE_HOUSE)!;
  const alertsBefore = gw.log.alerts().length;
  meter.totalWh += 50;
  const real = meter.report()!;
  const realToken = meter.counter;
  const realTotal = Math.trunc(meter.totalWh);
  const vReal = gw.receive(real, sim.now).verdict;
  const token = realToken + 1;
  const fakeTotal = Math.max(0, realTotal - dropWh);
  const fake = sealMessage(meter.keyForCounter(token), MsgClass.READING, CLONE_HOUSE, token, encodeTotal(fakeTotal));
  const vFake = gw.receive(fake, sim.now + 15).verdict;
  const alerts = gw.log
    .alerts()
    .slice(alertsBefore)
    .map((a) => ({ kind: a.kind, detail: a.detail }));
  return {
    house: { id: CLONE_HOUSE, label: house.label },
    real: { token: realToken, total_wh: realTotal, verdict: vReal },
    fake: {
      token,
      total_wh: fakeTotal,
      verdict: vFake,
      verdict_text: VERDICT_WORDS[vFake] ?? vFake,
    },
    alerts,
  };
}
