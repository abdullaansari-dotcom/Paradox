// Phase 1: the simulated Bengaluru electricity network (3 wards, 12 transformers, 180 buildings).

import { SeededRng } from "../rng.ts";

export const PROFILES: Record<string, readonly number[]> = {
  home: [
    0.2, 0.18, 0.17, 0.17, 0.18, 0.3, 0.6, 0.7, 0.55, 0.35, 0.3, 0.3,
    0.32, 0.3, 0.28, 0.3, 0.4, 0.6, 0.85, 1.0, 1.0, 0.9, 0.6, 0.35,
  ],
  shop: [
    0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.2, 0.6, 1.0, 1.0, 1.0,
    1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.1, 1.1, 1.0, 0.6, 0.1, 0.05,
  ],
  hospital: [
    0.8, 0.8, 0.8, 0.8, 0.8, 0.85, 0.9, 1.0, 1.0, 1.0, 1.0, 1.0,
    1.0, 1.0, 1.0, 1.0, 1.0, 0.95, 0.95, 0.95, 0.9, 0.9, 0.85, 0.8,
  ],
  signal: Array(24).fill(1.0),
  pump: [
    0.1, 0.1, 0.1, 0.1, 0.1, 1.0, 1.0, 1.0, 0.1, 0.1, 0.1, 0.1,
    0.1, 0.1, 0.1, 0.1, 0.1, 1.0, 1.0, 0.1, 0.1, 0.1, 0.1, 0.1,
  ],
};

export const KINDS: Record<string, readonly [string, number, number]> = {
  flat: ["home", 0.45, 0.75],
  house: ["home", 0.8, 1.3],
  large_house: ["home", 1.6, 2.6],
  shop: ["shop", 0.8, 1.6],
  hospital: ["hospital", 9.0, 11.0],
  signal: ["signal", 1.0, 1.4],
  pump: ["pump", 6.0, 8.0],
};

export const CRITICAL_KINDS = new Set(["hospital", "signal", "pump"]);

export const CRITICAL_SITES: readonly [number, number, string, string][] = [
  [1, 1, "hospital", "Jayanagar General Hospital"],
  [2, 1, "signal", "Silk Board Junction Signals"],
  [3, 1, "pump", "Ward 3 Water Pumping Station"],
];

export const WARD_NAMES: Record<number, string> = {
  1: "Jayanagar",
  2: "Koramangala",
  3: "Indiranagar",
};

export const TRANSFORMER_ID_BASE = 9000;

export interface House {
  deviceId: number;
  label: string;
  ward: number;
  transformerId: number;
  kind: string;
  scale: number;
  name: string;
  critical: boolean;
}

export interface Transformer {
  deviceId: number;
  label: string;
  ward: number;
  houseIds: number[];
}

export interface Snapshot {
  minute: number;
  houseKwh: Map<number, number>;
  transformerKwh: Map<number, number>;
  lossFraction: Map<number, number>;
}

export interface CityConfig {
  seed: number;
  wards: number;
  transformersPerWard: number;
  housesPerTransformer: number;
  intervalMinutes: number;
  noise: number;
  spikeChance: number;
  baseLoss: number;
  extraLossAtFullLoad: number;
}

export function defaultCityConfig(overrides?: Partial<CityConfig>): CityConfig {
  return {
    seed: 42,
    wards: 3,
    transformersPerWard: 4,
    housesPerTransformer: 15,
    intervalMinutes: 15,
    noise: 0.12,
    spikeChance: 0.03,
    baseLoss: 0.025,
    extraLossAtFullLoad: 0.025,
    ...overrides,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export class City {
  readonly config: CityConfig;
  readonly rng: SeededRng;
  readonly houses = new Map<number, House>();
  readonly transformers = new Map<number, Transformer>();
  minute = 0;

  constructor(config?: Partial<CityConfig>) {
    this.config = defaultCityConfig(config);
    this.rng = new SeededRng(this.config.seed);
    this.build();
  }

  private build(): void {
    const cfg = this.config;
    const critical = new Map<string, [string, string]>();
    for (const [w, t, kind, name] of CRITICAL_SITES) {
      critical.set(`${w}:${t}`, [kind, name]);
    }
    let nextHouseId = 1;

    for (let w = 1; w <= cfg.wards; w++) {
      for (let t = 1; t <= cfg.transformersPerWard; t++) {
        const tid = TRANSFORMER_ID_BASE + (w - 1) * cfg.transformersPerWard + t;
        const tr: Transformer = { deviceId: tid, label: `W${w}-T${t}`, ward: w, houseIds: [] };
        this.transformers.set(tid, tr);

        for (let h = 1; h <= cfg.housesPerTransformer; h++) {
          const crit = h === 1 ? critical.get(`${w}:${t}`) : undefined;
          const kind = crit ? crit[0] : this.randomKind();
          const name = crit ? crit[1] : "";
          const [, low, high] = KINDS[kind];
          const house: House = {
            deviceId: nextHouseId,
            label: `W${w}-T${t}-H${String(h).padStart(2, "0")}`,
            ward: w,
            transformerId: tid,
            kind,
            scale: Math.round(this.rng.uniform(low, high) * 1000) / 1000,
            name,
            critical: CRITICAL_KINDS.has(kind),
          };
          this.houses.set(house.deviceId, house);
          tr.houseIds.push(house.deviceId);
          nextHouseId++;
        }
      }
    }
  }

  private randomKind(): string {
    return this.rng.weightedChoice(["flat", "house", "large_house", "shop"], [45, 35, 10, 10]);
  }

  private static shapeAt(profile: readonly number[], hour: number): number {
    const i = Math.floor(hour) % 24;
    const j = (i + 1) % 24;
    const frac = hour - Math.floor(hour);
    return profile[i] * (1 - frac) + profile[j] * frac;
  }

  private houseKw(house: House, hour: number): number {
    const profileName = KINDS[house.kind][0];
    let kw = City.shapeAt(PROFILES[profileName], hour) * house.scale;
    kw *= this.rng.gauss(1.0, this.config.noise);
    if (!house.critical && this.rng.random() < this.config.spikeChance) {
      kw += this.rng.uniform(0.3, 1.5);
    }
    return Math.max(kw, 0.0);
  }

  step(): Snapshot {
    const cfg = this.config;
    const hours = cfg.intervalMinutes / 60;
    const hourOfDay = ((this.minute + cfg.intervalMinutes / 2) / 60) % 24;

    const houseKwh = new Map<number, number>();
    const transformerKwh = new Map<number, number>();
    const lossFraction = new Map<number, number>();

    for (const [tid, tr] of this.transformers) {
      let delivered = 0;
      let capacityKw = 0;
      for (const hid of tr.houseIds) {
        const house = this.houses.get(hid)!;
        const kwh = this.houseKw(house, hourOfDay) * hours;
        houseKwh.set(hid, round4(kwh));
        delivered += kwh;
        const profile = PROFILES[KINDS[house.kind][0]];
        let peak = 0;
        for (const p of profile) if (p > peak) peak = p;
        capacityKw += peak * house.scale;
      }

      const load = capacityKw > 0 ? Math.min(1.0, delivered / hours / capacityKw) : 0.0;
      const loss = cfg.baseLoss + cfg.extraLossAtFullLoad * load;
      let sent = delivered / (1 - loss);
      sent *= this.rng.gauss(1.0, 0.003);
      transformerKwh.set(tid, round4(sent));
      lossFraction.set(tid, round4(loss));
    }

    const snap: Snapshot = { minute: this.minute, houseKwh, transformerKwh, lossFraction };
    this.minute += cfg.intervalMinutes;
    return snap;
  }

  slotsPerDay(): number {
    return Math.floor((24 * 60) / this.config.intervalMinutes);
  }

  criticalHouses(): House[] {
    return [...this.houses.values()].filter((h) => h.critical);
  }
}
