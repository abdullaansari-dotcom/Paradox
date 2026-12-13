// Real NIST SP 800-232 Ascon-AEAD128 implementation in pure TypeScript (BigInt 64-bit lanes).
// Single-pass 320-bit duplex sponge (5 x 64-bit lanes), constant-time bitsliced S-box,
// implicit 128-bit nonce construction per V3 Build Plan Section 5.2, and optional round tracing
// for 3D sponge visualization. Also includes an independent reference implementation for Section 16.6 interop.

import crypto from "node:crypto";

const MASK64 = 0xffffffffffffffffn;

// NIST SP 800-232 Ascon-AEAD128 IV (version=1, a=12, b=8, tag=128b, rate=16B, LE packing)
const ASCON_AEAD128_IV = 0x00001000808c0001n;

// Round constants for 12 rounds (p^12 uses indices 0..11, p^8 uses indices 4..11)
const ROUND_CONSTANTS: readonly bigint[] = [
  0xf0n, 0xe1n, 0xd2n, 0xc3n, 0xb4n, 0xa5n,
  0x96n, 0x87n, 0x78n, 0x69n, 0x5an, 0x4bn,
];

export interface SpongeRoundTrace {
  step: number;
  phase: "init" | "ad" | "duplex" | "final";
  round: number;
  lanes: [string, string, string, string, string];
  weights: [number, number, number, number, number]; // popcount per 64-bit lane (0..64)
  diffBits: number; // hamming distance from previous step
}

export interface AsconEncryptResult {
  ciphertext: Buffer;
  tag: Buffer;
  fullTag: Buffer;
  nonce: Buffer;
  trace: SpongeRoundTrace[];
  durationUs: number;
}

export interface AsconDecryptResult {
  ok: boolean;
  plaintext: Buffer | null;
  computedTag: Buffer;
  durationUs: number;
}

function rotr64(x: bigint, n: number): bigint {
  const nb = BigInt(n);
  return ((x >> nb) | ((x << (64n - nb)) & MASK64)) & MASK64;
}

function loadLe64(buf: Buffer, offset: number): bigint {
  let v = 0n;
  for (let i = 0; i < 8; i++) {
    const b = offset + i < buf.length ? buf[offset + i] : 0;
    v |= BigInt(b) << BigInt(i * 8);
  }
  return v;
}

function storeLe64(v: bigint, out: Buffer, offset: number, len: number = 8): void {
  for (let i = 0; i < len; i++) {
    out[offset + i] = Number((v >> BigInt(i * 8)) & 0xffn);
  }
}

function popcount64(x: bigint): number {
  let c = 0;
  let v = x & MASK64;
  while (v !== 0n) {
    v &= v - 1n;
    c += 1;
  }
  return c;
}

function hex64(x: bigint): string {
  return (x & MASK64).toString(16).padStart(16, "0");
}

function stateWeights(s: [bigint, bigint, bigint, bigint, bigint]): [number, number, number, number, number] {
  return [popcount64(s[0]), popcount64(s[1]), popcount64(s[2]), popcount64(s[3]), popcount64(s[4])];
}

function stateHex(s: [bigint, bigint, bigint, bigint, bigint]): [string, string, string, string, string] {
  return [hex64(s[0]), hex64(s[1]), hex64(s[2]), hex64(s[3]), hex64(s[4])];
}

function stateDiff(
  a: [bigint, bigint, bigint, bigint, bigint],
  b: [bigint, bigint, bigint, bigint, bigint]
): number {
  let d = 0;
  for (let i = 0; i < 5; i++) d += popcount64(a[i] ^ b[i]);
  return d;
}

/** Constant-time bitsliced Ascon permutation (no secret-indexed lookup tables, Section 5.4). */
function permute(
  s: [bigint, bigint, bigint, bigint, bigint],
  rounds: number,
  phase?: SpongeRoundTrace["phase"],
  trace?: SpongeRoundTrace[]
): void {
  const start = 12 - rounds;
  for (let r = start; r < 12; r++) {
    const prev: [bigint, bigint, bigint, bigint, bigint] = [s[0], s[1], s[2], s[3], s[4]];

    // 1. Add round constant to x2
    s[2] ^= ROUND_CONSTANTS[r];

    // 2. Bitsliced 5-bit S-box (algebraic normal form, zero tables)
    s[0] ^= s[4];
    s[4] ^= s[3];
    s[2] ^= s[1];

    const t0 = (~s[0] & MASK64) & s[1];
    const t1 = (~s[1] & MASK64) & s[2];
    const t2 = (~s[2] & MASK64) & s[3];
    const t3 = (~s[3] & MASK64) & s[4];
    const t4 = (~s[4] & MASK64) & s[0];

    s[0] ^= t1;
    s[1] ^= t2;
    s[2] ^= t3;
    s[3] ^= t4;
    s[4] ^= t0;

    s[1] ^= s[0];
    s[0] ^= s[4];
    s[3] ^= s[2];
    s[2] = ~s[2] & MASK64;

    // 3. Linear diffusion layer
    s[0] = (s[0] ^ rotr64(s[0], 19) ^ rotr64(s[0], 28)) & MASK64;
    s[1] = (s[1] ^ rotr64(s[1], 61) ^ rotr64(s[1], 39)) & MASK64;
    s[2] = (s[2] ^ rotr64(s[2], 1) ^ rotr64(s[2], 6)) & MASK64;
    s[3] = (s[3] ^ rotr64(s[3], 10) ^ rotr64(s[3], 17)) & MASK64;
    s[4] = (s[4] ^ rotr64(s[4], 7) ^ rotr64(s[4], 41)) & MASK64;

    if (trace && phase) {
      trace.push({
        step: trace.length,
        phase,
        round: r - start + 1,
        lanes: stateHex(s),
        weights: stateWeights(s),
        diffBits: stateDiff(prev, s),
      });
    }
  }
}

function padBlock16(data: Buffer, offset: number): [bigint, bigint] {
  const block = Buffer.alloc(16, 0);
  const rem = Math.min(16, data.length - offset);
  if (rem > 0) data.copy(block, 0, offset, offset + rem);
  block[rem] = 0x01; // SP 800-232 10* padding in little-endian
  return [loadLe64(block, 0), loadLe64(block, 8)];
}

/**
 * V3 Build Plan Section 5.2 Nonce Construction (128 bits, built implicitly, never transmitted):
 * nonce = [ 1 bit direction | 31 bits zero | 32-bit counter | 64-bit device_id ]
 */
export function buildV3Nonce(
  direction: 0 | 1,
  counter: number,
  deviceId: bigint | number
): Buffer {
  const buf = Buffer.alloc(16, 0);
  const dirWord = ((direction & 1) << 31) >>> 0;
  buf.writeUInt32BE(dirWord, 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const devBig = typeof deviceId === "bigint" ? deviceId : BigInt(deviceId >>> 0);
  buf.writeBigUInt64BE(devBig & MASK64, 8);
  return buf;
}

export function asconAead128Encrypt(
  key: Buffer,
  nonce: Buffer,
  associatedData: Buffer,
  plaintext: Buffer,
  tagBytes: 4 | 8 | 16 = 16,
  recordTrace: boolean = false
): AsconEncryptResult {
  if (key.length !== 16) throw new Error("Ascon-AEAD128 requires a 16-byte (128-bit) key");
  if (nonce.length !== 16) throw new Error("Ascon-AEAD128 requires a 16-byte (128-bit) nonce");

  const t0 = performance.now();
  const trace: SpongeRoundTrace[] = [];

  const k0 = loadLe64(key, 0);
  const k1 = loadLe64(key, 8);
  const n0 = loadLe64(nonce, 0);
  const n1 = loadLe64(nonce, 8);

  const s: [bigint, bigint, bigint, bigint, bigint] = [ASCON_AEAD128_IV, k0, k1, n0, n1];
  permute(s, 12, "init", recordTrace ? trace : undefined);
  s[3] ^= k0;
  s[4] ^= k1;

  // Absorb Associated Data (16-byte blocks)
  if (associatedData.length > 0) {
    let off = 0;
    while (off + 16 <= associatedData.length) {
      s[0] ^= loadLe64(associatedData, off);
      s[1] ^= loadLe64(associatedData, off + 8);
      permute(s, 8, "ad", recordTrace ? trace : undefined);
      off += 16;
    }
    const [p0, p1] = padBlock16(associatedData, off);
    s[0] ^= p0;
    s[1] ^= p1;
    permute(s, 8, "ad", recordTrace ? trace : undefined);
  }
  // Domain separation
  s[4] ^= 0x8000000000000000n;

  // Duplex plaintext -> ciphertext
  const ciphertext = Buffer.alloc(plaintext.length);
  let off = 0;
  while (off + 16 <= plaintext.length) {
    s[0] ^= loadLe64(plaintext, off);
    s[1] ^= loadLe64(plaintext, off + 8);
    storeLe64(s[0], ciphertext, off, 8);
    storeLe64(s[1], ciphertext, off + 8, 8);
    permute(s, 8, "duplex", recordTrace ? trace : undefined);
    off += 16;
  }
  const rem = plaintext.length - off;
  const [p0, p1] = padBlock16(plaintext, off);
  s[0] ^= p0;
  s[1] ^= p1;
  if (rem > 0) {
    const out0 = Math.min(8, rem);
    storeLe64(s[0], ciphertext, off, out0);
    if (rem > 8) {
      storeLe64(s[1], ciphertext, off + 8, rem - 8);
    }
  }

  // Finalization
  s[2] ^= k0;
  s[3] ^= k1;
  permute(s, 12, "final", recordTrace ? trace : undefined);
  const fullTag = Buffer.alloc(16);
  storeLe64(s[3] ^ k0, fullTag, 0, 8);
  storeLe64(s[4] ^ k1, fullTag, 8, 8);

  const tag = fullTag.subarray(0, tagBytes);
  const durationUs = Math.round((performance.now() - t0) * 1000 * 10) / 10;

  return { ciphertext, tag: Buffer.from(tag), fullTag, nonce: Buffer.from(nonce), trace, durationUs };
}

export function asconAead128Decrypt(
  key: Buffer,
  nonce: Buffer,
  associatedData: Buffer,
  ciphertext: Buffer,
  tag: Buffer
): AsconDecryptResult {
  if (key.length !== 16) throw new Error("Ascon-AEAD128 requires a 16-byte key");
  if (nonce.length !== 16) throw new Error("Ascon-AEAD128 requires a 16-byte nonce");
  if (tag.length !== 4 && tag.length !== 8 && tag.length !== 16) {
    return { ok: false, plaintext: null, computedTag: Buffer.alloc(0), durationUs: 0 };
  }

  const t0 = performance.now();
  const k0 = loadLe64(key, 0);
  const k1 = loadLe64(key, 8);
  const n0 = loadLe64(nonce, 0);
  const n1 = loadLe64(nonce, 8);

  const s: [bigint, bigint, bigint, bigint, bigint] = [ASCON_AEAD128_IV, k0, k1, n0, n1];
  permute(s, 12);
  s[3] ^= k0;
  s[4] ^= k1;

  if (associatedData.length > 0) {
    let off = 0;
    while (off + 16 <= associatedData.length) {
      s[0] ^= loadLe64(associatedData, off);
      s[1] ^= loadLe64(associatedData, off + 8);
      permute(s, 8);
      off += 16;
    }
    const [p0, p1] = padBlock16(associatedData, off);
    s[0] ^= p0;
    s[1] ^= p1;
    permute(s, 8);
  }
  s[4] ^= 0x8000000000000000n;

  const plaintext = Buffer.alloc(ciphertext.length);
  let off = 0;
  while (off + 16 <= ciphertext.length) {
    const c0 = loadLe64(ciphertext, off);
    const c1 = loadLe64(ciphertext, off + 8);
    storeLe64(s[0] ^ c0, plaintext, off, 8);
    storeLe64(s[1] ^ c1, plaintext, off + 8, 8);
    s[0] = c0;
    s[1] = c1;
    permute(s, 8);
    off += 16;
  }
  const rem = ciphertext.length - off;
  const cBlock = Buffer.alloc(16, 0);
  if (rem > 0) ciphertext.copy(cBlock, 0, off, off + rem);
  const sBlock = Buffer.alloc(16);
  storeLe64(s[0], sBlock, 0, 8);
  storeLe64(s[1], sBlock, 8, 8);
  for (let i = 0; i < rem; i++) {
    const pByte = sBlock[i] ^ cBlock[i];
    plaintext[off + i] = pByte;
    sBlock[i] = cBlock[i];
  }
  sBlock[rem] ^= 0x01;
  s[0] = loadLe64(sBlock, 0);
  s[1] = loadLe64(sBlock, 8);

  s[2] ^= k0;
  s[3] ^= k1;
  permute(s, 12);
  const fullTag = Buffer.alloc(16);
  storeLe64(s[3] ^ k0, fullTag, 0, 8);
  storeLe64(s[4] ^ k1, fullTag, 8, 8);
  const expectedTag = Buffer.from(fullTag.subarray(0, tag.length));
  const ok = crypto.timingSafeEqual(expectedTag, tag);
  const durationUs = Math.round((performance.now() - t0) * 1000 * 10) / 10;

  return {
    ok,
    plaintext: ok ? plaintext : null,
    computedTag: expectedTag,
    durationUs,
  };
}

/**
 * Independent Ascon-AEAD128 verifier using explicit 5-bit S-box lookup evaluation per bit-column
 * (ONLY for Section 16.6 interoperability cross-check against the production bitsliced implementation!).
 */
const SBOX_TABLE = [
  0x04, 0x0b, 0x1f, 0x14, 0x1a, 0x15, 0x09, 0x02,
  0x1b, 0x05, 0x08, 0x12, 0x1d, 0x03, 0x06, 0x1c,
  0x1e, 0x13, 0x07, 0x0e, 0x00, 0x0d, 0x11, 0x18,
  0x10, 0x0c, 0x01, 0x19, 0x16, 0x0a, 0x0f, 0x17,
];

function permuteIndependent(s: [bigint, bigint, bigint, bigint, bigint], rounds: number): void {
  const start = 12 - rounds;
  for (let r = start; r < 12; r++) {
    s[2] ^= ROUND_CONSTANTS[r];
    let n0 = 0n, n1 = 0n, n2 = 0n, n3 = 0n, n4 = 0n;
    for (let bit = 0; bit < 64; bit++) {
      const b = BigInt(bit);
      const col =
        (Number((s[0] >> b) & 1n) << 4) |
        (Number((s[1] >> b) & 1n) << 3) |
        (Number((s[2] >> b) & 1n) << 2) |
        (Number((s[3] >> b) & 1n) << 1) |
        Number((s[4] >> b) & 1n);
      const out = SBOX_TABLE[col];
      if (out & 16) n0 |= 1n << b;
      if (out & 8) n1 |= 1n << b;
      if (out & 4) n2 |= 1n << b;
      if (out & 2) n3 |= 1n << b;
      if (out & 1) n4 |= 1n << b;
    }
    s[0] = (n0 ^ rotr64(n0, 19) ^ rotr64(n0, 28)) & MASK64;
    s[1] = (n1 ^ rotr64(n1, 61) ^ rotr64(n1, 39)) & MASK64;
    s[2] = (n2 ^ rotr64(n2, 1) ^ rotr64(n2, 6)) & MASK64;
    s[3] = (n3 ^ rotr64(n3, 10) ^ rotr64(n3, 17)) & MASK64;
    s[4] = (n4 ^ rotr64(n4, 7) ^ rotr64(n4, 41)) & MASK64;
  }
}

export function asconAead128IndependentEncrypt(
  key: Buffer,
  nonce: Buffer,
  associatedData: Buffer,
  plaintext: Buffer,
  tagBytes: 4 | 8 | 16 = 16
): { ciphertext: Buffer; tag: Buffer } {
  const k0 = loadLe64(key, 0);
  const k1 = loadLe64(key, 8);
  const s: [bigint, bigint, bigint, bigint, bigint] = [
    ASCON_AEAD128_IV,
    k0,
    k1,
    loadLe64(nonce, 0),
    loadLe64(nonce, 8),
  ];
  permuteIndependent(s, 12);
  s[3] ^= k0;
  s[4] ^= k1;

  if (associatedData.length > 0) {
    let off = 0;
    while (off + 16 <= associatedData.length) {
      s[0] ^= loadLe64(associatedData, off);
      s[1] ^= loadLe64(associatedData, off + 8);
      permuteIndependent(s, 8);
      off += 16;
    }
    const [p0, p1] = padBlock16(associatedData, off);
    s[0] ^= p0;
    s[1] ^= p1;
    permuteIndependent(s, 8);
  }
  s[4] ^= 0x8000000000000000n;

  const ciphertext = Buffer.alloc(plaintext.length);
  let off = 0;
  while (off + 16 <= plaintext.length) {
    s[0] ^= loadLe64(plaintext, off);
    s[1] ^= loadLe64(plaintext, off + 8);
    storeLe64(s[0], ciphertext, off, 8);
    storeLe64(s[1], ciphertext, off + 8, 8);
    permuteIndependent(s, 8);
    off += 16;
  }
  const rem = plaintext.length - off;
  const [p0, p1] = padBlock16(plaintext, off);
  s[0] ^= p0;
  s[1] ^= p1;
  if (rem > 0) {
    storeLe64(s[0], ciphertext, off, Math.min(8, rem));
    if (rem > 8) storeLe64(s[1], ciphertext, off + 8, rem - 8);
  }

  s[2] ^= k0;
  s[3] ^= k1;
  permuteIndependent(s, 12);
  const fullTag = Buffer.alloc(16);
  storeLe64(s[3] ^ k0, fullTag, 0, 8);
  storeLe64(s[4] ^ k1, fullTag, 8, 8);
  return { ciphertext, tag: Buffer.from(fullTag.subarray(0, tagBytes)) };
}

/**
 * Derive per-device 128-bit key K_dev = HKDF-SHA256(K_master, device_id) (Section 6).
 */
export function deriveV3DeviceKey(masterKeyHex: string, deviceId: bigint | number): Buffer {
  const master = Buffer.from(masterKeyHex.replace(/^0x/, "").padEnd(64, "0").slice(0, 64), "hex");
  const info = Buffer.alloc(16);
  info.write("V3-KDEV-", 0, "ascii");
  const devBig = typeof deviceId === "bigint" ? deviceId : BigInt(deviceId >>> 0);
  info.writeBigUInt64BE(devBig & MASK64, 8);
  return Buffer.from(crypto.hkdfSync("sha256", master, Buffer.from("LowPowerIoT-V3"), info, 16));
}
