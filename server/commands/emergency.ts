// National emergency: 3-of-3 Ed25519 multi-party authorization verified independently by each ward gateway.

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

export const OFFICIALS = ["PRESIDENT", "PRIME_MINISTER", "HOME_MINISTER"] as const;
export type OfficialKey = (typeof OFFICIALS)[number];

export const OFFICIAL_NAMES: Record<OfficialKey, string> = {
  PRESIDENT: "President",
  PRIME_MINISTER: "Prime Minister",
  HOME_MINISTER: "Home Minister",
};

export const VALID_MIN = 5;
export const DOMAIN = Buffer.from("silentshield-v2/national-emergency", "utf8");

// DER prefixes for raw 32-byte Ed25519 keys
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export class Order {
  readonly number: number;
  readonly wards: readonly number[];
  readonly issuedAt: number;
  readonly expiresAt: number;

  constructor(number: number, wards: readonly number[], issuedAt: number, expiresAt: number) {
    this.number = number;
    this.wards = wards;
    this.issuedAt = issuedAt;
    this.expiresAt = expiresAt;
  }

  message(): Buffer {
    const body = Buffer.alloc(13 + this.wards.length);
    body.writeUInt32BE(this.number >>> 0, 0);
    body.writeDoubleBE(this.expiresAt, 4);
    body.writeUInt8(this.wards.length, 12);
    for (let i = 0; i < this.wards.length; i++) {
      body.writeUInt8(this.wards[i], 13 + i);
    }
    return Buffer.concat([DOMAIN, body]);
  }

  text(): string {
    const wards = this.wards.join(", ");
    return (
      `ORDER #${this.number}: switch off every non-critical home in wards ${wards}. ` +
      `Hospitals, water pumps and traffic signals stay ON (every gateway refuses to switch them off). ` +
      `Valid until minute ${Math.round(this.expiresAt)}.`
    );
  }
}

export class Officials {
  private readonly keys = new Map<string, { priv: KeyObject; pubRaw: Buffer }>();

  constructor() {
    for (const o of OFFICIALS) {
      const kp = generateKeyPairSync("ed25519");
      const spki = kp.publicKey.export({ type: "spki", format: "der" }) as Buffer;
      const pubRaw = spki.subarray(spki.length - 32);
      this.keys.set(o, { priv: kp.privateKey, pubRaw });
    }
  }

  sign(official: string, order: Order): Buffer {
    const pair = this.keys.get(official);
    if (!pair) throw new Error(`unknown official ${official}`);
    return cryptoSign(null, order.message(), pair.priv);
  }

  publicKeys(): Record<string, Buffer> {
    const out: Record<string, Buffer> = {};
    for (const [o, pair] of this.keys) {
      out[o] = Buffer.from(pair.pubRaw);
    }
    return out;
  }
}

export class EmergencyVerifier {
  readonly publicKeys: Record<string, Buffer>;
  readonly usedOrders = new Set<number>();

  constructor(publicKeys: Record<string, Buffer>) {
    this.publicKeys = { ...publicKeys };
  }

  check(
    order: Order,
    signatures: Record<string, Buffer>,
    ward: number,
    now: number
  ): [boolean, string] {
    if (!order.wards.includes(ward)) return [false, "NOT_THIS_WARD"];
    if (this.usedOrders.has(order.number)) return [false, "ORDER_REUSED"];
    if (now > order.expiresAt) return [false, "ORDER_EXPIRED"];
    const missing = OFFICIALS.filter((o) => !(o in signatures));
    if (missing.length > 0) {
      return [false, "MISSING_SIGNATURE:" + missing.join(",")];
    }
    const msg = order.message();
    for (const o of OFFICIALS) {
      const pubRaw = this.publicKeys[o];
      if (!pubRaw) return [false, `BAD_SIGNATURE:${o}`];
      const pubKey = createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]),
        format: "der",
        type: "spki",
      });
      const valid = cryptoVerify(null, msg, pubKey, signatures[o]);
      if (!valid) return [false, `BAD_SIGNATURE:${o}`];
    }
    this.usedOrders.add(order.number);
    return [true, "VERIFIED_3_OF_3"];
  }
}

export { createPrivateKey };
