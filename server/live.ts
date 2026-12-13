// Phase 9: LiveCity wrapping Simulation with control-room commands, 3-of-3 emergency, slow-thieves demo, and JSON views.

import { createHash } from "node:crypto";
import type { Card } from "./attacks/lab.ts";
import {
  EmergencyVerifier,
  OFFICIALS,
  OFFICIAL_NAMES,
  Officials,
  Order,
  VALID_MIN,
} from "./commands/emergency.ts";
import { CommandIssuer } from "./commands/issuer.ts";
import { EPOCH_LEN, epochOf, ratchet } from "./crypto/keys.ts";
import type { ActionValue } from "./crypto/packet.ts";
import {
  ACTION_NAMES,
  Action,
  CMD_RESULT_NAMES,
  CmdResult,
  MsgClass,
  encodeTotal,
  sealMessage,
} from "./crypto/packet.ts";
import { Gate } from "./gateway/breaker.ts";
import type { Decision } from "./gateway/verify.ts";
import type { HourReport } from "./gateway/witness.ts";
import { WARD_NAMES } from "./grid/model.ts";
import type { LinkConfig } from "./net/link.ts";
import { bengaluruRainLink, perfectLink } from "./net/link.ts";
import { Simulation } from "./sim/runner.ts";

export const OFF_REPORT = "OFF_REPORT";
const MAX_FEED_EVENTS = 60;

const WEATHER: Record<string, () => LinkConfig> = {
  perfect: () => perfectLink(),
  rain: () => bengaluruRainLink(),
};

function roundN(x: number, digits: number): number {
  const m = 10 ** digits;
  return Math.round(x * m) / m;
}

export function reportDict(r: HourReport): Record<string, unknown> {
  return {
    transformer_id: r.transformerId,
    hour: r.hour,
    status: r.status,
    sent_kwh: roundN(r.sentKwh, 3),
    houses_kwh: roundN(r.housesKwh, 3),
    expected_loss_kwh: roundN(r.expectedLossKwh, 3),
    excess_kwh: roundN(r.excessKwh, 3),
    unexplained_kwh: roundN(r.unexplainedKwh, 3),
    gap_fraction: roundN(r.gapFraction, 4),
    blamed: r.blamed.map(([house, share]) => ({ house, share: roundN(share, 3) })),
  };
}

export function cardMessage(card: Card): Record<string, unknown> {
  return { type: "attack", card };
}

interface DemoState {
  transformer: number;
  thieves: number[];
  fraction: number;
  startHour: number;
  stopped: boolean;
}

function fingerprint(key: Buffer | null): string | null {
  if (!key) return null;
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function differs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return (
    a.trust !== b.trust ||
    a.status !== b.status ||
    a.relay_on !== b.relay_on ||
    a.key_changes !== b.key_changes ||
    JSON.stringify(a.truth) !== JSON.stringify(b.truth)
  );
}

export class LiveCity {
  weather: string;
  seed: number;
  readonly sim: Simulation;
  readonly issuer: CommandIssuer;
  outage = false;
  readonly lastReport = new Map<number, Record<string, unknown>>();
  private eventCursor = 0;
  private alertCursor = 0;
  private lastMeterView = new Map<number, Record<string, unknown>>();
  demo: DemoState | null = null;

  readonly officials = new Officials();
  emergencyOrder: Order | null = null;
  emergencySigs: Record<string, Buffer> = {};
  emergencyLast: Record<string, unknown> | null = null;
  offReports = 0;
  emergencyDone: [Order, Record<string, Buffer>] | null = null;
  emergencyDark = new Set<number>();
  restoring: number[] = [];
  cloneKits = new Map<number, [Buffer, number]>();
  lastKeyChange: Record<string, unknown> | null = null;
  private ordersCount = 0;

  static readonly CLONE_HOUSE = 47;
  static readonly DEMO_TRANSFORMER = 9002;

  constructor(weather: string = "perfect", seed: number = 42) {
    this.weather = weather;
    this.seed = seed;
    const linkFn = WEATHER[weather] ?? WEATHER.perfect;
    this.sim = new Simulation({ link: linkFn(), masterSeed: seed });
    this.issuer = new CommandIssuer(this.sim.store);
    const pub = this.officials.publicKeys();
    const critical = new Set<number>();
    for (const [hid, h] of this.sim.city.houses) {
      if (h.critical) critical.add(hid);
    }
    for (const g of this.gateway.wards.values()) {
      g.emergency = new EmergencyVerifier(pub);
      g.protected = new Set(critical);
    }
    for (const m of this.meters()) {
      this.lastMeterView.set(m.id as number, m);
    }
  }

  get gateway() {
    return this.sim.gateway;
  }

  clock(): Record<string, unknown> {
    const minute = Math.trunc(this.sim.now);
    const day = Math.floor(minute / 1440) + 1;
    const mod = minute % 1440;
    const hh = String(Math.floor(mod / 60)).padStart(2, "0");
    const mm = String(mod % 60).padStart(2, "0");
    return {
      slot: this.sim.slot,
      minute,
      day,
      clock: `${hh}:${mm}`,
      second_key_wait: this.secondKeyWait(),
    };
  }

  secondKeyWait(): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const [hid, h] of this.sim.city.houses) {
      if (!h.critical) continue;
      const p = this.sim.fleet.meters.get(hid)!.safety.pendingOff;
      if (p && this.sim.now <= p.until) {
        out.push({
          device_id: hid,
          label: h.label,
          name: h.name,
          first_approver: p.approver,
          until_minute: p.until,
        });
      }
    }
    return out;
  }

  tick(): Record<string, unknown> {
    const reports = this.sim.step();
    const now = this.sim.now;
    let acks = 0;
    for (const d of this.sim.lastDecisions) {
      if (d.accepted && d.msgClass === MsgClass.ACK && d.ack && d.deviceId !== null) {
        if (this.issuer.onAck(d.deviceId, d.ack)) acks += 1;
      }
    }
    for (const [dev, packet] of this.issuer.resends(now)) {
      this.downlink(dev, packet);
    }
    for (const [dev, packet] of this.gateway.breaker.releaseDue(now)) {
      this.downlink(dev, packet);
    }
    this.restoreStep();
    for (const r of reports) {
      this.lastReport.set(r.transformerId, reportDict(r));
    }
    const verdicts: Record<string, number> = {};
    for (const d of this.sim.lastDecisions) {
      const k = this.countAs(d);
      verdicts[k] = (verdicts[k] ?? 0) + 1;
    }
    this.offReports += verdicts[OFF_REPORT] ?? 0;
    return {
      type: "tick",
      ...this.clock(),
      verdicts,
      acks_closed: acks,
      reports: reports.map(reportDict),
      ...this.news(),
    };
  }

  private reasonCounts(): Record<string, number> {
    const c = { ...this.gateway.log.reasonCounts() };
    if (this.offReports > 0) {
      c.ACCEPTED = (c.ACCEPTED ?? 0) - this.offReports;
      c[OFF_REPORT] = this.offReports;
    }
    return c;
  }

  private countAs(d: Decision): string {
    if (
      d.accepted &&
      d.msgClass === MsgClass.READING &&
      d.deviceId !== null &&
      this.gateway.switchedOff.has(d.deviceId)
    ) {
      return OFF_REPORT;
    }
    return d.verdict;
  }

  news(): Record<string, unknown> {
    const log = this.gateway.log;
    const events = log.eventsSince(this.eventCursor, 1_000_000);
    if (events.length > 0) this.eventCursor = events[events.length - 1].id;
    const alerts = log.alertsSince(this.alertCursor);
    if (alerts.length > 0) this.alertCursor = alerts[alerts.length - 1].id;

    const changed: Record<string, unknown>[] = [];
    for (const m of this.meters()) {
      const id = m.id as number;
      const old = this.lastMeterView.get(id);
      if (!old || differs(old, m)) changed.push(m);
      this.lastMeterView.set(id, m);
    }
    return {
      events: events.slice(-MAX_FEED_EVENTS),
      events_total: events.length,
      cases: this.cases(),
      scoreboard: this.scoreboard(),
      alerts,
      changed,
      link: this.linkView(),
      breaker: this.breakerView(),
      commands: this.commandsView(),
      gateways: this.gatewaysView(),
      emergency: this.emergencyView(),
    };
  }

  command(deviceId: number, action: ActionValue, approver: number = 1, confirm: boolean = false): Record<string, unknown> {
    if (!this.sim.city.houses.has(deviceId)) {
      throw new Error(`house ${deviceId} does not exist`);
    }
    const now = this.sim.now;
    const packet = this.issuer.issue(deviceId, action, now, approver, confirm);
    if (!packet) {
      return {
        device_id: deviceId,
        issued: false,
        why: "Stop-and-Wait: this meter still has a command waiting for its ACK",
      };
    }
    const gate = this.gateway.sendCommand(deviceId, action, packet, now);
    if (gate === Gate.HELD) {
      this.issuer.outstanding.delete(deviceId);
    }
    const delivered = gate === Gate.SEND ? this.downlink(deviceId, packet) : false;
    const result = this.issuer.results.get(deviceId);
    const status =
      gate === Gate.SEND && !this.issuer.outstanding.has(deviceId)
        ? result ?? "DONE"
        : gate === Gate.SEND
        ? "WAITING_FOR_ACK"
        : gate;
    return {
      device_id: deviceId,
      issued: true,
      action: ACTION_NAMES[action],
      gate,
      reached_meter: delivered,
      status,
    };
  }

  cloneLive(houseId?: number): Record<string, unknown> {
    const hid = houseId ?? LiveCity.CLONE_HOUSE;
    const meter = this.sim.fleet.meters.get(hid);
    const house = this.sim.city.houses.get(hid);
    if (!meter || !house) throw new Error(`house ${hid} does not exist`);
    const token = meter.counter + 1;
    const fakeTotal = Math.trunc(meter.totalWh) + 1;
    const stolen = meter.keyForCounter(token);
    this.cloneKits.set(hid, [Buffer.from(stolen), meter.currentEpoch]);
    const fake = sealMessage(stolen, MsgClass.READING, hid, token, encodeTotal(fakeTotal));
    const verdict = this.gateway.receive(fake, this.sim.now).verdict;
    return {
      house: hid,
      label: house.label,
      token,
      fake_total_wh: fakeTotal,
      verdict,
    };
  }

  changeKey(houseId: number): Record<string, unknown> {
    const house = this.sim.city.houses.get(houseId);
    const meter = this.sim.fleet.meters.get(houseId);
    if (!house || !meter) throw new Error(`house ${houseId} does not exist`);
    if (meter.tampered) {
      const err = new Error(
        "this meter's cover was opened and its keys wiped: an inspector must fit a new meter on site"
      );
      (err as Error & { status?: number }).status = 409;
      throw err;
    }
    const now = this.sim.now;
    const oldFp = fingerprint(meter.flash.key);
    const wasBlocked = this.gateway.getQuarantinedReason(houseId);
    const [start, newKey] = this.gateway.beginRekey(houseId, now);
    const packet = this.issuer.issueRekey(houseId, newKey, start, now);
    if (!packet) {
      this.sim.store.cancelRekey(houseId);
      return {
        house: houseId,
        issued: false,
        why: "Stop-and-Wait: this meter still has a command waiting for its ACK",
      };
    }
    const delivered = this.downlink(houseId, packet);
    const state = this.sim.store.rekeyState(houseId);
    const result = this.issuer.results.get(houseId);
    const confirmed =
      delivered &&
      state.pending_from_epoch === null &&
      result === CMD_RESULT_NAMES[CmdResult.DONE];
    this.lastKeyChange = {
      house: houseId,
      label: house.label,
      name: house.name,
      issued: true,
      reached_meter: delivered,
      confirmed,
      status: result ?? "WAITING_FOR_ACK",
      start_epoch: start,
      first_message: start * EPOCH_LEN,
      old_key: oldFp,
      new_key: confirmed ? fingerprint(newKey) : null,
      changes: state.changes,
      was_blocked: wasBlocked,
      unblocked: wasBlocked === "CLONE_DETECTED" && !this.gateway.isQuarantined(houseId),
      command_bytes: packet.length,
    };
    return this.lastKeyChange;
  }

  cloneRetry(houseId?: number): Record<string, unknown> {
    const hid = houseId ?? LiveCity.CLONE_HOUSE;
    const kit = this.cloneKits.get(hid);
    const meter = this.sim.fleet.meters.get(hid);
    const house = this.sim.city.houses.get(hid);
    if (!kit || !meter || !house) {
      throw new Error(`no copied key for house ${hid}: run the clone first`);
    }
    let [key, epoch] = kit;
    const token = meter.counter + 1;
    const target = epochOf(token);
    for (let i = 0; i < Math.max(0, target - epoch); i++) {
      key = ratchet(key);
    }
    const fake = sealMessage(key, MsgClass.READING, hid, token, encodeTotal(Math.trunc(meter.totalWh) + 1));
    const verdict = this.gateway.receive(fake, this.sim.now).verdict;
    const old = sealMessage(kit[0], MsgClass.READING, hid, kit[1] * EPOCH_LEN + (EPOCH_LEN - 1), encodeTotal(1));
    const oldVerdict = this.gateway.receive(old, this.sim.now).verdict;
    return {
      house: hid,
      label: house.label,
      token,
      verdict,
      old_epoch_verdict: oldVerdict,
      key_changes: this.sim.store.rekeyState(hid).changes,
    };
  }

  block(houseId: number): Record<string, unknown> {
    const house = this.sim.city.houses.get(houseId);
    if (!house) throw new Error(`house ${houseId} does not exist`);
    if (house.critical) {
      const err = new Error(`${house.name || house.label} is a critical building: one operator can't block it`);
      (err as Error & { status?: number }).status = 403;
      throw err;
    }
    this.gateway.quarantine(houseId, "OPERATOR", this.sim.now);
    return { house: houseId, label: house.label, blocked: true, ...this.caughtView() };
  }

  unblock(houseId: number): Record<string, unknown> {
    const house = this.sim.city.houses.get(houseId);
    if (!house) throw new Error(`house ${houseId} does not exist`);
    const gw = this.gateway.gatewayFor(houseId);
    const why = gw.unblock(houseId);
    if (why !== null) {
      this.gateway.log.event(this.sim.now, houseId, null, "OPERATOR", true, "UNBLOCKED", `was ${why}`);
    }
    return { house: houseId, label: house.label, blocked: false, was: why, ...this.caughtView() };
  }

  caughtView(): Record<string, unknown> {
    const gw = this.gateway;
    const city = this.sim.city;
    const now = this.sim.now;
    const qMap = gw.quarantinedMap();
    const homes: Record<string, unknown>[] = [];
    for (const hid of [...qMap.keys()].sort((a, b) => a - b)) {
      const house = city.houses.get(hid);
      if (!house) continue;
      const b = gw.gatewayFor(hid).breaker;
      homes.push({
        id: hid,
        label: house.label,
        name: house.name,
        why: qMap.get(hid),
        critical: house.critical,
        off: gw.switchedOff.has(hid),
        held: b.held.some(([d]) => d === hid),
        room: b.room(now),
        free_at: b.freeAgainAt(),
      });
    }
    return {
      now,
      homes,
      off_limit: Math.floor(gw.breaker.offLimit / Math.max(1, gw.wards.size)),
    };
  }

  switchOffCaught(ids?: number[] | null): Record<string, unknown> {
    const gw = this.gateway;
    const city = this.sim.city;
    const now = this.sim.now;
    const idSet = ids ? new Set(ids) : null;
    const sent: number[] = [];
    const waiting: number[] = [];
    const qIds = [...gw.quarantinedMap().keys()].sort((a, b) => a - b);
    for (const hid of qIds) {
      const house = city.houses.get(hid);
      if (idSet && !idSet.has(hid)) continue;
      if (!house || house.critical || gw.switchedOff.has(hid) || this.issuer.outstanding.has(hid)) {
        continue;
      }
      if (gw.gatewayFor(hid).breaker.room(now) > 0 && this.command(hid, Action.OFF).gate === "SEND") {
        sent.push(hid);
      } else {
        waiting.push(hid);
      }
    }
    return { sent, waiting, ...this.caughtView() };
  }

  releaseHeld(): Record<string, unknown> {
    const released = this.gateway.breaker.supervisorRelease();
    const now = this.sim.now;
    for (const [dev, old] of released) {
      this.issuer.outstanding.delete(dev);
      const fresh = this.issuer.issue(dev, Action.OFF, now);
      this.downlink(dev, fresh ?? old);
    }
    this.gateway.log.event(now, null, null, "COMMAND", true, "SUPERVISOR_RELEASE", `${released.length} held OFFs approved`);
    return { released: released.length };
  }

  // ------------------------------------------------------------ national emergency (3 of 3)
  emergencyNew(): Record<string, unknown> {
    this.ordersCount += 1;
    const now = this.sim.now;
    const wards = [...this.gateway.wards.keys()].sort((a, b) => a - b);
    this.emergencyOrder = new Order(this.ordersCount, wards, now, now + VALID_MIN);
    this.emergencySigs = {};
    this.emergencyLast = null;
    return this.emergencyView();
  }

  emergencySign(official: string): Record<string, unknown> {
    if (!this.emergencyOrder) throw new Error("no open order: write one first");
    this.emergencySigs[official] = this.officials.sign(official, this.emergencyOrder);
    return this.emergencyView();
  }

  emergencyExecute(forge?: string | null, replay: boolean = false, sneakCritical: boolean = false): Record<string, unknown> {
    let order: Order;
    let sigs: Record<string, Buffer>;
    if (replay) {
      if (!this.emergencyDone) throw new Error("no order has been carried out yet");
      order = this.emergencyDone[0];
      sigs = { ...this.emergencyDone[1] };
    } else {
      if (!this.emergencyOrder) throw new Error("no open order: write one first");
      order = this.emergencyOrder;
      sigs = { ...this.emergencySigs };
    }
    if (forge) {
      sigs[forge] = new Officials().sign(forge, order);
    }
    const now = this.sim.now;
    const gws = this.gateway;
    const wards: Record<string, unknown>[] = [];
    let allOk = true;

    for (const [w, g] of gws.wards) {
      if (gws.down.has(w)) {
        wards.push({ ward: w, name: WARD_NAMES[w] ?? `Ward ${w}`, ok: false, reason: "GATEWAY_DOWN" });
        allOk = false;
        continue;
      }
      const [ok, reason] = g.emergency!.check(order, sigs, w, now);
      const keptOn: string[] = [];
      const criticalRefused: string[] = [];
      let off = 0;
      let confirmedOff = 0;
      if (ok) {
        for (const [hid, h] of this.sim.city.houses) {
          if (h.ward !== w) continue;
          if (h.critical) {
            keptOn.push(h.name || h.label);
            if (sneakCritical) {
              const packet = this.issuer.issue(hid, Action.OFF, now);
              if (packet && g.sendEmergencyOff(hid, packet, now) === Gate.REFUSED) {
                this.issuer.outstanding.delete(hid);
                criticalRefused.push(h.name || h.label);
              }
            }
            continue;
          }
          if (g.switchedOff.has(hid)) continue;
          this.issuer.outstanding.delete(hid);
          const packet = this.issuer.issue(hid, Action.OFF, now);
          if (!packet) continue;
          g.sendEmergencyOff(hid, packet, now);
          this.downlink(hid, packet);
          this.emergencyDark.add(hid);
          this.restoring = this.restoring.filter((x) => x !== hid);
          off += 1;
        }
        for (const [hid, h] of this.sim.city.houses) {
          if (h.ward === w && g.switchedOff.has(hid)) confirmedOff += 1;
        }
      } else {
        allOk = false;
      }
      wards.push({
        ward: w,
        name: WARD_NAMES[w] ?? `Ward ${w}`,
        ok,
        reason,
        off,
        kept_on: keptOn,
        critical_refused: criticalRefused,
        ...(ok ? { confirmed_off: confirmedOff } : {}),
      });
    }

    if (allOk) {
      this.emergencyDone = [order, sigs];
      this.emergencyOrder = null;
      this.emergencySigs = {};
      const totalOff = wards.reduce((sum, r) => sum + ((r.off as number) || 0), 0);
      gws.log.alert(
        now,
        null,
        "NATIONAL_EMERGENCY",
        `order #${order.number} verified 3 of 3 by every gateway: ${totalOff} homes switched off, critical buildings kept ON`
      );
    } else {
      const why = wards
        .filter((r) => !r.ok)
        .map((r) => `ward ${r.ward}: ${r.reason}`)
        .join("; ");
      gws.log.alert(now, null, "EMERGENCY_REFUSED", `order #${order.number} refused (${why})`);
    }
    this.emergencyLast = { order: order.number, ok: allOk, forged: forge ?? null, replay, wards };
    return this.emergencyView();
  }

  emergencyLift(): Record<string, unknown> {
    const offSet = this.gateway.switchedOff;
    this.restoring = [...this.emergencyDark].filter((h) => offSet.has(h)).sort((a, b) => a - b);
    this.emergencyDark = new Set();
    this.gateway.log.event(
      this.sim.now,
      null,
      null,
      "COMMAND",
      true,
      "EMERGENCY_LIFTED",
      `${this.restoring.length} homes to switch back on in batches`
    );
    this.restoreStep();
    return this.emergencyView();
  }

  private restoreStep(): void {
    if (this.restoring.length === 0) return;
    const now = this.sim.now;
    const gws = this.gateway;
    const keep: number[] = [];
    const room = new Map<number, number>();
    for (const [w, g] of gws.wards) room.set(w, g.breaker.onRoom(now));
    const offSet = gws.switchedOff;
    for (const hid of this.restoring) {
      const w = gws.wardOf.get(hid);
      if (!offSet.has(hid)) continue;
      if (w !== undefined && (room.get(w) ?? 0) > 0 && !this.issuer.outstanding.has(hid)) {
        if (this.command(hid, Action.ON).gate === "SEND") {
          room.set(w, (room.get(w) ?? 1) - 1);
          continue;
        }
      }
      keep.push(hid);
    }
    this.restoring = keep;
  }

  emergencyWaiting(): boolean {
    return this.emergencyOrder !== null && this.sim.now <= this.emergencyOrder.expiresAt;
  }

  emergencyView(): Record<string, unknown> {
    const o = this.emergencyOrder;
    const gws = this.gateway;
    const offSet = gws.switchedOff;
    let dark = 0;
    for (const h of this.sim.city.houses.keys()) if (offSet.has(h)) dark += 1;
    let darkByOrder = 0;
    for (const h of this.emergencyDark) if (offSet.has(h)) darkByOrder += 1;
    const pubKeys = this.officials.publicKeys();
    return {
      officials: OFFICIALS.map((k) => ({
        key: k,
        name: OFFICIAL_NAMES[k],
        public_key: pubKeys[k].toString("hex").slice(0, 16),
        signed: k in this.emergencySigs,
        signature: this.emergencySigs[k] ? this.emergencySigs[k].toString("hex").slice(0, 24) : null,
      })),
      order: o
        ? {
            number: o.number,
            text: o.text(),
            wards: [...o.wards],
            expires_at: o.expiresAt,
            expired: this.sim.now > o.expiresAt,
            message_hex: o.message().toString("hex"),
          }
        : null,
      last: this.emergencyLast,
      dark_by_order: darkByOrder,
      restoring: this.restoring.length,
      homes: this.sim.city.houses.size,
      dark_now: dark,
      can_replay: this.emergencyDone !== null,
      now: this.sim.now,
    };
  }

  private downlink(deviceId: number, packet: Buffer): boolean {
    if (this.outage) return false;
    const ack = this.sim.fleet.meters.get(deviceId)!.handleCommand(packet, this.sim.now);
    if (ack) {
      const d = this.gateway.receive(ack, this.sim.now);
      if (d.accepted && d.ack) this.issuer.onAck(deviceId, d.ack);
    }
    return true;
  }

  // ------------------------------------------------------------ live attacks & knobs
  steal(houseId: number, fraction: number): Record<string, unknown> {
    if (!this.sim.city.houses.has(houseId)) throw new Error(`house ${houseId} does not exist`);
    this.sim.steal(houseId, fraction);
    return { house: houseId, hides: fraction };
  }

  hook(transformerId: number, kw: number): Record<string, unknown> {
    if (!this.sim.city.transformers.has(transformerId)) {
      throw new Error(`transformer ${transformerId} does not exist`);
    }
    this.sim.hook(transformerId, kw);
    return { transformer: transformerId, kw };
  }

  openCover(deviceId: number): Record<string, unknown> {
    const meter = this.sim.fleet.meters.get(deviceId);
    if (!meter) throw new Error(`meter ${deviceId} does not exist`);
    const alarm = meter.openCover();
    if (alarm) this.sim.link.send(alarm, this.sim.slot);
    return { device_id: deviceId, alarm_sent: alarm !== null };
  }

  setOutage(down: boolean): Record<string, unknown> {
    this.outage = down;
    this.sim.link.down = down;
    return { outage: down };
  }

  setWeather(name: string): Record<string, unknown> {
    if (!(name in WEATHER)) throw new Error(`weather must be one of ${Object.keys(WEATHER).sort().join(", ")}`);
    this.weather = name;
    this.sim.link.config = WEATHER[name]();
    return { weather: name };
  }

  setGateway(ward: number, up: boolean): Record<string, unknown> {
    this.gateway.setDown(ward, !up, this.sim.now);
    return { ward, up };
  }

  // ------------------------------------------------------------ views
  private houseStatus(hid: number): string {
    if (this.gateway.isQuarantined(hid)) return "QUARANTINED";
    return this.gateway.trust.getStatus(hid);
  }

  meters(): Record<string, unknown>[] {
    const gw = this.gateway;
    const city = this.sim.city;
    const fleet = this.sim.fleet;
    const offSet = gw.switchedOff;
    const flagged = gw.flaggedLines;
    const out: Record<string, unknown>[] = [];

    for (const [hid, h] of city.houses) {
      const m = fleet.meters.get(hid)!;
      const latest = gw.latestTotal(hid);
      out.push({
        id: hid,
        role: "house",
        label: h.label,
        kind: h.kind,
        name: h.name,
        ward: h.ward,
        transformer_id: h.transformerId,
        critical: h.critical,
        trust: Math.round(gw.trust.getScore(hid) * 10) / 10,
        status: this.houseStatus(hid),
        quarantine_reason: gw.getQuarantinedReason(hid),
        relay_on: !offSet.has(hid),
        total_wh: latest ? latest[1] : null,
        truth: { relay_on: m.relayOn, hides: m.underReport, cover_open: m.tampered },
        key_changes: this.sim.store.rekeyState(hid).changes,
      });
    }
    for (const [tid, t] of city.transformers) {
      const m = fleet.meters.get(tid)!;
      const latest = gw.latestTotal(tid);
      out.push({
        id: tid,
        role: "transformer",
        label: t.label,
        kind: "transformer",
        name: "",
        ward: t.ward,
        transformer_id: tid,
        critical: false,
        trust: null,
        status: gw.isQuarantined(tid) ? "QUARANTINED" : flagged.has(tid) ? "UNMETERED_LOAD" : "OK",
        quarantine_reason: gw.getQuarantinedReason(tid),
        relay_on: true,
        total_wh: latest ? latest[1] : null,
        truth: { hook_kw: fleet.hooks.get(tid) ?? 0.0, cover_open: m.tampered },
      });
    }
    return out;
  }

  linkView(): Record<string, unknown> {
    const s = this.sim.link.stats;
    return {
      weather: this.weather,
      outage: this.outage,
      in_flight: this.sim.link.inFlight(),
      sent: s.sent,
      dropped: s.dropped,
      duplicated: s.duplicated,
      corrupted: s.corrupted,
      delayed: s.delayed,
      delivered: s.delivered,
    };
  }

  breakerView(): Record<string, unknown> {
    const b = this.gateway.breaker;
    return {
      tripped: b.tripped,
      held: b.held.length,
      queued: b.queued.length,
      off_limit: b.offLimit,
      on_batch: b.onBatch,
      tripped_wards: b.trippedWards(),
    };
  }

  gatewaysView(): Record<string, unknown>[] {
    const gws = this.gateway;
    return [...gws.wards.entries()].map(([w, g]) => ({
      ward: w,
      name: WARD_NAMES[w] ?? `Ward ${w}`,
      up: !gws.down.has(w),
      devices: g.roles.size,
      memory_bytes: g.memoryBytes(),
      quarantined: g.quarantined.size,
      breaker_tripped: g.breaker.tripped,
    }));
  }

  commandsView(): Record<string, unknown> {
    const results: Record<string, string> = {};
    for (const [dev, r] of this.issuer.results) results[String(dev)] = r;
    return {
      waiting: [...this.issuer.outstanding.values()].map((o) => ({
        device_id: o.deviceId,
        action: ACTION_NAMES[o.action],
        tries: o.tries,
      })),
      results,
    };
  }

  // ------------------------------------------------------------ slow thieves demo
  startSlowThieves(transformerId?: number | null, homes: number = 5, fraction: number = 0.2): Record<string, unknown> {
    const city = this.sim.city;
    const tid = transformerId ?? LiveCity.DEMO_TRANSFORMER;
    const tr = city.transformers.get(tid);
    if (!tr) throw new Error(`transformer ${tid} does not exist`);
    if (this.demo) this.stopSlowThieves();
    const ordinary = tr.houseIds.filter((h) => !city.houses.get(h)!.critical);
    const thieves = ordinary.slice(0, homes);
    for (const h of thieves) this.sim.steal(h, fraction);
    this.demo = {
      transformer: tid,
      thieves,
      fraction,
      startHour: Math.floor(Math.trunc(this.sim.now) / 60),
      stopped: false,
    };
    return this.slowThievesView();
  }

  stopSlowThieves(): Record<string, unknown> {
    if (this.demo) {
      for (const h of this.demo.thieves) this.sim.steal(h, 0.0);
      this.demo.stopped = true;
    }
    return this.slowThievesView();
  }

  slowThievesView(): Record<string, unknown> {
    const city = this.sim.city;
    const tid = this.demo ? this.demo.transformer : LiveCity.DEMO_TRANSFORMER;
    const tr = city.transformers.get(tid)!;
    const witness = this.gateway.wards.get(tr.ward)!.witness!;
    const tracker = witness.tracker;
    const matching = tracker.history.filter((c) => c.transformerId === tid);
    const c = matching.length > 0 ? matching[matching.length - 1] : null;
    const thiefSet = new Set(this.demo ? this.demo.thieves : []);
    const homes = tr.houseIds.map((hid) => {
      const h = city.houses.get(hid)!;
      const status = this.houseStatus(hid);
      const namedH = c?.named.get(hid);
      const quarH = c?.quarantined.get(hid);
      return {
        id: hid,
        label: h.label,
        kind: h.kind,
        critical: h.critical,
        rigged: thiefSet.has(hid),
        status,
        named_day: namedH !== undefined ? Math.floor(namedH / 24) + 1 : null,
        quarantined_day: quarH !== undefined ? Math.floor(quarH / 24) + 1 : null,
      };
    });
    const nowHour = Math.floor(Math.trunc(this.sim.now) / 60);
    const blamed = homes.filter((x) => x.status === "SUSPECT" || x.status === "QUARANTINED");
    return {
      active: Boolean(this.demo && !this.demo.stopped),
      transformer: { id: tid, label: tr.label, ward_name: WARD_NAMES[tr.ward] ?? `Ward ${tr.ward}` },
      fraction: this.demo ? this.demo.fraction : null,
      start_day: this.demo ? Math.floor(this.demo.startHour / 24) + 1 : null,
      day: Math.floor(nowHour / 24) + 1,
      learned: { line_loss: witness.loss.get(tid)!.learned, homes_usual: tracker.mature(tid) },
      case: c
        ? {
            opened_day: Math.floor(c.openedHour / 24) + 1,
            open: c.open,
            closed_day: c.closedHour !== null ? Math.floor(c.closedHour / 24) + 1 : null,
            observed_days: roundN(c.hours / 24, 1),
            missing_kwh: roundN(c.missingKwh, 2),
          }
        : null,
      diary: tracker.diaryView(tid),
      homes,
      caught: blamed.filter((x) => x.rigged).length,
      thieves: thiefSet.size,
      innocents_blamed: blamed.filter((x) => !x.rigged).length,
    };
  }

  cases(): Record<string, unknown>[] {
    const city = this.sim.city;
    const gw = this.gateway;
    const out: Record<string, unknown>[] = [];
    for (const wardGw of gw.wards.values()) {
      if (!wardGw.witness) continue;
      const tr = wardGw.witness.tracker;
      for (const c of tr.history) {
        const v = tr.caseView(c);
        const t = city.transformers.get(c.transformerId)!;
        v.label = t.label;
        v.ward = t.ward;
        v.ward_name = WARD_NAMES[t.ward] ?? `Ward ${t.ward}`;
        v.opened_minute = c.openedHour * 60 + 60;
        const houses = v.houses as Record<string, unknown>[];
        for (const h of houses) {
          const hid = h.house as number;
          const house = city.houses.get(hid)!;
          h.label = house.label;
          h.kind = house.kind;
          h.state = gw.isQuarantined(hid)
            ? "QUARANTINED"
            : this.houseStatus(hid) === "SUSPECT"
            ? "INSPECTOR_NEEDED"
            : c.open
            ? "OBSERVING"
            : "CLEARED";
          h.truth_hides = this.sim.fleet.meters.get(hid)!.underReport;
        }
        v.named = houses.filter((h) => h.named_hour !== null).map((h) => h.house);
        out.push(v);
      }
    }
    out.sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      return (b.opened_hour as number) - (a.opened_hour as number);
    });
    return out;
  }

  scoreboard(): Record<string, number> {
    const gw = this.gateway;
    const fleet = this.sim.fleet;
    const blamed: number[] = [];
    for (const hid of this.sim.city.houses.keys()) {
      if (gw.isQuarantined(hid) || this.houseStatus(hid) === "SUSPECT") blamed.push(hid);
    }
    const honest = (hid: number) => {
      const m = fleet.meters.get(hid)!;
      return m.underReport === 0 && !m.tampered;
    };
    return {
      suspects: blamed.filter((h) => !gw.isQuarantined(h)).length,
      quarantined: blamed.filter((h) => gw.isQuarantined(h)).length,
      named: blamed.length,
      innocents_blamed: blamed.filter(honest).length,
      open_cases: this.cases().filter((c) => Boolean(c.open)).length,
      hooks_flagged: gw.flaggedLines.size,
    };
  }

  state(): Record<string, unknown> {
    const city = this.sim.city;
    const wardIds = [...new Set([...city.transformers.values()].map((t) => t.ward))].sort((a, b) => a - b);
    return {
      ...this.clock(),
      wards: wardIds.map((w) => ({
        id: w,
        name: WARD_NAMES[w] ?? `Ward ${w}`,
        transformers: [...city.transformers.values()].filter((t) => t.ward === w).map((t) => t.deviceId),
      })),
      transformers: [...city.transformers.values()].map((t) => ({
        id: t.deviceId,
        label: t.label,
        ward: t.ward,
        house_ids: [...t.houseIds],
        last_hour: this.lastReport.get(t.deviceId) ?? null,
      })),
      meters: this.meters(),
      link: this.linkView(),
      breaker: this.breakerView(),
      commands: this.commandsView(),
      emergency: this.emergencyView(),
      gateways: this.gatewaysView(),
      alerts: this.gateway.log.alertsSince(0),
      reason_counts: this.reasonCounts(),
      gateway_memory_bytes: this.gateway.memoryBytes(),
      cases: this.cases(),
      scoreboard: this.scoreboard(),
      version: "v5",
      keys: this.keysView(),
      send_spread: { ...this.sim.sendSpread, delay_max_s: this.sim.jitterS },
      last_key_change: this.lastKeyChange,
    };
  }

  keysView(): Record<string, unknown> {
    const keys = this.sim.store;
    const changed: { house: number; changes: number }[] = [];
    for (const h of this.sim.city.houses.keys()) {
      const n = keys.rekeyState(h).changes;
      if (n > 0) changed.push({ house: h, changes: n });
    }
    return {
      master_on_gateways: false,
      wards: keys.wards.map((w) => ({
        ward: w,
        name: WARD_NAMES[w] ?? `Ward ${w}`,
        ward_key: fingerprint(keys.wardStore(w).secret),
        meters: this.gateway.wards.get(w)?.roles.size ?? 0,
      })),
      changed,
    };
  }
}
