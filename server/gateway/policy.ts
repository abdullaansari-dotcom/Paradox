// Phase 4: gateway rate limiter, odometer sanity checker, and pattern-based alert rules.

export const MAX_WH_PER_SLOT: Record<string, number> = {
  house: 10_000,
  transformer: 250_000,
};
export const SLOT_MINUTES = 15;

export class RateLimiter {
  readonly capacity: number;
  readonly refillPerMinute: number;
  private readonly tickets = new Map<number, number>();
  private readonly last = new Map<number, number>();

  constructor(capacity: number = 8, refillPerMinute: number = 1 / 5) {
    this.capacity = capacity;
    this.refillPerMinute = refillPerMinute;
  }

  allow(deviceId: number, now: number): boolean {
    let t = this.tickets.get(deviceId) ?? this.capacity;
    const prev = this.last.get(deviceId) ?? now;
    t = Math.min(this.capacity, t + (now - prev) * this.refillPerMinute);
    this.last.set(deviceId, now);
    if (t < 1) {
      this.tickets.set(deviceId, t);
      return false;
    }
    this.tickets.set(deviceId, t - 1);
    return true;
  }
}

function bisectLeft(arr: number[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class TotalTracker {
  readonly keep: number;
  private readonly counters = new Map<number, number[]>();
  private readonly totals = new Map<number, Map<number, number>>();

  constructor(keep: number = 64) {
    this.keep = keep;
  }

  check(deviceId: number, counter: number, totalWh: number, maxWhPerToken: number): string | null {
    const cs = this.counters.get(deviceId);
    const ts = this.totals.get(deviceId);
    if (!cs || !ts || cs.length === 0) return null;
    const i = bisectLeft(cs, counter);
    if (i > 0) {
      const before = cs[i - 1];
      const beforeTotal = ts.get(before)!;
      if (totalWh < beforeTotal) return "TOTAL_WENT_DOWN";
      if (totalWh - beforeTotal > maxWhPerToken * (counter - before)) return "IMPOSSIBLE_JUMP";
    }
    if (i < cs.length) {
      const after = cs[i];
      if (totalWh > ts.get(after)!) return "TOTAL_WENT_DOWN";
    }
    return null;
  }

  record(deviceId: number, counter: number, totalWh: number): void {
    let cs = this.counters.get(deviceId);
    let ts = this.totals.get(deviceId);
    if (!cs) {
      cs = [];
      this.counters.set(deviceId, cs);
    }
    if (!ts) {
      ts = new Map();
      this.totals.set(deviceId, ts);
    }
    const i = bisectLeft(cs, counter);
    if (cs[i] !== counter) cs.splice(i, 0, counter);
    ts.set(counter, totalWh);
    while (cs.length > this.keep) {
      const old = cs.shift()!;
      ts.delete(old);
    }
  }

  latest(deviceId: number): [number, number] | null {
    const cs = this.counters.get(deviceId);
    if (!cs || cs.length === 0) return null;
    const last = cs[cs.length - 1];
    return [last, this.totals.get(deviceId)!.get(last)!];
  }
}

export const PATTERN_RULES: Record<string, readonly [number, number, string]> = {
  TAG_FAIL: [5, 60, "SEAL_GUESSING"],
  TOO_OLD: [3, 60, "REPLAY_ATTACK"],
  RATE_LIMIT: [10, 60, "FLOOD"],
};
export const ALERT_COOLDOWN_MIN = 60;

export class AlertRules {
  private readonly history = new Map<string, number[]>();
  private readonly lastAlert = new Map<string, number>();

  observe(deviceId: number, reason: string, now: number): string | null {
    const rule = PATTERN_RULES[reason];
    if (!rule) return null;
    const [count, minutes, alert] = rule;
    const key = `${deviceId}:${reason}`;
    let times = this.history.get(key);
    if (!times) {
      times = [];
      this.history.set(key, times);
    }
    times.push(now);
    while (times.length > 0 && times[0] < now - minutes) {
      times.shift();
    }
    if (times.length >= count && this.mayAlert(deviceId, alert, now)) {
      return alert;
    }
    return null;
  }

  mayAlert(deviceId: number, alert: string, now: number): boolean {
    const key = `${deviceId}:${alert}`;
    const last = this.lastAlert.get(key);
    if (last !== undefined && now - last < ALERT_COOLDOWN_MIN) {
      return false;
    }
    this.lastAlert.set(key, now);
    return true;
  }
}
