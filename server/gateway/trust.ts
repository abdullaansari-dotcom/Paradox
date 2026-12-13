// Phase 6: TrustBook (meter CIBIL-style trust scores) and LineWatch (illegal hook watch).

export const START = 100.0;
export const BLAME_BASE = 10.0;
export const BLAME_PER_SHARE = 10.0;
export const RECOVER_PER_HOUR = 1.0;
export const SUSPECT_BELOW = 40.0;
export const QUARANTINE_BELOW = 20.0;

export const HOOK_HOURS = 3;
export const HOOK_LOOKBACK = 6;

export const Trust = {
  TRUSTED: "TRUSTED",
  SUSPECT: "SUSPECT",
  QUARANTINED: "QUARANTINED",
} as const;
export type TrustValue = (typeof Trust)[keyof typeof Trust];

export class TrustBook {
  readonly scores = new Map<number, number>();
  readonly status = new Map<number, TrustValue>();
  readonly blames = new Map<number, number>();

  getScore(deviceId: number): number {
    return this.scores.get(deviceId) ?? START;
  }

  getStatus(deviceId: number): TrustValue {
    return this.status.get(deviceId) ?? Trust.TRUSTED;
  }

  getBlames(deviceId: number): number {
    return this.blames.get(deviceId) ?? 0;
  }

  blame(deviceId: number, share: number): TrustValue | null {
    this.blames.set(deviceId, this.getBlames(deviceId) + 1);
    const next = Math.max(0.0, this.getScore(deviceId) - (BLAME_BASE + BLAME_PER_SHARE * share));
    this.scores.set(deviceId, next);
    return this.update(deviceId);
  }

  nameSuspect(deviceId: number): TrustValue | null {
    this.scores.set(deviceId, Math.min(this.getScore(deviceId), SUSPECT_BELOW - 1));
    return this.update(deviceId);
  }

  reward(deviceId: number): TrustValue | null {
    this.scores.set(deviceId, Math.min(START, this.getScore(deviceId) + RECOVER_PER_HOUR));
    return this.update(deviceId);
  }

  private update(deviceId: number): TrustValue | null {
    const old = this.getStatus(deviceId);
    if (old === Trust.QUARANTINED) return null;
    const s = this.getScore(deviceId);
    const next: TrustValue =
      s < QUARANTINE_BELOW ? Trust.QUARANTINED : s < SUSPECT_BELOW ? Trust.SUSPECT : Trust.TRUSTED;
    this.status.set(deviceId, next);
    if (next !== old && next !== Trust.TRUSTED) return next;
    return null;
  }
}

export class LineWatch {
  readonly history = new Map<number, boolean[]>();
  readonly flagged = new Set<number>();

  observe(transformerId: number, unexplained: boolean): boolean {
    let h = this.history.get(transformerId);
    if (!h) {
      h = [];
      this.history.set(transformerId, h);
    }
    h.push(unexplained);
    if (h.length > HOOK_LOOKBACK) h.shift();
    let count = 0;
    for (const v of h) if (v) count += 1;
    if (count >= HOOK_HOURS && !this.flagged.has(transformerId)) {
      this.flagged.add(transformerId);
      return true;
    }
    return false;
  }
}
