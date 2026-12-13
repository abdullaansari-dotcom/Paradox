// Keys (v5): master -> ward key -> per-meter HKDF-SHA256 derivation,
// one-way epoch key ratchet, over-the-air key change (REKEY), and unblock epoch resync.

import { hkdfSync, randomBytes } from "node:crypto";
import type { Header, ReasonValue } from "./packet.ts";
import { MsgClass, Reason } from "./packet.ts";

export const KEY_BYTES = 32;
export const SALT = Buffer.from("silentshield-v2/keys", "utf8");
export const EPOCH_LEN = 96;
export const RESYNC_MAX_EPOCHS = 400;
export const MAX_EPOCH_AHEAD = 30;
export const REKEY_FALLBACK = true;

function hkdf(secret: Uint8Array, info: Uint8Array): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, SALT, info, KEY_BYTES));
}

function checkInputs(master: Uint8Array, deviceId: number): void {
  if (master.length !== KEY_BYTES) throw new Error("master key must be 32 bytes");
  if (!Number.isInteger(deviceId) || deviceId < 0 || deviceId > 0xffff) {
    throw new Error("device_id must fit in 2 bytes (0-65535)");
  }
}

export function generateMasterKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

export function demoMasterKey(seed: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(seed));
  return hkdf(buf, Buffer.from("demo-master-key", "utf8"));
}

export function deriveWardKey(master: Uint8Array, ward: number): Buffer {
  if (master.length !== KEY_BYTES) throw new Error("master key must be 32 bytes");
  const info = Buffer.concat([
    Buffer.from("ward-key|", "utf8"),
    Buffer.from([(ward >>> 8) & 0xff, ward & 0xff]),
  ]);
  return hkdf(master, info);
}

export function deriveDeviceKey(master: Uint8Array, deviceId: number): Buffer {
  checkInputs(master, deviceId);
  const info = Buffer.concat([
    Buffer.from("device-key|", "utf8"),
    Buffer.from([(deviceId >>> 8) & 0xff, deviceId & 0xff]),
  ]);
  return hkdf(master, info);
}

export function deriveCommandKey(master: Uint8Array, deviceId: number): Buffer {
  checkInputs(master, deviceId);
  const info = Buffer.concat([
    Buffer.from("command-key|", "utf8"),
    Buffer.from([(deviceId >>> 8) & 0xff, deviceId & 0xff]),
  ]);
  return hkdf(master, info);
}

export function ratchet(key: Uint8Array): Buffer {
  return hkdf(key, Buffer.from("ratchet", "utf8"));
}

export function epochOf(counter: number): number {
  return Math.floor(counter / EPOCH_LEN);
}

function walk(key: Buffer, steps: number): Buffer | null {
  if (steps < 0 || steps > MAX_EPOCH_AHEAD) return null;
  let cur = key;
  for (let i = 0; i < steps; i++) cur = ratchet(cur);
  return cur;
}

export interface RekeyState {
  changes: number;
  pending_from_epoch: number | null;
  current_line_from_epoch: number | null;
}

export interface KeyStoreLike {
  register(deviceId: number): Buffer;
  commandKey(deviceId: number): Buffer | null;
  has(deviceId: number): boolean;
  keyFor: (header: Header) => Buffer | ReasonValue;
  epochKey(deviceId: number, epoch: number): Buffer | null;
  oldLineKey(header: Header): Buffer | null;
  markVerified(header: Header): boolean;
  resync(deviceId: number, epoch: number, opens: (key: Buffer) => boolean): boolean;
  beginRekey(deviceId: number, startEpoch: number): Buffer;
  cancelRekey(deviceId: number): boolean;
  rekeyState(deviceId: number): RekeyState;
}

export class KeyStore implements KeyStoreLike {
  readonly secret: Buffer;
  private readonly known = new Set<number>();
  private readonly base = new Map<number, [number, Buffer]>();
  private readonly checkpoint = new Map<number, [number, Buffer]>();
  private readonly pending = new Map<number, [number, Buffer]>();
  private readonly generation = new Map<number, number>();

  constructor(secret: Uint8Array) {
    this.secret = Buffer.from(secret);
  }

  register(deviceId: number): Buffer {
    this.known.add(deviceId);
    const base = deriveDeviceKey(this.secret, deviceId);
    this.base.set(deviceId, [0, base]);
    this.checkpoint.set(deviceId, [0, base]);
    return base;
  }

  commandKey(deviceId: number): Buffer | null {
    if (!this.known.has(deviceId)) return null;
    return deriveCommandKey(this.secret, deviceId);
  }

  has(deviceId: number): boolean {
    return this.known.has(deviceId);
  }

  keyFor = (header: Header): Buffer | ReasonValue => {
    if (!this.known.has(header.deviceId)) return Reason.UNKNOWN_DEVICE;
    if (header.msgClass === MsgClass.COMMAND) {
      return deriveCommandKey(this.secret, header.deviceId);
    }
    const epoch = epochOf(header.counter);
    const baseEntry = this.base.get(header.deviceId);
    if (baseEntry && epoch < baseEntry[0]) {
      return Reason.RETIRED_KEY;
    }
    const key = this.epochKey(header.deviceId, epoch);
    return key ?? Reason.EPOCH_TOO_FAR;
  };

  epochKey(deviceId: number, epoch: number): Buffer | null {
    const pend = this.pending.get(deviceId);
    if (pend && epoch >= pend[0]) {
      return walk(pend[1], epoch - pend[0]);
    }
    const cp = this.checkpoint.get(deviceId);
    if (!cp) return null;
    const [cpEpoch, cpKey] = cp;
    let startEpoch: number;
    let key: Buffer;
    if (epoch >= cpEpoch) {
      startEpoch = cpEpoch;
      key = cpKey;
    } else {
      const baseEntry = this.base.get(deviceId);
      if (!baseEntry || epoch < baseEntry[0]) return null;
      startEpoch = baseEntry[0];
      key = baseEntry[1];
    }
    return walk(key, epoch - startEpoch);
  }

  oldLineKey(header: Header): Buffer | null {
    if (!REKEY_FALLBACK || !this.pending.has(header.deviceId)) return null;
    const cp = this.checkpoint.get(header.deviceId);
    if (!cp) return null;
    const epoch = epochOf(header.counter);
    return epoch >= cp[0] ? walk(cp[1], epoch - cp[0]) : null;
  }

  markVerified(header: Header): boolean {
    if (header.msgClass === MsgClass.COMMAND) return false;
    const dev = header.deviceId;
    const epoch = epochOf(header.counter);
    const pend = this.pending.get(dev);
    if (pend && epoch >= pend[0]) {
      const [start, newKey] = pend;
      this.pending.delete(dev);
      this.base.set(dev, [start, newKey]);
      this.checkpoint.set(dev, [start, newKey]);
      this.advance(dev, epoch);
      return true;
    }
    this.advance(dev, epoch);
    return false;
  }

  resync(deviceId: number, epoch: number, opens: (key: Buffer) => boolean): boolean {
    if (!this.known.has(deviceId) || this.pending.has(deviceId)) return false;
    const cp = this.checkpoint.get(deviceId);
    if (!cp) return false;
    const [cpEpoch, cpKey] = cp;
    const steps = epoch - cpEpoch;
    if (steps <= MAX_EPOCH_AHEAD || steps > RESYNC_MAX_EPOCHS) return false;
    let key = cpKey;
    for (let i = 0; i < steps; i++) key = ratchet(key);
    if (!opens(key)) return false;
    this.checkpoint.set(deviceId, [epoch, key]);
    return true;
  }

  private advance(dev: number, epoch: number): void {
    const cp = this.checkpoint.get(dev);
    if (cp && epoch > cp[0]) {
      const key = this.epochKey(dev, epoch);
      if (key) this.checkpoint.set(dev, [epoch, key]);
    }
  }

  beginRekey(deviceId: number, startEpoch: number): Buffer {
    if (!this.known.has(deviceId)) throw new Error(`device ${deviceId} is not installed`);
    const gen = (this.generation.get(deviceId) ?? 0) + 1;
    this.generation.set(deviceId, gen);
    const info = Buffer.alloc(6 + 6);
    Buffer.from("rekey|", "utf8").copy(info, 0);
    info.writeUInt16BE(deviceId, 6);
    info.writeUInt32BE(gen >>> 0, 8);
    const newKey = hkdf(this.secret, info);
    this.pending.set(deviceId, [startEpoch, newKey]);
    return newKey;
  }

  cancelRekey(deviceId: number): boolean {
    return this.pending.delete(deviceId);
  }

  rekeyState(deviceId: number): RekeyState {
    const pend = this.pending.get(deviceId);
    const baseEntry = this.base.get(deviceId);
    return {
      changes: this.generation.get(deviceId) ?? 0,
      pending_from_epoch: pend ? pend[0] : null,
      current_line_from_epoch: baseEntry ? baseEntry[0] : null,
    };
  }
}

export class CityKeys implements KeyStoreLike {
  readonly wardOf: Map<number, number>;
  private readonly stores = new Map<number, KeyStore>();

  constructor(master: Uint8Array, wardOf: Map<number, number>) {
    this.wardOf = new Map(wardOf);
    const wardSet = new Set<number>(wardOf.values());
    for (const w of [...wardSet].sort((a, b) => a - b)) {
      this.stores.set(w, new KeyStore(deriveWardKey(master, w)));
    }
    // Master key is NOT retained here.
  }

  wardStore(ward: number): KeyStore {
    const s = this.stores.get(ward);
    if (!s) throw new Error(`ward ${ward} has no key store`);
    return s;
  }

  get wards(): number[] {
    return [...this.stores.keys()];
  }

  private storeFor(deviceId: number): KeyStore | null {
    const w = this.wardOf.get(deviceId);
    return w !== undefined ? this.stores.get(w) ?? null : null;
  }

  register(deviceId: number): Buffer {
    const store = this.storeFor(deviceId);
    if (!store) throw new Error(`device ${deviceId} belongs to no ward`);
    return store.register(deviceId);
  }

  commandKey(deviceId: number): Buffer | null {
    return this.storeFor(deviceId)?.commandKey(deviceId) ?? null;
  }

  has(deviceId: number): boolean {
    return this.storeFor(deviceId)?.has(deviceId) ?? false;
  }

  keyFor = (header: Header): Buffer | ReasonValue => {
    const store = this.storeFor(header.deviceId);
    return store ? store.keyFor(header) : Reason.UNKNOWN_DEVICE;
  };

  epochKey(deviceId: number, epoch: number): Buffer | null {
    return this.storeFor(deviceId)?.epochKey(deviceId, epoch) ?? null;
  }

  oldLineKey(header: Header): Buffer | null {
    return this.storeFor(header.deviceId)?.oldLineKey(header) ?? null;
  }

  markVerified(header: Header): boolean {
    return this.storeFor(header.deviceId)?.markVerified(header) ?? false;
  }

  resync(deviceId: number, epoch: number, opens: (key: Buffer) => boolean): boolean {
    return this.storeFor(deviceId)?.resync(deviceId, epoch, opens) ?? false;
  }

  beginRekey(deviceId: number, startEpoch: number): Buffer {
    const store = this.storeFor(deviceId);
    if (!store) throw new Error(`device ${deviceId} belongs to no ward`);
    return store.beginRekey(deviceId, startEpoch);
  }

  cancelRekey(deviceId: number): boolean {
    return this.storeFor(deviceId)?.cancelRekey(deviceId) ?? false;
  }

  rekeyState(deviceId: number): RekeyState {
    return (
      this.storeFor(deviceId)?.rekeyState(deviceId) ?? {
        changes: 0,
        pending_from_epoch: null,
        current_line_from_epoch: null,
      }
    );
  }
}
