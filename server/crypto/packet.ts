// Phase 2: SilentShield binary wire format with AES-256-CCM authenticated encryption.
//
// | version (1B) | class (1B) | device ID (2B) | counter (4B) | locked payload (NB) | seal (4/8/16B) |

import { createCipheriv, createDecipheriv } from "node:crypto";

export const VERSION = 1;
export const HEADER_SIZE = 8;
export const NONCE_BYTES = 13;
export const MAX_COUNTER = 0xffffffff;

export const MsgClass = {
  READING: 0,
  ALARM: 1,
  COMMAND: 2,
  ACK: 3,
} as const;
export type MsgClassValue = (typeof MsgClass)[keyof typeof MsgClass];

export const MSG_CLASS_NAMES: Record<MsgClassValue, string> = {
  [MsgClass.READING]: "READING",
  [MsgClass.ALARM]: "ALARM",
  [MsgClass.COMMAND]: "COMMAND",
  [MsgClass.ACK]: "ACK",
};

export const TAG_BYTES: Record<MsgClassValue, number> = {
  [MsgClass.READING]: 4,
  [MsgClass.ALARM]: 8,
  [MsgClass.COMMAND]: 16,
  [MsgClass.ACK]: 8,
};

export const Reason = {
  OK: "OK",
  MALFORMED: "MALFORMED",
  BAD_VERSION: "BAD_VERSION",
  BAD_CLASS: "BAD_CLASS",
  UNKNOWN_DEVICE: "UNKNOWN_DEVICE",
  EPOCH_TOO_FAR: "EPOCH_TOO_FAR",
  TAG_FAIL: "TAG_FAIL",
  RETIRED_KEY: "RETIRED_KEY",
} as const;
export type ReasonValue = (typeof Reason)[keyof typeof Reason];

export const AlarmCode = {
  COVER_OPEN: 1,
} as const;
export type AlarmCodeValue = (typeof AlarmCode)[keyof typeof AlarmCode];

export const ALARM_CODE_NAMES: Record<AlarmCodeValue, string> = {
  [AlarmCode.COVER_OPEN]: "COVER_OPEN",
};

export interface Header {
  version: number;
  msgClass: MsgClassValue;
  deviceId: number;
  counter: number;
}

export interface Opened {
  reason: ReasonValue;
  header: Header | null;
  payload: Buffer | null;
  ok: boolean;
}

export function makeNonce(deviceId: number, counter: number, msgClass: MsgClassValue): Buffer {
  const nonce = Buffer.alloc(NONCE_BYTES);
  nonce.writeUInt16BE(deviceId, 0);
  nonce.writeUInt32BE(counter >>> 0, 2);
  nonce.writeUInt8(msgClass, 6);
  return nonce;
}

export function packetSize(msgClass: MsgClassValue, payloadBytes: number): number {
  return HEADER_SIZE + payloadBytes + TAG_BYTES[msgClass];
}

export function sealMessage(
  key: Uint8Array,
  msgClass: MsgClassValue,
  deviceId: number,
  counter: number,
  payload: Uint8Array
): Buffer {
  if (counter < 0 || counter > MAX_COUNTER) {
    throw new Error("counter out of range");
  }
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt8(VERSION, 0);
  header.writeUInt8(msgClass, 1);
  header.writeUInt16BE(deviceId, 2);
  header.writeUInt32BE(counter >>> 0, 4);

  const tagLength = TAG_BYTES[msgClass];
  const nonce = makeNonce(deviceId, counter, msgClass);
  const cipher = createCipheriv("aes-256-ccm", key, nonce, { authTagLength: tagLength });
  cipher.setAAD(header, { plaintextLength: payload.length });
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, encrypted, tag]);
}

export function peekHeader(packet: Uint8Array): Header | ReasonValue {
  if (packet.length < HEADER_SIZE) return Reason.MALFORMED;
  const buf = Buffer.isBuffer(packet) ? packet : Buffer.from(packet);
  const version = buf.readUInt8(0);
  if (version !== VERSION) return Reason.BAD_VERSION;
  const cls = buf.readUInt8(1);
  if (cls !== 0 && cls !== 1 && cls !== 2 && cls !== 3) return Reason.BAD_CLASS;
  const msgClass = cls as MsgClassValue;
  if (buf.length < HEADER_SIZE + TAG_BYTES[msgClass]) return Reason.MALFORMED;
  const deviceId = buf.readUInt16BE(2);
  const counter = buf.readUInt32BE(4);
  return { version, msgClass, deviceId, counter };
}

export function openMessage(
  packet: Uint8Array,
  keyFor: (header: Header) => Buffer | ReasonValue
): Opened {
  const header = peekHeader(packet);
  if (typeof header === "string") {
    return { reason: header, header: null, payload: null, ok: false };
  }
  const key = keyFor(header);
  if (typeof key === "string") {
    return { reason: key, header, payload: null, ok: false };
  }
  const buf = Buffer.isBuffer(packet) ? packet : Buffer.from(packet);
  const tagLength = TAG_BYTES[header.msgClass];
  const headerBuf = buf.subarray(0, HEADER_SIZE);
  const ciphertext = buf.subarray(HEADER_SIZE, buf.length - tagLength);
  const tag = buf.subarray(buf.length - tagLength);
  const nonce = makeNonce(header.deviceId, header.counter, header.msgClass);

  try {
    const decipher = createDecipheriv("aes-256-ccm", key, nonce, { authTagLength: tagLength });
    decipher.setAuthTag(tag);
    decipher.setAAD(headerBuf, { plaintextLength: ciphertext.length });
    const payload = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { reason: Reason.OK, header, payload, ok: true };
  } catch {
    return { reason: Reason.TAG_FAIL, header, payload: null, ok: false };
  }
}

// ---------------------------------------------------------------- payloads
export function encodeTotal(totalWh: number): Buffer {
  const n = Math.trunc(totalWh);
  if (n < 0 || n > 0xffffffff) throw new Error("total out of range");
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(n >>> 0, 0);
  return buf;
}

export function decodeTotal(payload: Uint8Array): number {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return buf.readUInt32BE(0);
}

export const Action = {
  OFF: 0,
  ON: 1,
  REKEY: 2,
} as const;
export type ActionValue = (typeof Action)[keyof typeof Action];

export const ACTION_NAMES: Record<ActionValue, "OFF" | "ON" | "REKEY"> = {
  [Action.OFF]: "OFF",
  [Action.ON]: "ON",
  [Action.REKEY]: "REKEY",
};

export const CONFIRM_FLAG = 0x01;

export interface Command {
  action: ActionValue;
  expiresAt: number;
  approver: number;
  confirm: boolean;
  newKey?: Buffer | null;
  startEpoch?: number;
}

export function encodeCommand(cmd: Command): Buffer {
  const base = Buffer.alloc(8);
  base.writeUInt8(cmd.action, 0);
  base.writeUInt8(cmd.confirm ? CONFIRM_FLAG : 0, 1);
  base.writeUInt16BE(cmd.approver, 2);
  base.writeUInt32BE(Math.max(0, Math.trunc(cmd.expiresAt)) >>> 0, 4);
  if (cmd.action === Action.REKEY) {
    if (!cmd.newKey || cmd.newKey.length !== 32) {
      throw new Error("a REKEY command needs a 32-byte new key");
    }
    const extra = Buffer.alloc(36);
    extra.writeUInt32BE((cmd.startEpoch ?? 0) >>> 0, 0);
    cmd.newKey.copy(extra, 4, 0, 32);
    return Buffer.concat([base, extra]);
  }
  return base;
}

export function decodeCommand(payload: Uint8Array): Command {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const action = buf.readUInt8(0) as ActionValue;
  const confirm = (buf.readUInt8(1) & CONFIRM_FLAG) !== 0;
  const approver = buf.readUInt16BE(2);
  const expiresAt = buf.readUInt32BE(4);
  if (action === Action.REKEY && buf.length >= 44) {
    const startEpoch = buf.readUInt32BE(8);
    const newKey = Buffer.from(buf.subarray(12, 44));
    return { action, expiresAt, approver, confirm: false, newKey, startEpoch };
  }
  return { action, expiresAt, approver, confirm };
}

export const CmdResult = {
  DONE: 0,
  EXPIRED: 1,
  REPLAY: 2,
  TOO_MANY_SWITCHES: 3,
  NEEDS_SECOND_KEY: 4,
  BAD_CONFIRM: 5,
  REKEY_TOO_LATE: 6,
} as const;
export type CmdResultValue = (typeof CmdResult)[keyof typeof CmdResult];

export const CMD_RESULT_NAMES: Record<CmdResultValue, string> = {
  [CmdResult.DONE]: "DONE",
  [CmdResult.EXPIRED]: "EXPIRED",
  [CmdResult.REPLAY]: "REPLAY",
  [CmdResult.TOO_MANY_SWITCHES]: "TOO_MANY_SWITCHES",
  [CmdResult.NEEDS_SECOND_KEY]: "NEEDS_SECOND_KEY",
  [CmdResult.BAD_CONFIRM]: "BAD_CONFIRM",
  [CmdResult.REKEY_TOO_LATE]: "REKEY_TOO_LATE",
};

export interface Ack {
  commandCounter: number;
  result: CmdResultValue;
  relayOn: boolean;
}

export function encodeAck(ack: Ack): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(ack.commandCounter >>> 0, 0);
  buf.writeUInt8(ack.result, 4);
  buf.writeUInt8(ack.relayOn ? 1 : 0, 5);
  return buf;
}

export function decodeAck(payload: Uint8Array): Ack {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return {
    commandCounter: buf.readUInt32BE(0),
    result: buf.readUInt8(4) as CmdResultValue,
    relayOn: buf.readUInt8(5) !== 0,
  };
}

export function encodeAlarm(code: AlarmCodeValue): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(code >>> 0, 0);
  return buf;
}

export function decodeAlarm(payload: Uint8Array): AlarmCodeValue {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return buf.readUInt32BE(0) as AlarmCodeValue;
}
