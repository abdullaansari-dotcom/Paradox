// Phase 4: Ward Gateway executing the 7-check security pipeline, circuit breaker, and witness.

import type { EmergencyVerifier } from "../commands/emergency.ts";
import type { KeyStoreLike } from "../crypto/keys.ts";
import { EPOCH_LEN, epochOf } from "../crypto/keys.ts";
import type { Ack, ActionValue, AlarmCodeValue, Header, MsgClassValue } from "../crypto/packet.ts";
import {
  ACTION_NAMES,
  ALARM_CODE_NAMES,
  AlarmCode,
  CMD_RESULT_NAMES,
  MSG_CLASS_NAMES,
  MsgClass,
  decodeAck,
  decodeAlarm,
  decodeTotal,
  openMessage,
  peekHeader,
} from "../crypto/packet.ts";
import { CircuitBreaker, Gate } from "./breaker.ts";
import type { GateValue } from "./breaker.ts";
import { EventLog } from "./eventlog.ts";
import { AlertRules, MAX_WH_PER_SLOT, RateLimiter, SLOT_MINUTES, TotalTracker } from "./policy.ts";
import { ReadingBook } from "./readings.ts";
import { ReplayWindow, Seen } from "./replay.ts";
import { LineWatch, START as TRUST_START, Trust, TrustBook } from "./trust.ts";
import type { HourReport } from "./witness.ts";
import { Witness } from "./witness.ts";

export { SLOT_MINUTES };
export const WARD_SEAL_LIMIT = 20;
export const WARD_SEAL_WINDOW_MIN = 60;
export const REKEY_LEAD_EPOCHS = 1;

export const Verdict = {
  ACCEPTED: "ACCEPTED",
  MALFORMED: "MALFORMED",
  BAD_VERSION: "BAD_VERSION",
  BAD_CLASS: "BAD_CLASS",
  UNKNOWN_DEVICE: "UNKNOWN_DEVICE",
  QUARANTINED: "QUARANTINED",
  RATE_LIMIT: "RATE_LIMIT",
  DUPLICATE: "DUPLICATE",
  TOO_OLD: "TOO_OLD",
  TAG_FAIL: "TAG_FAIL",
  EPOCH_TOO_FAR: "EPOCH_TOO_FAR",
  RETIRED_KEY: "RETIRED_KEY",
  CLONE_DETECTED: "CLONE_DETECTED",
  TOTAL_WENT_DOWN: "TOTAL_WENT_DOWN",
  IMPOSSIBLE_JUMP: "IMPOSSIBLE_JUMP",
  NO_GATEWAY: "NO_GATEWAY",
  DISCONNECTED: "DISCONNECTED",
} as const;
export type VerdictValue = (typeof Verdict)[keyof typeof Verdict];

export const ALERT_IMMEDIATELY = new Set<VerdictValue>([
  Verdict.CLONE_DETECTED,
  Verdict.TOTAL_WENT_DOWN,
  Verdict.IMPOSSIBLE_JUMP,
  Verdict.RETIRED_KEY,
]);

export interface Decision {
  verdict: VerdictValue;
  accepted: boolean;
  deviceId: number | null;
  counter: number | null;
  msgClass: MsgClassValue | null;
  totalWh: number | null;
  alarm: AlarmCodeValue | null;
  ack: Ack | null;
  alert: string | null;
}

export class Gateway {
  readonly store: KeyStoreLike;
  readonly roles: Map<number, string>;
  readonly log: EventLog;
  readonly limiter: RateLimiter;
  readonly windows = new Map<number, ReplayWindow>();
  readonly totals = new TotalTracker();
  readonly rules = new AlertRules();
  readonly quarantined = new Map<number, string>();
  readonly blockedLast = new Map<number, Buffer>();
  readonly breaker: CircuitBreaker;
  readonly book = new ReadingBook();
  readonly witness: Witness | null;
  readonly trust = new TrustBook();
  readonly lines = new LineWatch();
  readonly switchedOff = new Set<number>();
  emergency: EmergencyVerifier | null = null;
  protected = new Set<number>();
  readonly brokenSeals: number[] = [];
  private wardAlertAt: number | null = null;

  constructor(
    store: KeyStoreLike,
    roles: Map<number, string>,
    opts?: { log?: EventLog; limiter?: RateLimiter; topology?: Map<number, number[]> }
  ) {
    this.store = store;
    this.roles = roles;
    this.log = opts?.log ?? new EventLog();
    this.limiter = opts?.limiter ?? new RateLimiter();
    let houses = 0;
    for (const r of roles.values()) if (r === "house") houses += 1;
    this.breaker = new CircuitBreaker(Math.max(houses, 1));
    this.witness = opts?.topology ? new Witness(opts.topology, this.book) : null;
  }

  private getWindow(dev: number): ReplayWindow {
    let w = this.windows.get(dev);
    if (!w) {
      w = new ReplayWindow();
      this.windows.set(dev, w);
    }
    return w;
  }

  sendEmergencyOff(deviceId: number, _packet: Buffer, now: number): GateValue {
    if (this.protected.has(deviceId)) {
      this.log.event(now, deviceId, null, "COMMAND", false, "CMD_REFUSED", "emergency OFF to a critical building");
      this.log.alert(
        now,
        deviceId,
        "EMERGENCY_CRITICAL_REFUSED",
        "an emergency order tried to switch off a critical building: refused by the gateway"
      );
      return Gate.REFUSED;
    }
    this.breaker.emergencyOff(deviceId);
    this.log.event(now, deviceId, null, "COMMAND", true, "CMD_EMERGENCY", "OFF");
    return Gate.SEND;
  }

  sendCommand(deviceId: number, action: ActionValue, packet: Buffer, now: number): GateValue {
    const wasTripped = this.breaker.tripped;
    const gate = this.breaker.submit(deviceId, action, packet, now);
    this.log.event(now, deviceId, null, "COMMAND", gate === Gate.SEND, `CMD_${gate}`, ACTION_NAMES[action]);
    if (gate === Gate.HELD && !wasTripped) {
      const b = this.breaker;
      if (b.tripReason === "CREEPING") {
        this.log.alert(
          now,
          null,
          "CREEPING_BLACKOUT",
          `OFFs kept coming just under the 10-min limit: more than ${b.slowLimit} in 1 hour. Every further OFF is held for a supervisor`
        );
      } else if (b.tripReason === "DARK_CAP") {
        this.log.alert(
          now,
          null,
          "BLACKOUT_CAP_REACHED",
          `${b.offNow.size} of ${b.areaSize} homes already switched off by command (cap ${b.darkCap}, 20%). Every further OFF is held for a supervisor`
        );
      } else {
        this.log.alert(now, null, "MASS_DISCONNECT_BLOCKED", `more than ${b.offLimit} OFFs in 10 min`);
      }
    }
    return gate;
  }

  receive(packet: Uint8Array, now: number): Decision {
    const header = peekHeader(packet);
    if (typeof header === "string") {
      return this.reject(now, null, header as VerdictValue);
    }
    if (header.msgClass === MsgClass.COMMAND) {
      return this.reject(now, header, Verdict.BAD_CLASS, "commands never travel meter -> gateway");
    }

    const dev = header.deviceId;
    if (!this.store.has(dev)) {
      return this.reject(now, header, Verdict.UNKNOWN_DEVICE);
    }
    if (this.quarantined.has(dev) && header.msgClass !== MsgClass.ACK) {
      if (this.switchedOff.has(dev)) {
        this.log.event(
          now,
          dev,
          header.counter,
          MSG_CLASS_NAMES[header.msgClass],
          false,
          Verdict.DISCONNECTED,
          "blocked and switched off: ignored"
        );
        return {
          verdict: Verdict.DISCONNECTED,
          accepted: false,
          deviceId: dev,
          counter: header.counter,
          msgClass: header.msgClass,
          totalWh: null,
          alarm: null,
          ack: null,
          alert: null,
        };
      }
      this.blockedLast.set(dev, Buffer.from(packet));
      return this.reject(now, header, Verdict.QUARANTINED, this.quarantined.get(dev) ?? "");
    }

    // 4. seen before? (look only)
    const window = this.getWindow(dev);
    const seen = window.check(header.counter, packet);
    if (seen === Seen.TOO_OLD) return this.reject(now, header, Verdict.TOO_OLD);
    if (seen === Seen.SAME) return this.reject(now, header, Verdict.DUPLICATE, "identical copy (network)");

    // 5. seal (crypto check). v5: BEFORE spending a rate-limit ticket.
    let opened = openMessage(packet, this.store.keyFor);
    if (!opened.ok && opened.reason === Verdict.TAG_FAIL) {
      const oldKey = this.store.oldLineKey(header);
      if (oldKey) {
        const retry = openMessage(packet, () => oldKey);
        if (retry.ok) {
          this.store.cancelRekey(dev);
          this.log.event(
            now,
            dev,
            header.counter,
            "KEY",
            false,
            "REKEY_NOT_RECEIVED",
            "meter still uses its old key: key change cancelled, send it again"
          );
          opened = retry;
        }
      }
    }
    if (!opened.ok) {
      return this.reject(now, header, opened.reason as VerdictValue);
    }
    if (seen === Seen.DIFFERENT) {
      this.quarantine(dev, "CLONE_DETECTED", now);
      return this.reject(now, header, Verdict.CLONE_DETECTED, "same token, different content, valid seal");
    }

    // 6. flooding? Only a PROVEN message from this meter spends its ticket.
    if (!this.limiter.allow(dev, now)) {
      return this.reject(now, header, Verdict.RATE_LIMIT, "this meter itself sends too fast");
    }

    const payload = opened.payload!;
    if (header.msgClass === MsgClass.ALARM) {
      const code = decodeAlarm(payload);
      const decision = this.accept(now, header, packet, { alarm: code });
      if (code === AlarmCode.COVER_OPEN) this.quarantine(dev, "COVER_OPEN", now);
      return decision;
    }

    if (header.msgClass === MsgClass.ACK) {
      const ack = decodeAck(payload);
      if (ack.relayOn) this.switchedOff.delete(dev);
      else this.switchedOff.add(dev);
      return this.accept(now, header, packet, { ack });
    }

    const total = decodeTotal(payload);
    const limit = MAX_WH_PER_SLOT[this.roles.get(dev) ?? "house"] ?? MAX_WH_PER_SLOT.house;
    const problem = this.totals.check(dev, header.counter, total, limit);
    if (problem) {
      return this.reject(now, header, problem as VerdictValue, `total ${total} Wh`);
    }

    this.totals.record(dev, header.counter, total);
    this.book.record(dev, header.counter, Math.floor(now / SLOT_MINUTES), total);
    return this.accept(now, header, packet, { total });
  }

  private accept(
    now: number,
    header: Header,
    packet: Uint8Array,
    opts: { total?: number; alarm?: AlarmCodeValue; ack?: Ack }
  ): Decision {
    this.getWindow(header.deviceId).mark(header.counter, packet);
    if (this.store.markVerified(header)) {
      this.keyChanged(header.deviceId, header.counter, now);
    }
    let detail = "";
    if (opts.total !== undefined) detail = `total ${opts.total} Wh`;
    else if (opts.alarm !== undefined) detail = ALARM_CODE_NAMES[opts.alarm] ?? String(opts.alarm);
    else if (opts.ack !== undefined) {
      detail = `cmd #${opts.ack.commandCounter} ${CMD_RESULT_NAMES[opts.ack.result]} relay=${opts.ack.relayOn ? "ON" : "OFF"}`;
    }
    this.log.event(now, header.deviceId, header.counter, MSG_CLASS_NAMES[header.msgClass], true, Verdict.ACCEPTED, detail);
    return {
      verdict: Verdict.ACCEPTED,
      accepted: true,
      deviceId: header.deviceId,
      counter: header.counter,
      msgClass: header.msgClass,
      totalWh: opts.total ?? null,
      alarm: opts.alarm ?? null,
      ack: opts.ack ?? null,
      alert: null,
    };
  }

  private keyChanged(dev: number, counter: number, now: number): void {
    this.log.event(now, dev, counter, "KEY", true, "KEY_CHANGED", "first message under the new key: old key retired");
    if (this.quarantined.get(dev) === "CLONE_DETECTED") {
      this.quarantined.delete(dev);
      this.log.event(now, dev, null, "KEY", true, "UNBLOCKED", "was CLONE_DETECTED: the copied key no longer works");
    }
  }

  beginRekey(deviceId: number, now: number): [number, Buffer] {
    const start = epochOf(this.getWindow(deviceId).highest) + REKEY_LEAD_EPOCHS;
    const newKey = this.store.beginRekey(deviceId, start);
    this.log.event(
      now,
      deviceId,
      null,
      "COMMAND",
      true,
      "CMD_REKEY",
      `new key starts at epoch ${start} (message #${start * EPOCH_LEN})`
    );
    return [start, newKey];
  }

  private watchBrokenSeals(now: number, detail: string): string | null {
    this.brokenSeals.push(now);
    while (this.brokenSeals.length > 0 && this.brokenSeals[0] < now - WARD_SEAL_WINDOW_MIN) {
      this.brokenSeals.shift();
    }
    if (this.brokenSeals.length < WARD_SEAL_LIMIT) return null;
    if (this.wardAlertAt !== null && now - this.wardAlertAt < WARD_SEAL_WINDOW_MIN) return null;
    this.wardAlertAt = now;
    this.log.alert(
      now,
      null,
      "WARD_SEAL_GUESSING",
      `${this.brokenSeals.length} broken seals in ${WARD_SEAL_WINDOW_MIN} min across this ward (${detail}): someone is guessing seals`
    );
    return "WARD_SEAL_GUESSING";
  }

  private reject(now: number, header: Header | null, verdict: VerdictValue, detail = ""): Decision {
    const dev = header ? header.deviceId : null;
    this.log.event(
      now,
      dev,
      header ? header.counter : null,
      header ? MSG_CLASS_NAMES[header.msgClass] : null,
      false,
      verdict,
      detail
    );
    let alert: string | null = null;
    const wardAlert = verdict === Verdict.TAG_FAIL ? this.watchBrokenSeals(now, `latest aimed at #${dev}`) : null;
    if (dev !== null) {
      if (ALERT_IMMEDIATELY.has(verdict)) {
        alert = this.rules.mayAlert(dev, verdict, now) ? verdict : null;
      } else {
        alert = this.rules.observe(dev, verdict, now);
      }
      if (alert) this.log.alert(now, dev, alert, detail);
    }
    return {
      verdict,
      accepted: false,
      deviceId: dev,
      counter: header ? header.counter : null,
      msgClass: header ? header.msgClass : null,
      totalWh: null,
      alarm: null,
      ack: null,
      alert: alert ?? wardAlert,
    };
  }

  unblock(deviceId: number): string | null {
    const why = this.quarantined.get(deviceId) ?? null;
    this.quarantined.delete(deviceId);
    if (why !== null) {
      this.trust.scores.set(deviceId, TRUST_START);
      this.trust.status.set(deviceId, Trust.TRUSTED);
    }
    const packet = this.blockedLast.get(deviceId);
    this.blockedLast.delete(deviceId);
    if (packet) {
      const header = peekHeader(packet);
      if (typeof header !== "string") {
        const epoch = epochOf(header.counter);
        this.store.resync(deviceId, epoch, (key) => openMessage(packet, () => key).ok);
      }
    }
    return why;
  }

  quarantine(deviceId: number, why: string, now: number): void {
    if (!this.quarantined.has(deviceId)) {
      this.quarantined.set(deviceId, why);
      this.log.alert(now, deviceId, `QUARANTINED:${why}`);
    }
  }

  tick(now: number): HourReport[] {
    if (!this.witness) return [];
    const reports = this.witness.judgeReady(
      Math.floor(now / SLOT_MINUTES),
      this.switchedOff,
      new Set(this.quarantined.keys())
    );
    for (const r of reports) {
      if (r.status === "INCOMPLETE" || r.status === "UNCERTAIN") continue;
      const blamedMap = new Map(r.blamed);
      for (const hid of r.judged) {
        if (this.quarantined.has(hid)) continue;
        const share = blamedMap.get(hid);
        const change = share !== undefined ? this.trust.blame(hid, share) : this.trust.reward(hid);
        if (change === Trust.SUSPECT) {
          this.log.alert(now, hid, "THEFT_SUSPECT", `trust ${Math.round(this.trust.getScore(hid))}: send an inspector`);
        } else if (change === Trust.QUARANTINED) {
          this.quarantine(hid, "TRUST_LOW", now);
        }
      }
      if (r.status !== "CLEAN" && r.blamed.length > 0) {
        const names = r.blamed.map(([h, s]) => `#${h} (${Math.round(s * 100)}%)`).join(", ");
        this.log.event(
          now,
          r.transformerId,
          null,
          "WITNESS",
          false,
          r.status,
          `hour ${r.hour}: ${r.excessKwh.toFixed(2)} kWh missing, blamed ${names}`
        );
      }
      const unexplained = r.status === "UNMETERED" || r.status === "MIXED";
      if (unexplained) {
        this.log.event(
          now,
          r.transformerId,
          null,
          "WITNESS",
          false,
          r.status,
          `hour ${r.hour}: ${r.unexplainedKwh.toFixed(2)} kWh taken by no meter`
        );
      }
      this.trackerEvents(r, now);
      if (this.lines.observe(r.transformerId, unexplained)) {
        this.log.alert(
          now,
          r.transformerId,
          "UNMETERED_LOAD",
          "energy vanishing with no meter explaining it: inspect the line"
        );
      }
    }
    return reports;
  }

  private trackerEvents(r: HourReport, now: number): void {
    for (const [kind, dev, info] of r.trackerEvents) {
      if (kind === "CASE_OPENED") {
        this.log.event(
          now,
          dev,
          null,
          "WITNESS",
          false,
          "CASE_OPENED",
          `${Number(info.missing_kwh).toFixed(1)} kWh missing in ${info.hours} h: observing every home on this transformer`
        );
      } else if (kind === "NAMED") {
        if (this.quarantined.has(dev)) continue;
        const change = this.trust.nameSuspect(dev);
        if (change === Trust.SUSPECT) {
          this.log.alert(
            now,
            dev,
            "THEFT_SUSPECT",
            `${Math.round(Number(info.deficit) * 100)}% below its usual over ${info.hours} h ` +
              `(below in ${Math.round(Number(info.below_share) * 100)}% of hours): send an inspector`
          );
        }
      } else if (kind === "QUARANTINE") {
        this.trust.status.set(dev, Trust.QUARANTINED);
        this.quarantine(dev, "TRACKED_LOW", now);
      } else if (kind === "CASE_CLOSED") {
        this.log.event(
          now,
          dev,
          null,
          "WITNESS",
          true,
          "CASE_CLOSED",
          `energy balances again after ${info.hours} h; named ${JSON.stringify(info.named)}`
        );
      }
    }
  }

  latestTotal(deviceId: number): [number, number] | null {
    return this.totals.latest(deviceId);
  }

  memoryBytes(): number {
    let total = 0;
    for (const w of this.windows.values()) total += w.memoryBytes();
    return total;
  }
}
