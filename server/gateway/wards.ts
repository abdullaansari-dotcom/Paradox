// Three ward gateways behind one front door for fault isolation across Jayanagar, Koramangala, Indiranagar.

import type { KeyStoreLike } from "../crypto/keys.ts";
import { CityKeys } from "../crypto/keys.ts";
import type { ActionValue } from "../crypto/packet.ts";
import { peekHeader } from "../crypto/packet.ts";
import type { City } from "../grid/model.ts";
import type { GateValue } from "./breaker.ts";
import { EventLog } from "./eventlog.ts";
import type { TrustValue } from "./trust.ts";
import { Trust } from "./trust.ts";
import type { Decision } from "./verify.ts";
import { Gateway, Verdict } from "./verify.ts";
import type { HourReport } from "./witness.ts";

class MultiBreaker {
  private readonly gws: Map<number, Gateway>;

  constructor(gws: Map<number, Gateway>) {
    this.gws = gws;
  }

  get tripped(): boolean {
    for (const g of this.gws.values()) if (g.breaker.tripped) return true;
    return false;
  }

  get held(): [number, Buffer][] {
    const out: [number, Buffer][] = [];
    for (const g of this.gws.values()) out.push(...g.breaker.held);
    return out;
  }

  get queued(): [number, Buffer][] {
    const out: [number, Buffer][] = [];
    for (const g of this.gws.values()) out.push(...g.breaker.queued);
    return out;
  }

  get offLimit(): number {
    let n = 0;
    for (const g of this.gws.values()) n += g.breaker.offLimit;
    return n;
  }

  get onBatch(): number {
    let n = 0;
    for (const g of this.gws.values()) n += g.breaker.onBatch;
    return n;
  }

  trippedWards(): number[] {
    const out: number[] = [];
    for (const [w, g] of this.gws) if (g.breaker.tripped) out.push(w);
    return out;
  }

  releaseDue(now: number): [number, Buffer][] {
    const out: [number, Buffer][] = [];
    for (const g of this.gws.values()) out.push(...g.breaker.releaseDue(now));
    return out;
  }

  supervisorRelease(): [number, Buffer][] {
    const out: [number, Buffer][] = [];
    for (const g of this.gws.values()) out.push(...g.breaker.supervisorRelease());
    return out;
  }
}

class MultiTrust {
  private readonly gws: Map<number, Gateway>;

  constructor(gws: Map<number, Gateway>) {
    this.gws = gws;
  }

  getScore(deviceId: number): number {
    for (const g of this.gws.values()) {
      if (g.roles.has(deviceId)) return g.trust.getScore(deviceId);
    }
    return 100.0;
  }

  getStatus(deviceId: number): TrustValue {
    for (const g of this.gws.values()) {
      if (g.roles.has(deviceId)) return g.trust.getStatus(deviceId);
    }
    return Trust.TRUSTED;
  }

  getBlames(deviceId: number): number {
    for (const g of this.gws.values()) {
      if (g.roles.has(deviceId)) return g.trust.getBlames(deviceId);
    }
    return 0;
  }

  allStatuses(): [number, TrustValue][] {
    const out: [number, TrustValue][] = [];
    for (const g of this.gws.values()) {
      for (const [h, s] of g.trust.status) out.push([h, s]);
    }
    return out;
  }
}

export class CityGateways {
  readonly wards: Map<number, Gateway>;
  readonly wardOf: Map<number, number>;
  readonly log: EventLog;
  readonly down = new Set<number>();
  readonly breaker: MultiBreaker;
  readonly trust: MultiTrust;
  private readonly firstWard: number;

  constructor(gateways: Map<number, Gateway>, wardOf: Map<number, number>, log: EventLog) {
    this.wards = gateways;
    this.wardOf = wardOf;
    this.log = log;
    this.breaker = new MultiBreaker(gateways);
    this.trust = new MultiTrust(gateways);
    this.firstWard = Math.min(...gateways.keys());
  }

  static forCity(store: KeyStoreLike, city: City, log?: EventLog): CityGateways {
    const sharedLog = log ?? new EventLog();
    const wardOf = new Map<number, number>();
    for (const [hid, h] of city.houses) wardOf.set(hid, h.ward);
    for (const [tid, t] of city.transformers) wardOf.set(tid, t.ward);

    const wardSet = new Set<number>();
    for (const t of city.transformers.values()) wardSet.add(t.ward);
    const sortedWards = [...wardSet].sort((a, b) => a - b);

    const gws = new Map<number, Gateway>();
    for (const w of sortedWards) {
      const roles = new Map<number, string>();
      const topology = new Map<number, number[]>();
      for (const [hid, h] of city.houses) {
        if (h.ward === w) roles.set(hid, "house");
      }
      for (const [tid, t] of city.transformers) {
        if (t.ward === w) {
          roles.set(tid, "transformer");
          topology.set(tid, [...t.houseIds]);
        }
      }
      const wardStore = store instanceof CityKeys ? store.wardStore(w) : store;
      gws.set(w, new Gateway(wardStore, roles, { log: sharedLog, topology }));
    }
    return new CityGateways(gws, wardOf, sharedLog);
  }

  gatewayFor(deviceId: number | null): Gateway {
    if (deviceId === null) return this.wards.get(this.firstWard)!;
    const w = this.wardOf.get(deviceId) ?? this.firstWard;
    return this.wards.get(w)!;
  }

  private wardForPacket(packet: Uint8Array): number {
    const header = peekHeader(packet);
    if (typeof header === "string") return this.firstWard;
    return this.wardOf.get(header.deviceId) ?? this.firstWard;
  }

  receive(packet: Uint8Array, now: number): Decision {
    const ward = this.wardForPacket(packet);
    if (this.down.has(ward)) {
      const header = peekHeader(packet);
      const dev = typeof header === "string" ? null : header.deviceId;
      return {
        verdict: Verdict.NO_GATEWAY,
        accepted: false,
        deviceId: dev,
        counter: null,
        msgClass: null,
        totalWh: null,
        alarm: null,
        ack: null,
        alert: null,
      };
    }
    return this.wards.get(ward)!.receive(packet, now);
  }

  tick(now: number): HourReport[] {
    const out: HourReport[] = [];
    for (const [w, g] of this.wards) {
      if (!this.down.has(w)) out.push(...g.tick(now));
    }
    return out;
  }

  sendCommand(deviceId: number, action: ActionValue, packet: Buffer, now: number): GateValue {
    return this.gatewayFor(deviceId).sendCommand(deviceId, action, packet, now);
  }

  beginRekey(deviceId: number, now: number): [number, Buffer] {
    return this.gatewayFor(deviceId).beginRekey(deviceId, now);
  }

  quarantine(deviceId: number, why: string, now: number): void {
    this.gatewayFor(deviceId).quarantine(deviceId, why, now);
  }

  quarantinedMap(): Map<number, string> {
    const out = new Map<number, string>();
    for (const g of this.wards.values()) {
      for (const [k, v] of g.quarantined) out.set(k, v);
    }
    return out;
  }

  getQuarantinedReason(deviceId: number): string | null {
    return this.gatewayFor(deviceId).quarantined.get(deviceId) ?? null;
  }

  isQuarantined(deviceId: number): boolean {
    return this.gatewayFor(deviceId).quarantined.has(deviceId);
  }

  get switchedOff(): Set<number> {
    const out = new Set<number>();
    for (const g of this.wards.values()) {
      for (const id of g.switchedOff) out.add(id);
    }
    return out;
  }

  get flaggedLines(): Set<number> {
    const out = new Set<number>();
    for (const g of this.wards.values()) {
      for (const id of g.lines.flagged) out.add(id);
    }
    return out;
  }

  latestTotal(deviceId: number): [number, number] | null {
    return this.gatewayFor(deviceId).latestTotal(deviceId);
  }

  memoryBytes(): number {
    let total = 0;
    for (const g of this.wards.values()) total += g.memoryBytes();
    return total;
  }

  setDown(ward: number, down: boolean, now: number): void {
    if (!this.wards.has(ward)) throw new Error(`ward ${ward} has no gateway`);
    if (down && !this.down.has(ward)) {
      this.down.add(ward);
      this.log.alert(now, null, "GATEWAY_DOWN", `ward ${ward} gateway stopped answering`);
    } else if (!down && this.down.has(ward)) {
      this.down.delete(ward);
      this.log.event(now, null, null, "GATEWAY", true, "GATEWAY_BACK", `ward ${ward}`);
    }
  }
}
