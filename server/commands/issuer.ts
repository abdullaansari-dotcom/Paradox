// Phase 5: the city's side of ON/OFF commands (Stop-and-Wait ARQ).

import type { KeyStoreLike } from "../crypto/keys.ts";
import type { Ack, ActionValue, CmdResultValue } from "../crypto/packet.ts";
import { Action, CMD_RESULT_NAMES, CmdResult, MsgClass, encodeCommand, sealMessage } from "../crypto/packet.ts";

export const ACK_TIMEOUT_MIN = 1.0;
export const MAX_TRIES = 3;
export const DEFAULT_TTL_MIN = 10;

export const CmdStatus = {
  WAITING: "WAITING",
  GAVE_UP: "GAVE_UP",
} as const;
export type CmdStatusValue = (typeof CmdStatus)[keyof typeof CmdStatus];

export interface Outstanding {
  deviceId: number;
  counter: number;
  action: ActionValue;
  packet: Buffer;
  sentAt: number;
  tries: number;
}

export class CommandIssuer {
  readonly store: KeyStoreLike;
  private readonly counters = new Map<number, number>();
  readonly outstanding = new Map<number, Outstanding>();
  readonly results = new Map<number, string>();

  constructor(store: KeyStoreLike) {
    this.store = store;
  }

  issue(
    deviceId: number,
    action: ActionValue,
    now: number,
    approver: number = 1,
    confirm: boolean = false,
    ttl: number = DEFAULT_TTL_MIN
  ): Buffer | null {
    if (this.outstanding.has(deviceId)) return null;
    const key = this.store.commandKey(deviceId);
    if (!key) throw new Error(`meter ${deviceId} is not installed`);
    const counter = (this.counters.get(deviceId) ?? 0) + 1;
    this.counters.set(deviceId, counter);
    const packet = sealMessage(
      key,
      MsgClass.COMMAND,
      deviceId,
      counter,
      encodeCommand({ action, expiresAt: Math.trunc(now + ttl), approver, confirm })
    );
    this.outstanding.set(deviceId, { deviceId, counter, action, packet, sentAt: now, tries: 1 });
    this.results.set(deviceId, CmdStatus.WAITING);
    return packet;
  }

  issueRekey(
    deviceId: number,
    newKey: Buffer,
    startEpoch: number,
    now: number,
    ttl: number = DEFAULT_TTL_MIN
  ): Buffer | null {
    if (this.outstanding.has(deviceId)) return null;
    const key = this.store.commandKey(deviceId);
    if (!key) throw new Error(`meter ${deviceId} is not installed`);
    const counter = (this.counters.get(deviceId) ?? 0) + 1;
    this.counters.set(deviceId, counter);
    const packet = sealMessage(
      key,
      MsgClass.COMMAND,
      deviceId,
      counter,
      encodeCommand({
        action: Action.REKEY,
        expiresAt: Math.trunc(now + ttl),
        approver: 1,
        confirm: false,
        newKey,
        startEpoch,
      })
    );
    this.outstanding.set(deviceId, { deviceId, counter, action: Action.REKEY, packet, sentAt: now, tries: 1 });
    this.results.set(deviceId, CmdStatus.WAITING);
    return packet;
  }

  onAck(deviceId: number, ack: Ack): boolean {
    const out = this.outstanding.get(deviceId);
    if (!out || ack.commandCounter !== out.counter) return false;
    this.outstanding.delete(deviceId);
    if (out.action === Action.REKEY && ack.result !== CmdResult.DONE) {
      this.store.cancelRekey(deviceId);
    }
    this.results.set(deviceId, CMD_RESULT_NAMES[ack.result as CmdResultValue] ?? String(ack.result));
    return true;
  }

  resends(now: number): [number, Buffer][] {
    const out: [number, Buffer][] = [];
    for (const [dev, o] of [...this.outstanding.entries()]) {
      if (now - o.sentAt < ACK_TIMEOUT_MIN) continue;
      if (o.tries >= MAX_TRIES) {
        this.outstanding.delete(dev);
        this.results.set(dev, CmdStatus.GAVE_UP);
        continue;
      }
      o.tries += 1;
      o.sentAt = now;
      out.push([dev, o.packet]);
    }
    return out;
  }
}
