// Prepare the demo city and recorded Proof stories using the real simulation engine.

import { a8Flood, runAllAttacks } from "./attacks/lab.ts";
import { cloneInGap, creepingBlackout, stolenKeyLower } from "./attacks/smart.ts";
import { Action } from "./crypto/packet.ts";
import { LiveCity } from "./live.ts";

const SLOTS_PER_DAY = 96;
const LEARN_DAYS = 3;
const FRACTION = 0.2;
const WATCH_DAYS: Record<number, number> = { 5: 4, 1: 5 };
const BLACKOUT_PACES = ["limit", "slow"] as const;
const BLACKOUT_HOURS = 4.0;
const CLONE_ORDERS = ["late"] as const;

export interface DemoBundle {
  city: LiveCity;
  recorded: Record<string, unknown>;
}

function formatMadeAt(): string {
  const d = new Date();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${dd} ${months[d.getMonth()]} ${d.getFullYear()} ${hh}:${mm}`;
}

export function hourlyPattern(city: LiveCity, seen: Map<number, number[]>): Record<string, unknown> {
  const perHour = SLOTS_PER_DAY / 24;
  const homes: Record<string, unknown>[] = [];
  for (const [h, totals] of seen) {
    const used: number[] = [0];
    for (let i = 1; i < totals.length; i++) {
      used.push(totals[i] - totals[i - 1]);
    }
    const days: number[][] = [];
    for (let d = 0; d < LEARN_DAYS; d++) {
      const dayHours: number[] = [];
      for (let hr = 0; hr < 24; hr++) {
        let sum = 0;
        const start = d * SLOTS_PER_DAY + hr * perHour;
        for (let k = start; k < start + perHour; k++) {
          sum += used[k] ?? 0;
        }
        dayHours.push(sum);
      }
      days.push(dayHours);
    }
    const house = city.sim.city.houses.get(h)!;
    homes.push({ id: h, label: house.label, kind: house.kind, days });
  }
  return { learn_days: LEARN_DAYS, homes };
}

export function thievesCity(homes: number, patternOut?: Record<string, unknown>): LiveCity {
  const city = new LiveCity();
  const street = city.sim.city.transformers.get(LiveCity.DEMO_TRANSFORMER)!.houseIds;
  const ordinary = street.filter((h) => !city.sim.city.houses.get(h)!.critical);
  const watch = ordinary.slice(homes, homes + 3);
  const seen = new Map<number, number[]>();
  for (const h of watch) seen.set(h, []);

  for (let i = 0; i < LEARN_DAYS * SLOTS_PER_DAY; i++) {
    city.tick();
    for (const h of watch) {
      const latest = city.gateway.latestTotal(h);
      const arr = seen.get(h)!;
      arr.push(latest ? latest[1] : arr.length > 0 ? arr[arr.length - 1] : 0);
    }
  }
  if (patternOut) {
    Object.assign(patternOut, hourlyPattern(city, seen));
  }
  city.startSlowThieves(null, homes, FRACTION);
  const days = WATCH_DAYS[homes] ?? 4;
  for (let d = 0; d < days; d++) {
    for (let s = 0; s < SLOTS_PER_DAY; s++) {
      city.tick();
    }
  }
  return city;
}

export function attackLabSummary(): Record<string, unknown>[] {
  return runAllAttacks().map((c) => ({
    code: c.code,
    title: c.title,
    stopped: c.stopped,
    time_to_stop: c.time_to_stop,
    stopped_by: c.stopped_by,
    alerts: [...new Set(c.alerts)].sort(),
    reasons: c.reasons,
    stop_reason: (c.visual.stop_reason as string) ?? "",
  }));
}

export function emergencyTries(): Record<string, unknown> {
  const live = new LiveCity();
  live.sim.runHours(2);
  const reason = (r: Record<string, unknown>): string | null => {
    const last = r.last as { wards?: { ok: boolean; reason: string }[] } | null;
    if (!last?.wards) return null;
    const bad = last.wards.find((w) => !w.ok);
    return bad ? bad.reason : null;
  };

  live.emergencyNew();
  live.emergencySign("PRESIDENT");
  live.emergencySign("PRIME_MINISTER");
  const two = live.emergencyExecute();

  live.emergencySign("HOME_MINISTER");
  const forged = live.emergencyExecute("HOME_MINISTER");
  const genuine = live.emergencyExecute();

  const houses = live.sim.city.houses;
  const offSet = live.gateway.switchedOff;
  const ordinary = [...houses.values()].filter((x) => !x.critical).map((x) => x.deviceId);
  const dark = ordinary.filter((h) => offSet.has(h)).length;
  const criticalOn = [...houses.values()].filter((x) => x.critical && !offSet.has(x.deviceId)).length;

  live.emergencyLift();
  const replay = live.emergencyExecute(null, true);

  const twoOk = Boolean((two.last as { ok?: boolean } | null)?.ok);
  const forgedOk = Boolean((forged.last as { ok?: boolean } | null)?.ok);
  const replayOk = Boolean((replay.last as { ok?: boolean } | null)?.ok);
  const genuineOk = Boolean((genuine.last as { ok?: boolean } | null)?.ok);

  return {
    two_keys: reason(two),
    forged: reason(forged),
    replay: reason(replay),
    fakes_refused: !(twoOk || forgedOk || replayOk),
    genuine_ok: genuineOk,
    dark,
    ordinary: ordinary.length,
    critical_on: criticalOn,
  };
}

function massOff(live: LiveCity, homes: number[]): Record<string, unknown> {
  const gates = new Map<string, number>();
  for (const hid of homes) {
    const res = live.command(hid, Action.OFF, 1);
    const gate = String(res.gate);
    gates.set(gate, (gates.get(gate) ?? 0) + 1);
  }
  for (let i = 0; i < 2; i++) live.tick();
  const offSet = live.gateway.switchedOff;
  const dark = homes.filter((h) => offSet.has(h)).length;
  const tripped: number[] = [];
  for (const [w, g] of live.gateway.wards) {
    if (g.breaker.tripped) tripped.push(w);
  }
  tripped.sort((a, b) => a - b);
  const alerts = [...new Set(live.gateway.log.alerts().map((a) => a.kind))].sort();
  return {
    ordered: homes.length,
    sent: gates.get("SEND") ?? 0,
    held: gates.get("HELD") ?? 0,
    dark,
    dark_share: Math.round((dark / Math.max(1, homes.length)) * 1000) / 1000,
    tripped_wards: tripped,
    alerts,
  };
}

export function caseFiles(rec: Record<string, unknown>): Record<string, unknown> {
  // Ukraine 2015
  let live = new LiveCity();
  live.sim.runHours(2);
  let houses = live.sim.city.houses;
  const ordinary = [...houses.values()].filter((x) => !x.critical).map((x) => x.deviceId);
  const hospital = [...houses.values()].find((x) => x.kind === "hospital")!.deviceId;
  const hosp = live.command(hospital, Action.OFF, 1);
  const mass = massOff(live, ordinary);
  const flood = a8Flood();
  const blackoutRec = rec.blackout as Record<string, Record<string, unknown>>;
  const slow = blackoutRec.slow;
  const slowBefore = slow.before as { dark_share_final: number };
  const slowAfter = slow.after as { dark_share_final: number };

  const ukraine = {
    mass,
    hospital: {
      name: houses.get(hospital)!.name,
      status: hosp.status,
      still_on: !live.gateway.switchedOff.has(hospital),
    },
    patient: {
      hours: slow.hours,
      without: slowBefore.dark_share_final,
      with: slowAfter.dark_share_final,
      cap: slow.cap_share,
    },
    flood: {
      fired: flood.visual.total,
      reached_seal: flood.reasons.TAG_FAIL ?? 0,
      flood_alert: flood.alerts.some((a) => a.includes("SEAL_GUESSING")),
      victim_ok: flood.stopped,
    },
    emergency: rec.emergency,
    total_homes: ordinary.length,
  };

  // Caracas 2026
  live = new LiveCity();
  live.sim.runDays(3);
  houses = live.sim.city.houses;
  const capital = [...houses.values()]
    .filter((x) => x.ward === 1 && !x.critical)
    .map((x) => x.deviceId);
  const concentrated = massOff(live, capital);

  live = new LiveCity();
  live.sim.runDays(3);
  houses = live.sim.city.houses;
  const casesBefore = new Set(
    live
      .cases()
      .filter((c) => Boolean(c.open))
      .map((c) => c.transformer_id as number)
  );
  const alertsBefore = live.gateway.log.alerts().length;
  live.emergencyNew();
  live.emergencySign("PRESIDENT");
  live.emergencySign("PRIME_MINISTER");
  live.emergencySign("HOME_MINISTER");
  live.emergencyExecute();
  const dark = live.emergencyDark.size;
  const darkHours = 36;
  for (let i = 0; i < darkHours * 4; i++) live.tick();

  const casesAfter = new Set(
    live
      .cases()
      .filter((c) => Boolean(c.open))
      .map((c) => c.transformer_id as number)
  );
  let newCases = 0;
  for (const tid of casesAfter) if (!casesBefore.has(tid)) newCases += 1;

  const falseAlerts = live.gateway.log
    .alerts()
    .slice(alertsBefore)
    .filter((a) => a.kind !== "NATIONAL_EMERGENCY")
    .map((a) => a.kind);

  const offSetNow = live.gateway.switchedOff;
  const criticalOn = [...houses.values()].filter((x) => x.critical && !offSetNow.has(x.deviceId)).length;

  live.emergencyLift();
  const batches: number[] = [];
  let minutes = 0;
  while (
    (live.restoring.length > 0 || [...live.emergencyDark].some((h) => live.gateway.switchedOff.has(h))) &&
    minutes < 24 * 60
  ) {
    const before = [...houses.keys()].filter((h) => live.gateway.switchedOff.has(h)).length;
    live.tick();
    minutes += 15;
    const after = [...houses.keys()].filter((h) => live.gateway.switchedOff.has(h)).length;
    batches.push(before - after);
  }
  const stillDark = [...houses.keys()].filter((h) => live.gateway.switchedOff.has(h)).length;
  for (let i = 0; i < 4; i++) live.tick();

  let billsOk = 0;
  for (const h of houses.keys()) {
    const g = live.gateway.latestTotal(h);
    const m = live.sim.fleet.meters.get(h)!.totalWh;
    if (g !== null && Math.abs(g[1] - m) < 1) billsOk += 1;
  }

  const venezuela = {
    capital: concentrated,
    capital_homes: capital.length,
    dark,
    dark_hours: darkHours,
    new_theft_cases: newCases,
    false_alerts: falseAlerts,
    critical_on: criticalOn,
    restore: {
      minutes,
      biggest_batch: batches.length > 0 ? Math.max(...batches) : 0,
      still_dark: stillDark,
      steps: batches.filter((b) => b > 0),
    },
    bills_match: billsOk,
    meters: houses.size,
  };

  return { ukraine, venezuela };
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function thievesCityAsync(homes: number, patternOut?: Record<string, unknown>): Promise<LiveCity> {
  const city = new LiveCity();
  const street = city.sim.city.transformers.get(LiveCity.DEMO_TRANSFORMER)!.houseIds;
  const ordinary = street.filter((h) => !city.sim.city.houses.get(h)!.critical);
  const watch = ordinary.slice(homes, homes + 3);
  const seen = new Map<number, number[]>();
  for (const h of watch) seen.set(h, []);

  for (let i = 0; i < LEARN_DAYS * SLOTS_PER_DAY; i++) {
    city.tick();
    for (const h of watch) {
      const latest = city.gateway.latestTotal(h);
      const arr = seen.get(h)!;
      arr.push(latest ? latest[1] : arr.length > 0 ? arr[arr.length - 1] : 0);
    }
    if (i % 24 === 23) await yieldEventLoop();
  }
  if (patternOut) {
    Object.assign(patternOut, hourlyPattern(city, seen));
  }
  city.startSlowThieves(null, homes, FRACTION);
  const days = WATCH_DAYS[homes] ?? 4;
  for (let d = 0; d < days; d++) {
    for (let s = 0; s < SLOTS_PER_DAY; s++) {
      city.tick();
      if (s % 24 === 23) await yieldEventLoop();
    }
  }
  return city;
}

export async function buildDemoAsync(log: (msg: string) => void = console.log): Promise<DemoBundle> {
  const t0 = performance.now();
  log("[demo_prep] Preparing demo city and recorded stories (non-blocking)...");
  const pattern: Record<string, unknown> = {};
  const city = await thievesCityAsync(5, pattern);
  const one = await thievesCityAsync(1);

  const blackout: Record<string, unknown> = {};
  for (const pace of BLACKOUT_PACES) {
    blackout[pace] = creepingBlackout(pace, BLACKOUT_HOURS);
    await yieldEventLoop();
  }
  const clone: Record<string, unknown> = {};
  for (const order of CLONE_ORDERS) {
    clone[order] = cloneInGap(order);
    await yieldEventLoop();
  }
  const attacks = attackLabSummary();
  await yieldEventLoop();
  const em = emergencyTries();
  await yieldEventLoop();

  const recorded: Record<string, unknown> = {
    made_at: formatMadeAt(),
    pattern,
    thieves: { "5": city.slowThievesView(), "1": one.slowThievesView() },
    blackout,
    stolen_key: stolenKeyLower(),
    clone,
    attack_lab: attacks,
    emergency: em,
  };
  await yieldEventLoop();
  recorded.cases = caseFiles(recorded);
  log(`[demo_prep] Demo ready in ${((performance.now() - t0) / 1000).toFixed(2)}s`);
  return { city, recorded };
}

export function buildDemo(log: (msg: string) => void = console.log): DemoBundle {
  const t0 = performance.now();
  log("[demo_prep] Preparing demo city and recorded stories...");
  const pattern: Record<string, unknown> = {};
  const city = thievesCity(5, pattern);
  const one = thievesCity(1);

  const blackout: Record<string, unknown> = {};
  for (const pace of BLACKOUT_PACES) {
    blackout[pace] = creepingBlackout(pace, BLACKOUT_HOURS);
  }
  const clone: Record<string, unknown> = {};
  for (const order of CLONE_ORDERS) {
    clone[order] = cloneInGap(order);
  }

  const recorded: Record<string, unknown> = {
    made_at: formatMadeAt(),
    pattern,
    thieves: { "5": city.slowThievesView(), "1": one.slowThievesView() },
    blackout,
    stolen_key: stolenKeyLower(),
    clone,
    attack_lab: attackLabSummary(),
    emergency: emergencyTries(),
  };
  recorded.cases = caseFiles(recorded);
  log(`[demo_prep] Demo ready in ${((performance.now() - t0) / 1000).toFixed(2)}s`);
  return { city, recorded };
}

export function freshDemoCity(): LiveCity {
  return thievesCity(5);
}
