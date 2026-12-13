// Phase 3: lossy radio network (drop, duplicate, corrupt, delay, outage).

import { SeededRng } from "../rng.ts";

export interface LinkConfig {
  drop: number;
  duplicate: number;
  corrupt: number;
  delay: number;
  maxDelayTicks: number;
  seed: number;
}

export function perfectLink(seed: number = 1): LinkConfig {
  return { drop: 0, duplicate: 0, corrupt: 0, delay: 0, maxDelayTicks: 3, seed };
}

export function bengaluruRainLink(seed: number = 1): LinkConfig {
  return { drop: 0.03, duplicate: 0.01, corrupt: 0.01, delay: 0.05, maxDelayTicks: 3, seed };
}

export interface LinkStats {
  sent: number;
  dropped: number;
  duplicated: number;
  corrupted: number;
  delayed: number;
  delivered: number;
}

interface QueuedPacket {
  arrive: number;
  order: number;
  packet: Buffer;
}

export class Link {
  config: LinkConfig;
  down = false;
  stats: LinkStats = { sent: 0, dropped: 0, duplicated: 0, corrupted: 0, delayed: 0, delivered: 0 };
  private readonly rng: SeededRng;
  private queue: QueuedPacket[] = [];
  private order = 0;

  constructor(config?: LinkConfig) {
    this.config = config ? { ...config } : perfectLink();
    this.rng = new SeededRng(this.config.seed);
  }

  send(packet: Buffer, now: number): void {
    const cfg = this.config;
    this.stats.sent += 1;
    if (this.down || this.rng.random() < cfg.drop) {
      this.stats.dropped += 1;
      return;
    }

    let copies = 1;
    if (this.rng.random() < cfg.duplicate) {
      copies = 2;
      this.stats.duplicated += 1;
    }

    for (let c = 0; c < copies; c++) {
      let data = packet;
      if (this.rng.random() < cfg.corrupt) {
        data = this.flipBits(packet);
        this.stats.corrupted += 1;
      }
      let arrive = now;
      if (this.rng.random() < cfg.delay) {
        arrive += this.rng.randint(1, cfg.maxDelayTicks);
        this.stats.delayed += 1;
      }
      this.queue.push({ arrive, order: this.order++, packet: data });
    }
  }

  deliver(now: number): Buffer[] {
    if (this.queue.length === 0) return [];
    const ready: QueuedPacket[] = [];
    const remaining: QueuedPacket[] = [];
    for (const item of this.queue) {
      if (item.arrive <= now) ready.push(item);
      else remaining.push(item);
    }
    this.queue = remaining;
    ready.sort((a, b) => a.arrive - b.arrive || a.order - b.order);
    const out = ready.map((r) => r.packet);
    this.stats.delivered += out.length;
    return out;
  }

  inFlight(): number {
    return this.queue.length;
  }

  private flipBits(packet: Buffer): Buffer {
    const data = Buffer.from(packet);
    const flips = this.rng.randint(1, 3);
    for (let k = 0; k < flips; k++) {
      const bit = this.rng.randrange(data.length * 8);
      data[bit >> 3] ^= 1 << (bit & 7);
    }
    return data;
  }
}
