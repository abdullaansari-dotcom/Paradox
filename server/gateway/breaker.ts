// Phase 5: mass-blackout circuit breaker (5% / 10m burst, 10% / 1h creeping, 20% dark cap) + staggered switch-on.

import type { ActionValue } from "../crypto/packet.ts";
import { Action } from "../crypto/packet.ts";

export const OFF_LIMIT = 0.05;
export const OFF_WINDOW_MIN = 10;
export const SLOW_LIMIT = 0.10;
export const SLOW_WINDOW_MIN = 60;
export const DARK_CAP = 0.20;
export const ON_BATCH = 0.10;
export const ON_BATCH_EVERY_MIN = 5;

export const Gate = {
  SEND: "SEND",
  HELD: "HELD",
  QUEUED: "QUEUED",
  REFUSED: "REFUSED",
} as const;
export type GateValue = (typeof Gate)[keyof typeof Gate];

function prune(times: number[], olderThan: number): void {
  while (times.length > 0 && times[0] <= olderThan) {
    times.shift();
  }
}

export class CircuitBreaker {
  readonly areaSize: number;
  private readonly offs: number[] = [];
  private readonly ons: number[] = [];
  private readonly offsHour: number[] = [];
  held: [number, Buffer][] = [];
  readonly queued: [number, Buffer][] = [];
  tripped = false;
  tripReason: string | null = null;
  slowShare = SLOW_LIMIT;
  darkShare = DARK_CAP;
  readonly offNow = new Set<number>();

  constructor(areaSize: number) {
    this.areaSize = areaSize;
  }

  get offLimit(): number {
    return Math.max(1, Math.floor(this.areaSize * OFF_LIMIT));
  }

  get slowLimit(): number {
    return Math.max(1, Math.floor(this.areaSize * this.slowShare));
  }

  get darkCap(): number {
    return Math.max(1, Math.floor(this.areaSize * this.darkShare));
  }

  get onBatch(): number {
    return Math.max(1, Math.floor(this.areaSize * ON_BATCH));
  }

  submit(deviceId: number, action: ActionValue, packet: Buffer, now: number): GateValue {
    if (action === Action.OFF) {
      prune(this.offs, now - OFF_WINDOW_MIN);
      prune(this.offsHour, now - SLOW_WINDOW_MIN);
      const nextDarkSize = this.offNow.has(deviceId) ? this.offNow.size : this.offNow.size + 1;
      const reason = this.tripped
        ? null
        : this.offs.length >= this.offLimit
        ? "BURST"
        : this.offsHour.length >= this.slowLimit
        ? "CREEPING"
        : nextDarkSize > this.darkCap
        ? "DARK_CAP"
        : null;

      if (!this.tripped && reason === null) {
        this.offs.push(now);
        this.offsHour.push(now);
        this.offNow.add(deviceId);
        return Gate.SEND;
      }
      if (!this.tripped) {
        this.tripped = true;
        this.tripReason = reason;
      }
      this.held.push([deviceId, packet]);
      return Gate.HELD;
    }

    this.offNow.delete(deviceId);
    prune(this.ons, now - ON_BATCH_EVERY_MIN);
    if (this.queued.length === 0 && this.ons.length < this.onBatch) {
      this.ons.push(now);
      return Gate.SEND;
    }
    this.queued.push([deviceId, packet]);
    return Gate.QUEUED;
  }

  emergencyOff(deviceId: number): void {
    this.offNow.add(deviceId);
  }

  onRoom(now: number): number {
    prune(this.ons, now - ON_BATCH_EVERY_MIN);
    return this.queued.length > 0 ? 0 : Math.max(0, this.onBatch - this.ons.length);
  }

  room(now: number): number {
    if (this.tripped) return 0;
    prune(this.offs, now - OFF_WINDOW_MIN);
    prune(this.offsHour, now - SLOW_WINDOW_MIN);
    return Math.max(
      0,
      Math.min(
        this.offLimit - this.offs.length,
        this.slowLimit - this.offsHour.length,
        this.darkCap - this.offNow.size
      )
    );
  }

  freeAgainAt(): number | null {
    const times: number[] = [];
    if (this.offs.length >= this.offLimit) times.push(this.offs[0] + OFF_WINDOW_MIN);
    if (this.offsHour.length >= this.slowLimit) times.push(this.offsHour[0] + SLOW_WINDOW_MIN);
    return times.length > 0 ? Math.max(...times) : null;
  }

  releaseDue(now: number): [number, Buffer][] {
    prune(this.ons, now - ON_BATCH_EVERY_MIN);
    const out: [number, Buffer][] = [];
    while (this.queued.length > 0 && this.ons.length < this.onBatch) {
      out.push(this.queued.shift()!);
      this.ons.push(now);
    }
    return out;
  }

  supervisorRelease(): [number, Buffer][] {
    const out = this.held;
    this.held = [];
    this.tripped = false;
    this.tripReason = null;
    this.offs.length = 0;
    this.offsHour.length = 0;
    for (const [dev] of out) this.offNow.add(dev);
    return out;
  }
}
