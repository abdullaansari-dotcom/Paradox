// Phase 6: Transformer Witness — physics-based hourly energy balance, adaptive LossModel, and Habits.

import type { ReadingBook } from "./readings.ts";
import type { TrackerEvent } from "./tracker.ts";
import { Tracker } from "./tracker.ts";

export const SLOTS_PER_HOUR = 4;
export const GRACE_SLOTS = 3;
export const GIVE_UP_SLOTS = 12;

export const PRIOR_LOSS = 0.0375;
export const PRIOR_TOLERANCE = 0.016;
export const LEARNED_TOLERANCE = 0.008;
export const MIN_FIT_HOURS = 24;
export const MAX_NORMAL_LOSS = 0.065;
export const NOISE_FLOOR_KWH = 0.12;
export const MAX_ERROR_FRACTION = 0.02;
export const MOSTLY_OFF = 0.5;

export const HABIT_ALPHA = 0.3;
export const SUSPICIOUS_DROP_SPREADS = 2.5;

export class LossModel {
  n = 0;
  sx = 0.0;
  sy = 0.0;
  sxx = 0.0;
  sxy = 0.0;

  learn(sentKwh: number, lossFraction: number): void {
    if (lossFraction > MAX_NORMAL_LOSS || lossFraction < 0) return;
    this.n += 1;
    this.sx += sentKwh;
    this.sy += lossFraction;
    this.sxx += sentKwh * sentKwh;
    this.sxy += sentKwh * lossFraction;
  }

  get learned(): boolean {
    return this.n >= MIN_FIT_HOURS;
  }

  expected(sentKwh: number): number {
    if (!this.learned) return PRIOR_LOSS;
    const denom = this.n * this.sxx - this.sx * this.sx;
    if (denom <= 1e-9) return Math.min(this.sy / this.n, MAX_NORMAL_LOSS);
    const b = (this.n * this.sxy - this.sx * this.sy) / denom;
    const a = (this.sy - b * this.sx) / this.n;
    return Math.min(Math.max(a + b * sentKwh, 0.0), MAX_NORMAL_LOSS);
  }

  tolerance(): number {
    return this.learned ? LEARNED_TOLERANCE : PRIOR_TOLERANCE;
  }
}

export interface Habit {
  mean: number;
  spread: number;
  n: number;
}

export class Habits {
  private readonly map = new Map<string, Habit>();

  learn(deviceId: number, hourOfDay: number, kwh: number): void {
    const key = `${deviceId}:${hourOfDay}`;
    let h = this.map.get(key);
    if (!h) {
      h = { mean: kwh, spread: 0.25 * kwh, n: 1 };
      this.map.set(key, h);
    } else {
      h.spread += HABIT_ALPHA * (Math.abs(kwh - h.mean) - h.spread);
      h.mean += HABIT_ALPHA * (kwh - h.mean);
      h.n += 1;
    }
  }

  usual(deviceId: number, hourOfDay: number): Habit | null {
    const h = this.map.get(`${deviceId}:${hourOfDay}`);
    return h && h.n > 0 ? h : null;
  }

  static wobble(h: Habit): number {
    return Math.max(h.spread, 0.15 * h.mean, 0.04);
  }
}

export interface HourReport {
  transformerId: number;
  hour: number;
  status: string;
  sentKwh: number;
  housesKwh: number;
  expectedLossKwh: number;
  excessKwh: number;
  unexplainedKwh: number;
  blamed: [number, number][];
  judged: number[];
  trackerEvents: TrackerEvent[];
  gapFraction: number;
}

function makeReport(
  transformerId: number,
  hour: number,
  status: string,
  sentKwh = 0,
  housesKwh = 0,
  expectedLossKwh = 0,
  excessKwh = 0,
  judged: number[] = []
): HourReport {
  return {
    transformerId,
    hour,
    status,
    sentKwh,
    housesKwh,
    expectedLossKwh,
    excessKwh,
    unexplainedKwh: 0,
    blamed: [],
    judged,
    trackerEvents: [],
    gapFraction: sentKwh > 0 ? (sentKwh - housesKwh) / sentKwh : 0,
  };
}

export class Witness {
  readonly topology: Map<number, number[]>;
  readonly book: ReadingBook;
  readonly loss = new Map<number, LossModel>();
  readonly habits = new Habits();
  readonly nextHour = new Map<number, number>();
  readonly reports: HourReport[] = [];
  readonly tracker: Tracker;

  constructor(topology: Map<number, number[]>, book: ReadingBook) {
    this.topology = topology;
    this.book = book;
    for (const tid of topology.keys()) {
      this.loss.set(tid, new LossModel());
      this.nextHour.set(tid, 0);
    }
    this.tracker = new Tracker(topology);
  }

  judgeReady(nowSlot: number, switchedOff: Set<number>, quarantined: Set<number>): HourReport[] {
    const out: HourReport[] = [];
    for (const tid of this.topology.keys()) {
      while (true) {
        const hour = this.nextHour.get(tid)!;
        const lastSlot = (hour + 1) * SLOTS_PER_HOUR - 1;
        if (nowSlot < lastSlot + GRACE_SLOTS) break;
        let report = this.judge(tid, hour, switchedOff, quarantined);
        if (!report) {
          if (nowSlot < lastSlot + GIVE_UP_SLOTS) break;
          report = makeReport(tid, hour, "INCOMPLETE");
        }
        this.nextHour.set(tid, hour + 1);
        this.reports.push(report);
        out.push(report);
      }
    }
    return out;
  }

  private judge(
    tid: number,
    hour: number,
    switchedOff: Set<number>,
    quarantined: Set<number>
  ): HourReport | null {
    const first = hour * SLOTS_PER_HOUR;
    const last = (hour + 1) * SLOTS_PER_HOUR - 1;
    const hod = hour % 24;
    const t = this.book.energy(tid, first, last);
    if (!t) return null;
    const [sent, sentErr] = t;
    let error = sentErr;

    const used = new Map<number, number>();
    const errors = new Map<number, number>();
    const houseIds = this.topology.get(tid)!;
    for (const hid of houseIds) {
      if (quarantined.has(hid)) {
        const h = this.habits.usual(hid, hod);
        used.set(hid, h ? h.mean : 0.0);
        errors.set(hid, h ? h.spread : 0.0);
        continue;
      }
      const e = this.book.energy(hid, first, last);
      if (!e) return null;
      used.set(hid, e[0]);
      errors.set(hid, e[1]);
    }
    for (const err of errors.values()) error += err;

    let offCount = 0;
    for (const hid of houseIds) if (switchedOff.has(hid)) offCount += 1;
    let houses = 0;
    for (const kwh of used.values()) houses += kwh;
    if (offCount >= MOSTLY_OFF * houseIds.length) {
      return makeReport(tid, hour, "UNCERTAIN", sent, houses, 0.0, 0.0, [...used.keys()]);
    }

    const model = this.loss.get(tid)!;
    const expected = model.expected(sent) * sent;
    const excess = sent - houses - expected;
    const report = makeReport(tid, hour, "CLEAN", sent, houses, expected, excess, [...used.keys()]);

    if (error > Math.max(NOISE_FLOOR_KWH, MAX_ERROR_FRACTION * sent)) {
      report.status = "UNCERTAIN";
      return report;
    }
    const tol = Math.max(NOISE_FLOOR_KWH, model.tolerance() * sent) + error;

    const skip = new Set<number>();
    for (const hid of used.keys()) {
      if (quarantined.has(hid) || switchedOff.has(hid) || (errors.get(hid) ?? 0) > 0) {
        skip.add(hid);
      }
    }
    const frozen = this.tracker.frozen(tid);
    report.trackerEvents = this.tracker.observe(tid, hour, sent, excess, used, skip, model.learned);
    if (!frozen) {
      for (const [hid, kwh] of used) {
        if (!skip.has(hid)) this.tracker.learn(tid, hid, hod, kwh);
      }
    }

    if (excess <= tol) {
      if (error === 0 && !frozen) {
        model.learn(sent, sent > 0 ? (sent - houses) / sent : 0.0);
      }
      for (const [hid, kwh] of used) {
        if (!quarantined.has(hid) && !switchedOff.has(hid) && (errors.get(hid) ?? 0) === 0) {
          this.habits.learn(hid, hod, kwh);
        }
      }
      return report;
    }

    const candidates: [number, number][] = [];
    for (const [hid, kwh] of used) {
      if (quarantined.has(hid) || switchedOff.has(hid)) continue;
      const h = this.habits.usual(hid, hod);
      if (!h) continue;
      const drop = h.mean - kwh;
      if (drop - (errors.get(hid) ?? 0) > SUSPICIOUS_DROP_SPREADS * Habits.wobble(h)) {
        candidates.push([hid, drop]);
      }
    }

    let remaining = excess;
    while (candidates.length > 0 && remaining > tol) {
      let bestIdx = 0;
      let bestDist = Math.abs(remaining - candidates[0][1]);
      for (let i = 1; i < candidates.length; i++) {
        const dist = Math.abs(remaining - candidates[i][1]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      const [hid, drop] = candidates[bestIdx];
      if (Math.abs(remaining - drop) >= remaining - tol / 2) break;
      candidates.splice(bestIdx, 1);
      const share = Math.min(drop, remaining);
      report.blamed.push([hid, share / excess]);
      remaining -= share;
    }

    report.unexplainedKwh = Math.max(remaining, 0.0);
    const hooked = remaining > tol;
    if (report.blamed.length > 0 && hooked) report.status = "MIXED";
    else if (report.blamed.length > 0) report.status = "THEFT";
    else report.status = "UNMETERED";
    return report;
  }
}
