// Phase 6: ReadingBook mapping token counters to 15-minute slots with linear interpolation & error bars.

export const KEEP_SLOTS = 400;
export const INTERP_ERROR = 0.25;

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

export class ReadingBook {
  private readonly anchor = new Map<number, [number, number]>();
  private readonly slots = new Map<number, number[]>();
  private readonly totals = new Map<number, Map<number, [number, number]>>();

  record(deviceId: number, counter: number, arrivalSlot: number, totalWh: number): number {
    const a = this.anchor.get(deviceId);
    let slot: number;
    if (!a) {
      slot = arrivalSlot;
      this.anchor.set(deviceId, [counter, arrivalSlot]);
    } else {
      const predicted = a[1] + (counter - a[0]);
      if (predicted >= arrivalSlot) {
        slot = arrivalSlot;
        if (counter > a[0]) this.anchor.set(deviceId, [counter, arrivalSlot]);
      } else {
        slot = predicted;
      }
    }

    let totals = this.totals.get(deviceId);
    let slots = this.slots.get(deviceId);
    if (!totals) {
      totals = new Map();
      this.totals.set(deviceId, totals);
    }
    if (!slots) {
      slots = [];
      this.slots.set(deviceId, slots);
    }
    const existing = totals.get(slot);
    if (existing && existing[0] >= counter) return slot;
    if (!existing) {
      const idx = bisectLeft(slots, slot);
      slots.splice(idx, 0, slot);
    }
    totals.set(slot, [counter, totalWh]);
    this.prune(deviceId);
    return slot;
  }

  totalAt(deviceId: number, slot: number): [number, number] | null {
    if (slot < 0) return [0.0, 0.0];
    const totals = this.totals.get(deviceId);
    if (!totals || totals.size === 0) return null;
    const exact = totals.get(slot);
    if (exact) return [exact[1], 0.0];

    const slots = this.slots.get(deviceId)!;
    const i = bisectLeft(slots, slot);
    if (i === slots.length) return null;
    const after = slots[i];
    const before = i === 0 ? -1 : slots[i - 1];
    const beforeTotal = i === 0 ? 0.0 : totals.get(before)![1];
    const afterTotal = totals.get(after)![1];
    const span = afterTotal - beforeTotal;
    return [beforeTotal + (span * (slot - before)) / (after - before), INTERP_ERROR * span];
  }

  energy(deviceId: number, firstSlot: number, lastSlot: number): [number, number] | null {
    const end = this.totalAt(deviceId, lastSlot);
    const start = this.totalAt(deviceId, firstSlot - 1);
    if (!end || !start) return null;
    return [Math.max(0.0, (end[0] - start[0]) / 1000), (end[1] + start[1]) / 1000];
  }

  energyKwh(deviceId: number, firstSlot: number, lastSlot: number): number | null {
    const e = this.energy(deviceId, firstSlot, lastSlot);
    return e ? e[0] : null;
  }

  private prune(deviceId: number): void {
    const slots = this.slots.get(deviceId)!;
    const totals = this.totals.get(deviceId)!;
    while (slots.length > KEEP_SLOTS) {
      totals.delete(slots.shift()!);
    }
  }
}
