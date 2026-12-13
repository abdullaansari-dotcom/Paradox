// Phase 3: Fleet installing one SmartMeter per house and one per transformer.

import type { KeyStoreLike } from "../crypto/keys.ts";
import type { City, Snapshot } from "../grid/model.ts";
import { SmartMeter } from "./meter.ts";

export class Fleet {
  readonly city: City;
  readonly meters = new Map<number, SmartMeter>();
  readonly hooks = new Map<number, number>();

  constructor(city: City, store: KeyStoreLike) {
    this.city = city;
    for (const [hid, house] of city.houses) {
      this.meters.set(
        hid,
        SmartMeter.install(hid, store.register(hid), "house", store.commandKey(hid), house.critical)
      );
    }
    for (const tid of city.transformers.keys()) {
      this.meters.set(tid, SmartMeter.install(tid, store.register(tid), "transformer"));
    }
  }

  step(): [Snapshot, Buffer[]] {
    const snap = this.city.step();
    for (const [hid, kwh] of snap.houseKwh) {
      const meter = this.meters.get(hid)!;
      let actualKwh = kwh;
      if (!meter.relayOn) {
        const tid = this.city.houses.get(hid)!.transformerId;
        const loss = snap.lossFraction.get(tid) ?? 0;
        snap.transformerKwh.set(tid, (snap.transformerKwh.get(tid) ?? 0) - kwh / (1 - loss));
        snap.houseKwh.set(hid, 0.0);
        actualKwh = 0.0;
      }
      meter.addUsage(actualKwh);
    }
    const hours = this.city.config.intervalMinutes / 60;
    for (const [tid, kw] of this.hooks) {
      if (kw > 0) {
        const loss = snap.lossFraction.get(tid) ?? 0;
        snap.transformerKwh.set(tid, (snap.transformerKwh.get(tid) ?? 0) + (kw * hours) / (1 - loss));
      }
    }
    for (const [tid, kwh] of snap.transformerKwh) {
      const clamped = Math.max(0.0, kwh);
      snap.transformerKwh.set(tid, clamped);
      this.meters.get(tid)!.addUsage(clamped);
    }
    const packets: Buffer[] = [];
    for (const m of this.meters.values()) {
      const p = m.report();
      if (p) packets.push(p);
    }
    return [snap, packets];
  }
}
