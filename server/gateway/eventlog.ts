// Phase 4: fast in-memory EventLog storing gateway events, reason counters, and operator alerts.

export interface EventRecord {
  id: number;
  t: number;
  device_id: number | null;
  counter: number | null;
  msg_class: string | null;
  accepted: boolean;
  reason: string;
  detail: string;
}

export interface AlertRecord {
  id: number;
  t: number;
  device_id: number | null;
  kind: string;
  detail: string;
}

const MAX_STORED_EVENTS = 15_000;

export class EventLog {
  private events: EventRecord[] = [];
  private alertsList: AlertRecord[] = [];
  private nextEventId = 1;
  private nextAlertId = 1;
  private readonly counts = new Map<string, number>();

  event(
    t: number,
    deviceId: number | null,
    counter: number | null,
    msgClass: string | null,
    accepted: boolean,
    reason: string,
    detail: string = ""
  ): void {
    this.events.push({
      id: this.nextEventId++,
      t,
      device_id: deviceId,
      counter,
      msg_class: msgClass,
      accepted,
      reason,
      detail,
    });
    this.counts.set(reason, (this.counts.get(reason) ?? 0) + 1);
    if (this.events.length > MAX_STORED_EVENTS) {
      this.events.splice(0, this.events.length - MAX_STORED_EVENTS);
    }
  }

  alert(t: number, deviceId: number | null, kind: string, detail: string = ""): void {
    this.alertsList.push({
      id: this.nextAlertId++,
      t,
      device_id: deviceId,
      kind,
      detail,
    });
  }

  reasonCounts(): Record<string, number> {
    const entries = [...this.counts.entries()].sort((a, b) => b[1] - a[1]);
    return Object.fromEntries(entries);
  }

  alerts(): AlertRecord[] {
    return this.alertsList.slice();
  }

  eventsSince(afterId: number = 0, limit: number = 200, deviceId?: number | null): EventRecord[] {
    const out: EventRecord[] = [];
    for (const e of this.events) {
      if (e.id <= afterId) continue;
      if (deviceId !== undefined && deviceId !== null && e.device_id !== deviceId) continue;
      out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  latestEvents(limit: number = 50, deviceId?: number | null): EventRecord[] {
    const filtered =
      deviceId !== undefined && deviceId !== null
        ? this.events.filter((e) => e.device_id === deviceId)
        : this.events;
    return filtered.slice(-limit);
  }

  alertsSince(afterId: number = 0): AlertRecord[] {
    return this.alertsList.filter((a) => a.id > afterId);
  }

  forDevice(deviceId: number): EventRecord[] {
    return this.events.filter((e) => e.device_id === deviceId);
  }
}
