// Deterministic seeded pseudo-random generator so every simulation city & demo is repeatable.

export class SeededRng {
  private state: number;
  private spareGauss: number | null = null;

  constructor(seed: number = 42) {
    this.state = (seed >>> 0) || 1;
  }

  /** Uniform float in [0, 1). Mulberry32. */
  random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  uniform(low: number, high: number): number {
    return low + (high - low) * this.random();
  }

  /** Integer in [min, max] inclusive. */
  randint(min: number, max: number): number {
    return min + Math.floor(this.random() * (max - min + 1));
  }

  /** Integer in [0, stop). */
  randrange(stop: number): number {
    return Math.floor(this.random() * stop);
  }

  gauss(mu: number = 0, sigma: number = 1): number {
    if (this.spareGauss !== null) {
      const z = this.spareGauss;
      this.spareGauss = null;
      return mu + sigma * z;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = this.random();
    while (v === 0) v = this.random();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    const z0 = mag * Math.cos(2.0 * Math.PI * v);
    const z1 = mag * Math.sin(2.0 * Math.PI * v);
    this.spareGauss = z1;
    return mu + sigma * z0;
  }

  weightedChoice<T>(items: readonly T[], weights: readonly number[]): T {
    let total = 0;
    for (const w of weights) total += w;
    let r = this.random() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  randBytes(length: number): Uint8Array {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      out[i] = this.randrange(256);
    }
    return out;
  }
}
