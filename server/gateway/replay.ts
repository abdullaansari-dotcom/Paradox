// Phase 4: anti-replay window (64-bit sliding bitmap + 4-byte fingerprints per meter).

export const WINDOW = 64;
export const FINGERPRINT_BYTES = 4;

export const Seen = {
  NEW: "NEW",
  SAME: "SAME",
  DIFFERENT: "DIFFERENT",
  TOO_OLD: "TOO_OLD",
} as const;
export type SeenValue = (typeof Seen)[keyof typeof Seen];

const MASK_64 = (1n << BigInt(WINDOW)) - 1n;

export function fingerprint(packet: Uint8Array): string {
  const buf = Buffer.isBuffer(packet) ? packet : Buffer.from(packet);
  return buf.subarray(Math.max(0, buf.length - FINGERPRINT_BYTES)).toString("hex");
}

export class ReplayWindow {
  highest = 0;
  bitmap = 0n;
  readonly prints = new Map<number, string>();

  check(counter: number, packet: Uint8Array): SeenValue {
    if (counter > this.highest) return Seen.NEW;
    const age = this.highest - counter;
    if (age >= WINDOW) return Seen.TOO_OLD;
    if (((this.bitmap >> BigInt(age)) & 1n) === 0n) return Seen.NEW;
    return this.prints.get(counter) === fingerprint(packet) ? Seen.SAME : Seen.DIFFERENT;
  }

  mark(counter: number, packet: Uint8Array): void {
    if (counter > this.highest) {
      const shift = counter - this.highest;
      if (shift >= WINDOW) {
        this.bitmap = 1n;
      } else {
        this.bitmap = ((this.bitmap << BigInt(shift)) | 1n) & MASK_64;
      }
      this.highest = counter;
      const oldest = this.highest - WINDOW + 1;
      for (const c of this.prints.keys()) {
        if (c < oldest) this.prints.delete(c);
      }
    } else {
      this.bitmap |= 1n << BigInt(this.highest - counter);
    }
    this.prints.set(counter, fingerprint(packet));
  }

  memoryBytes(): number {
    return 4 + Math.floor(WINDOW / 8) + FINGERPRINT_BYTES * this.prints.size;
  }
}
