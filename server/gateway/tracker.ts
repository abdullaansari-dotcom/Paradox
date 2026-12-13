// Phase 6b: multi-day thief tracking (Welford baselines, CUSUM/z-score, physics cap, Proof diary).

export const WINDOW_HOURS = 24;
export const MIN_WINDOW_HOURS = 12;
export const OPEN_Z = 3.0;
export const OPEN_MIN_FRACTION = 0.004;
export const CLOSE_Z = 1.5;
export const HOUR_WOBBLE_FRACTION = 0.006;
export const HOUR_WOBBLE_FLOOR = 0.03;

export const MIN_OBSERVE_HOURS = 24;
export const NAME_Z = 2.5;
export const NAME_MIN_DEFICIT = 0.12;
export const QUARANTINE_AFTER_HOURS = 60;
export const QUARANTINE_Z = 4.0;
export const DIARY_DAYS = 15;
export const CAP_SLACK = 1.35;

export const BASELINE_MIN_SAMPLES = 2;
export const MATURE_HOURS = 20;
export const MATURE_SHARE = 0.8;
export const REL_SPREAD_FLOOR = 0.12;
export const ABS_SPREAD_FLOOR = 0.03;

class Cell {
  n = 0;
  mean = 0.0;
  m2 = 0.0;

  add(x: number): void {
    this.n += 1;
    const d = x - this.mean;
    this.mean += d / this.n;
    this.m2 += d * (x - this.mean);
  }
}

export class Evidence {
  hours = 0;
  reported = 0.0;
  usual = 0.0;
  noiseVar = 0.0;
  readonly perHod = new Map<number, number>();
  hoursBelow = 0;
  readonly daily: [number, number][] = [];

  get deficit(): number {
    return this.usual > 0 ? 1 - this.reported / this.usual : 0.0;
  }
}

export class Case {
  readonly transformerId: number;
  readonly openedHour: number;
  readonly openedMissingKwh: number;
  readonly houses = new Map<number, Evidence>();
  missingKwh = 0.0;
  hours = 0;
  readonly named = new Map<number, number>();
  readonly quarantined = new Map<number, number>();
  closedHour: number | null = null;

  constructor(transformerId: number, openedHour: number, openedMissingKwh: number) {
    this.transformerId = transformerId;
    this.openedHour = openedHour;
    this.openedMissingKwh = openedMissingKwh;
  }

  get open(): boolean {
    return this.closedHour === null;
  }
}

export type TrackerEvent = [string, number, Record<string, unknown>];

interface DiaryDay {
  sent: number;
  missing: number;
  hours: number;
  houses: Map<number, [number, number]>;
}

function roundN(x: number, digits: number): number {
  const m = 10 ** digits;
  return Math.round(x * m) / m;
}

export class Tracker {
  readonly topology: Map<number, number[]>;
  private readonly cells = new Map<string, Cell>();
  private readonly window = new Map<number, [number, number, number][]>();
  readonly cases = new Map<number, Case>();
  readonly history: Case[] = [];
  private readonly diary = new Map<number, Map<number, DiaryDay>>();

  constructor(topology: Map<number, number[]>) {
    this.topology = topology;
    for (const tid of topology.keys()) {
      this.window.set(tid, []);
      this.diary.set(tid, new Map());
    }
  }

  private cellKey(hid: number, hod: number): string {
    return `${hid}:${hod}`;
  }

  frozen(tid: number): boolean {
    return this.cases.has(tid);
  }

  learn(tid: number, hid: number, hod: number, kwh: number): void {
    if (this.frozen(tid)) return;
    const key = this.cellKey(hid, hod);
    let c = this.cells.get(key);
    if (!c) {
      c = new Cell();
      this.cells.set(key, c);
    }
    c.add(kwh);
  }

  mature(tid: number): boolean {
    const homes = this.topology.get(tid) ?? [];
    let ok = 0;
    for (const hid of homes) {
      let knownHours = 0;
      for (let hod = 0; hod < 24; hod++) {
        const c = this.cells.get(this.cellKey(hid, hod));
        if (c && c.n >= BASELINE_MIN_SAMPLES) knownHours += 1;
      }
      if (knownHours >= MATURE_HOURS) ok += 1;
    }
    return ok >= MATURE_SHARE * homes.length;
  }

  private relVar(hid: number): number {
    let num = 0.0;
    let den = 0.0;
    for (let hod = 0; hod < 24; hod++) {
      const c = this.cells.get(this.cellKey(hid, hod));
      if (c && c.n >= 2 && c.mean > 0) {
        num += c.m2 / (c.mean * c.mean);
        den += c.n - 1;
      }
    }
    const rel = den > 0 ? num / den : 0.0;
    return Math.max(rel, REL_SPREAD_FLOOR ** 2);
  }

  private usual(hid: number, hod: number): [number, number, number] | null {
    const c = this.cells.get(this.cellKey(hid, hod));
    if (!c || c.n < BASELINE_MIN_SAMPLES) return null;
    const v = Math.max(this.relVar(hid) * c.mean * c.mean, ABS_SPREAD_FLOOR ** 2);
    return [c.mean, v, c.n];
  }

  z(hid: number, ev: Evidence): number {
    let baseVar = 0.0;
    for (const [hod, k] of ev.perHod) {
      const u = this.usual(hid, hod);
      if (u) baseVar += (k * k * u[1]) / u[2];
    }
    const sd = Math.sqrt(ev.noiseVar + baseVar);
    return sd > 0 ? (ev.usual - ev.reported) / sd : 0.0;
  }

  observe(
    tid: number,
    hour: number,
    sent: number,
    excess: number,
    used: Map<number, number>,
    skip: Set<number>,
    ready: boolean = true
  ): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    this.writeDiary(tid, hour, sent, excess, used, skip);
    const wobble = Math.max(HOUR_WOBBLE_FRACTION * sent, HOUR_WOBBLE_FLOOR);
    const w = this.window.get(tid)!;
    w.push([excess, wobble * wobble, sent]);
    if (w.length > WINDOW_HOURS) w.shift();

    let miss = 0;
    let varSum = 0;
    let sentSum = 0;
    for (const [e, v, s] of w) {
      miss += e;
      varSum += v;
      sentSum += s;
    }
    const sd = Math.sqrt(varSum);
    const windowZ = sd > 0 ? miss / sd : 0.0;

    let c = this.cases.get(tid);
    if (!c) {
      if (
        ready &&
        this.mature(tid) &&
        w.length >= MIN_WINDOW_HOURS &&
        windowZ >= OPEN_Z &&
        miss >= OPEN_MIN_FRACTION * sentSum
      ) {
        c = new Case(tid, hour, roundN(miss, 3));
        this.cases.set(tid, c);
        this.history.push(c);
        events.push(["CASE_OPENED", tid, { missing_kwh: roundN(miss, 2), hours: w.length }]);
      }
      return events;
    }

    c.hours += 1;
    c.missingKwh += excess;
    const hod = hour % 24;
    for (const [hid, kwh] of used) {
      if (skip.has(hid)) continue;
      const u = this.usual(hid, hod);
      if (!u) continue;
      const [mean, v] = u;
      let ev = c.houses.get(hid);
      if (!ev) {
        ev = new Evidence();
        c.houses.set(hid, ev);
      }
      ev.hours += 1;
      ev.reported += kwh;
      ev.usual += mean;
      ev.noiseVar += v;
      ev.perHod.set(hod, (ev.perHod.get(hod) ?? 0) + 1);
      if (kwh < mean) ev.hoursBelow += 1;
      const day = Math.floor(c.hours / 24);
      while (ev.daily.length <= day) ev.daily.push([0.0, 0.0]);
      ev.daily[day][0] += kwh;
      ev.daily[day][1] += mean;
    }

    if (c.hours >= MIN_OBSERVE_HOURS) {
      events.push(...this.decide(c, hour));
    }
    if (c.hours >= MIN_OBSERVE_HOURS && windowZ < CLOSE_Z && w.length >= MIN_WINDOW_HOURS) {
      c.closedHour = hour;
      this.cases.delete(tid);
      events.push([
        "CASE_CLOSED",
        tid,
        { named: [...c.named.keys()].sort((a, b) => a - b), hours: c.hours },
      ]);
    }
    return events;
  }

  private decide(c: Case, hour: number): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    const ranked = [...c.houses.entries()]
      .map(([hid, ev]) => ({ z: this.z(hid, ev), hid, ev }))
      .sort((a, b) => b.z - a.z);
    const budget = Math.max(c.missingKwh, 0.0) * CAP_SLACK;
    let usedBudget = 0.0;
    for (const h of c.named.keys()) {
      const ev = c.houses.get(h);
      if (ev) usedBudget += ev.usual - ev.reported;
    }

    for (const { z, hid, ev } of ranked) {
      if (z < NAME_Z || ev.deficit < NAME_MIN_DEFICIT) break;
      const short = ev.usual - ev.reported;
      if (!c.named.has(hid)) {
        if (usedBudget + short > budget) continue;
        usedBudget += short;
        c.named.set(hid, hour);
        events.push(["NAMED", hid, Tracker.info(ev, z)]);
      }
      if (!c.quarantined.has(hid) && c.hours >= QUARANTINE_AFTER_HOURS && z >= QUARANTINE_Z) {
        c.quarantined.set(hid, hour);
        events.push(["QUARANTINE", hid, Tracker.info(ev, z)]);
      }
    }
    return events;
  }

  private writeDiary(
    tid: number,
    hour: number,
    sent: number,
    excess: number,
    used: Map<number, number>,
    skip: Set<number>
  ): void {
    const days = this.diary.get(tid)!;
    const day = Math.floor(hour / 24);
    let d = days.get(day);
    if (!d) {
      d = { sent: 0, missing: 0, hours: 0, houses: new Map() };
      days.set(day, d);
    }
    d.sent += sent;
    d.missing += excess;
    d.hours += 1;
    const hod = hour % 24;
    for (const [hid, kwh] of used) {
      if (skip.has(hid)) continue;
      const u = this.usual(hid, hod);
      if (!u) continue;
      let ru = d.houses.get(hid);
      if (!ru) {
        ru = [0, 0];
        d.houses.set(hid, ru);
      }
      ru[0] += kwh;
      ru[1] += u[0];
    }
    for (const k of [...days.keys()]) {
      if (k <= day - DIARY_DAYS) days.delete(k);
    }
  }

  diaryView(tid: number): Record<string, unknown>[] {
    const days = this.diary.get(tid);
    if (!days) return [];
    const sorted = [...days.keys()].sort((a, b) => a - b);
    return sorted.map((day) => {
      const d = days.get(day)!;
      const homes: Record<string, number> = {};
      for (const [h, [r, u]] of d.houses) {
        if (u > 0) homes[String(h)] = roundN(r / u - 1, 3);
      }
      return {
        day: day + 1,
        hours: d.hours,
        sent_kwh: roundN(d.sent, 2),
        missing_kwh: roundN(d.missing, 2),
        missing_share: d.sent > 0 ? roundN(d.missing / d.sent, 4) : 0.0,
        homes,
      };
    });
  }

  static info(ev: Evidence, z: number): Record<string, number> {
    return {
      deficit: roundN(ev.deficit, 3),
      z: roundN(z, 1),
      hours: ev.hours,
      below_share: ev.hours > 0 ? roundN(ev.hoursBelow / ev.hours, 2) : 0.0,
    };
  }

  caseView(c: Case): Record<string, unknown> {
    const houses = [...c.houses.entries()]
      .map(([hid, ev]) => ({
        house: hid,
        deficit: roundN(ev.deficit, 3),
        z: roundN(this.z(hid, ev), 1),
        hours: ev.hours,
        below_share: ev.hours > 0 ? roundN(ev.hoursBelow / ev.hours, 2) : 0.0,
        daily: ev.daily.map(([r, u]) => ({ reported: roundN(r, 2), usual: roundN(u, 2) })),
        named_hour: c.named.get(hid) ?? null,
        quarantined_hour: c.quarantined.get(hid) ?? null,
      }))
      .sort((a, b) => b.z - a.z);

    return {
      transformer_id: c.transformerId,
      opened_hour: c.openedHour,
      observed_hours: c.hours,
      observed_days: roundN(c.hours / 24, 1),
      missing_kwh: roundN(c.missingKwh, 2),
      open: c.open,
      closed_hour: c.closedHour,
      houses,
    };
  }
}
