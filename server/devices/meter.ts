// Phase 3: SmartMeter with running total, monotonic flash counter, epoch ratchet, and tamper switch.

import { RelaySafety } from "../commands/safety.ts";
import { EPOCH_LEN, epochOf, ratchet } from "../crypto/keys.ts";
import type { CmdResultValue, Command, Header, MsgClassValue, ReasonValue } from "../crypto/packet.ts";
import {
  Action,
  AlarmCode,
  CmdResult,
  MsgClass,
  Reason,
  decodeCommand,
  encodeAck,
  encodeAlarm,
  encodeTotal,
  openMessage,
  sealMessage,
} from "../crypto/packet.ts";

export const SAVE_EVERY = 50;

export interface Flash {
  savedCounter: number;
  key: Buffer | null;
  keyEpoch: number;
  commandKey: Buffer | null;
}

export class SmartMeter {
  readonly deviceId: number;
  readonly role: "house" | "transformer";
  readonly flash: Flash;
  counter = 0;
  totalWh = 0.0;
  tampered = false;
  relayOn = true;
  readonly safety: RelaySafety;
  underReport = 0.0;

  constructor(
    deviceId: number,
    role: "house" | "transformer",
    flash: Flash,
    safety: RelaySafety
  ) {
    this.deviceId = deviceId;
    this.role = role;
    this.flash = flash;
    this.safety = safety;
  }

  static install(
    deviceId: number,
    key: Buffer,
    role: "house" | "transformer" = "house",
    commandKey: Buffer | null = null,
    critical: boolean = false
  ): SmartMeter {
    return new SmartMeter(
      deviceId,
      role,
      { savedCounter: 0, key: Buffer.from(key), keyEpoch: 0, commandKey: commandKey ? Buffer.from(commandKey) : null },
      new RelaySafety(critical)
    );
  }

  addUsage(kwh: number): void {
    if (kwh < 0) throw new Error("energy can't be negative");
    if (this.relayOn) {
      this.totalWh += kwh * 1000 * (1 - this.underReport);
    }
  }

  handleCommand(packet: Uint8Array, now: number): Buffer | null {
    if (this.tampered || !this.flash.commandKey) return null;
    const cmdKey = this.flash.commandKey;
    const keyFor = (header: Header): Buffer | ReasonValue => {
      if (header.deviceId !== this.deviceId || header.msgClass !== MsgClass.COMMAND) {
        return Reason.UNKNOWN_DEVICE;
      }
      return cmdKey;
    };
    const opened = openMessage(packet, keyFor);
    if (!opened.ok || !opened.header || !opened.payload) return null;

    const cmd = decodeCommand(opened.payload);
    if (cmd.action === Action.REKEY) {
      const result = this.applyRekey(opened.header.counter, cmd, now);
      return this.seal(MsgClass.ACK, encodeAck({ commandCounter: opened.header.counter, result, relayOn: this.relayOn }));
    }
    const [result, newState] = this.safety.decide(opened.header.counter, cmd, this.relayOn, now);
    if (newState !== null) this.relayOn = newState;
    return this.seal(MsgClass.ACK, encodeAck({ commandCounter: opened.header.counter, result, relayOn: this.relayOn }));
  }

  private applyRekey(cmdCounter: number, cmd: Command, now: number): CmdResultValue {
    const s = this.safety;
    if (cmdCounter === s.lastCounter && s.lastResult !== null) {
      return s.lastResult;
    }
    if (cmdCounter < s.lastCounter) {
      return CmdResult.REPLAY;
    }
    const startEpoch = cmd.startEpoch ?? 0;
    const first = startEpoch * EPOCH_LEN;
    let result: CmdResultValue;
    if (now > cmd.expiresAt) {
      result = CmdResult.EXPIRED;
    } else if (this.counter >= first || !cmd.newKey) {
      result = CmdResult.REKEY_TOO_LATE;
    } else {
      this.flash.key = Buffer.from(cmd.newKey);
      this.flash.keyEpoch = startEpoch;
      this.counter = first - 1;
      this.flash.savedCounter = this.counter;
      result = CmdResult.DONE;
    }
    s.lastCounter = cmdCounter;
    s.lastResult = result;
    return result;
  }

  report(): Buffer | null {
    if (this.tampered) return null;
    return this.seal(MsgClass.READING, encodeTotal(Math.trunc(this.totalWh)));
  }

  openCover(): Buffer | null {
    if (this.tampered) return null;
    const alarm = this.seal(MsgClass.ALARM, encodeAlarm(AlarmCode.COVER_OPEN));
    this.tampered = true;
    this.flash.key = null;
    this.flash.commandKey = null;
    return alarm;
  }

  private seal(msgClass: MsgClassValue, payload: Uint8Array): Buffer {
    const counter = this.nextCounter();
    const key = this.keyForCounter(counter);
    return sealMessage(key, msgClass, this.deviceId, counter, payload);
  }

  private nextCounter(): number {
    this.counter += 1;
    if (this.counter % SAVE_EVERY === 0) {
      this.flash.savedCounter = this.counter;
    }
    return this.counter;
  }

  keyForCounter(counter: number): Buffer {
    const target = epochOf(counter);
    if (!this.flash.key) throw new Error("meter has no key");
    if (target < this.flash.keyEpoch) throw new Error("counter went backwards: refusing to seal");
    while (this.flash.keyEpoch < target) {
      this.flash.key = ratchet(this.flash.key);
      this.flash.keyEpoch += 1;
    }
    return this.flash.key;
  }

  reboot(): void {
    this.counter = this.flash.savedCounter + SAVE_EVERY;
    this.flash.savedCounter = this.counter;
  }

  get currentEpoch(): number {
    return this.flash.keyEpoch;
  }
}
