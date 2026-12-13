// Simulation runner (v5) combining City, CityKeys (per-ward key isolation),
// Fleet, Link, 3-ward CityGateways, and 0-60s random send jitter.

import { CityKeys, demoMasterKey } from "../crypto/keys.ts";
import { Fleet } from "../devices/fleet.ts";
import type { Decision } from "../gateway/verify.ts";
import { SLOT_MINUTES } from "../gateway/verify.ts";
import { CityGateways } from "../gateway/wards.ts";
import type { HourReport } from "../gateway/witness.ts";
import type { CityConfig } from "../grid/model.ts";
import { City } from "../grid/model.ts";
import type { LinkConfig } from "../net/link.ts";
import { Link, perfectLink } from "../net/link.ts";
import { SeededRng } from "../rng.ts";

export const JITTER_S = 60.0;

export interface SendSpread {
  meters: number;
  busiest_second: number;
  busiest_second_without_delay: number;
}

export class Simulation {
  readonly city: City;
  readonly store: CityKeys;
  readonly fleet: Fleet;
  readonly gateways: CityGateways;
  readonly link: Link;
  slot = 0;
  readonly reports: HourReport[] = [];
  lastDecisions: Decision[] = [];
  jitterS = JITTER_S;
  private readonly rng: SeededRng;
  private readonly offset = new Map<Buffer, number>();
  sendSpread: SendSpread = { meters: 0, busiest_second: 0, busiest_second_without_delay: 0 };

  constructor(opts?: { config?: Partial<CityConfig>; link?: LinkConfig; masterSeed?: number }) {
    const seed = opts?.masterSeed ?? 42;
    this.city = new City(opts?.config);
    const wardOf = new Map<number, number>();
    for (const [hid, h] of this.city.houses) wardOf.set(hid, h.ward);
    for (const [tid, t] of this.city.transformers) wardOf.set(tid, t.ward);
    this.store = new CityKeys(demoMasterKey(seed), wardOf);
    this.fleet = new Fleet(this.city, this.store);
    this.gateways = CityGateways.forCity(this.store, this.city);
    this.link = new Link(opts?.link ?? perfectLink());
    this.rng = new SeededRng(seed * 7919 + 1);
  }

  get gateway(): CityGateways {
    return this.gateways;
  }

  get now(): number {
    return this.slot * SLOT_MINUTES;
  }

  steal(houseId: number, fraction: number): void {
    this.fleet.meters.get(houseId)!.underReport = fraction;
  }

  hook(transformerId: number, kw: number): void {
    this.fleet.hooks.set(transformerId, kw);
  }

  step(): HourReport[] {
    const [, packets] = this.fleet.step();
    const delays: [number, Buffer][] = packets.map((p) => [this.rng.uniform(0, this.jitterS), p]);
    delays.sort((a, b) => a[0] - b[0]);

    const perSecond = new Map<number, number>();
    for (const [delay, p] of delays) {
      this.offset.set(p, delay);
      this.link.send(p, this.slot);
      const sec = Math.floor(delay);
      perSecond.set(sec, (perSecond.get(sec) ?? 0) + 1);
    }
    let busiest = 0;
    for (const count of perSecond.values()) {
      if (count > busiest) busiest = count;
    }
    this.sendSpread = {
      meters: packets.length,
      busiest_second: busiest,
      busiest_second_without_delay: packets.length,
    };

    const delivered = this.link.deliver(this.slot);
    this.lastDecisions = delivered.map((p) =>
      this.gateway.receive(p, this.now + (this.offset.get(p) ?? 0) / 60)
    );
    if (this.offset.size > 4000) {
      const keys = [...this.offset.keys()];
      for (let i = 0; i < keys.length - 1000; i++) this.offset.delete(keys[i]);
    }
    const reports = this.gateway.tick(this.now);
    this.reports.push(...reports);
    this.slot += 1;
    return reports;
  }

  runHours(hours: number): HourReport[] {
    const out: HourReport[] = [];
    const steps = Math.trunc((hours * 60) / SLOT_MINUTES);
    for (let i = 0; i < steps; i++) out.push(...this.step());
    return out;
  }

  runDays(days: number): HourReport[] {
    return this.runHours(days * 24);
  }
}
