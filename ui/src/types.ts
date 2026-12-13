// Shapes of the JSON our FastAPI server sends (silentshield/api/live.py + app.py).

export type HouseStatus = "TRUSTED" | "SUSPECT" | "QUARANTINED";
export type TransformerStatus = "OK" | "UNMETERED_LOAD" | "QUARANTINED";

export interface Meter {
  id: number;
  role: "house" | "transformer";
  label: string;
  kind: string;
  name: string;
  ward: number;
  transformer_id: number;
  critical: boolean;
  trust: number | null;
  status: HouseStatus | TransformerStatus;
  quarantine_reason: string | null;
  relay_on: boolean;
  total_wh: number | null;
  truth: { relay_on?: boolean; hides?: number; cover_open: boolean; hook_kw?: number };
  key_changes?: number;                 // v5: how many times this meter's key was changed over the air
}

export interface HourReport {
  transformer_id: number;
  hour: number;
  status: string; // CLEAN / THEFT / UNMETERED / MIXED / UNCERTAIN / INCOMPLETE
  sent_kwh: number;
  houses_kwh: number;
  expected_loss_kwh: number;
  excess_kwh: number;
  unexplained_kwh: number;
  gap_fraction: number;
  blamed: { house: number; share: number }[];
}

export interface Transformer {
  id: number;
  label: string;
  ward: number;
  house_ids: number[];
  last_hour: HourReport | null;
}

export interface Ward { id: number; name: string; transformers: number[] }

export interface EventRow {
  id: number;
  t: number;
  device_id: number | null;
  counter: number | null;
  msg_class: string | null;
  accepted: boolean;
  reason: string;
  detail: string;
}

export interface AlertRow { id: number; t: number; device_id: number | null; kind: string; detail: string }

export interface LinkView {
  weather: string; outage: boolean; in_flight: number; sent: number; dropped: number;
  duplicated: number; corrupted: number; delayed: number; delivered: number;
}

export interface BreakerView { tripped: boolean; held: number; queued: number; off_limit: number; on_batch: number;
  tripped_wards?: number[] }

/** One ward gateway (3 in the city). */
export interface GatewayView { ward: number; name: string; up: boolean; devices: number; memory_bytes: number;
  quarantined: number; breaker_tripped: boolean }

export interface CommandsView {
  waiting: { device_id: number; action: string; tries: number }[];
  results: Record<string, string>;
}

export interface SecondKeyWait { device_id: number; label: string; name: string; first_approver: number; until_minute: number }

export interface Clock { slot: number; minute: number; day: number; clock: string; second_key_wait?: SecondKeyWait[] }

/** Phase 6b: one home inside a theft case. */
export interface CaseHouse {
  house: number; label: string; kind: string;
  deficit: number; z: number; hours: number; below_share: number;
  daily: { reported: number; usual: number }[];
  named_hour: number | null; quarantined_hour: number | null;
  state: "OBSERVING" | "INSPECTOR_NEEDED" | "QUARANTINED" | "CLEARED";
  truth_hides: number;              // simulation truth (God view only)
}

export interface TheftCase {
  transformer_id: number; label: string; ward: number; ward_name: string;
  opened_hour: number; opened_minute: number; observed_hours: number; observed_days: number;
  missing_kwh: number; open: boolean; closed_hour: number | null;
  houses: CaseHouse[]; named: number[];
}

export interface Scoreboard {
  suspects: number; quarantined: number; named: number; innocents_blamed: number;
  open_cases: number; hooks_flagged: number;
}

export interface Skipped { slots: number; before: Scoreboard; after: Scoreboard }

export interface CityState extends Clock {
  wards: Ward[];
  transformers: Transformer[];
  meters: Meter[];
  link: LinkView;
  breaker: BreakerView;
  commands: CommandsView;
  alerts: AlertRow[];
  reason_counts: Record<string, number>;
  gateway_memory_bytes: number;
  gateways: GatewayView[];
  speed: number;
  paused: boolean;
  cases?: TheftCase[];
  scoreboard?: Scoreboard;
  second_key_hold_s?: number;
}

export interface News {
  events: EventRow[];
  events_total: number;
  alerts: AlertRow[];
  changed: Meter[];
  link: LinkView;
  breaker: BreakerView;
  commands: CommandsView;
  gateways?: GatewayView[];
  cases?: TheftCase[];
  scoreboard?: Scoreboard;
}

export interface TickMsg extends Clock, News {
  type: "tick";
  verdicts: Record<string, number>;
  reports: HourReport[];
  slots?: number;
  skipped?: Skipped;
}

export interface Card {
  code: string;
  title: string;
  attacker: string;
  defence: string;
  reasons: Record<string, number>;
  alerts: string[];
  stopped: boolean;
  time_to_stop: string;
  stopped_by: string;
  notes: string[];
  visual: CardVisual;
}

export interface PacketView {
  hex: string[]; size: number; highlight: number[];
  parts: { name: string; start: number; end: number; readable: boolean }[];
}

export interface Gate { n: number; name: string; state: "pass" | "stop" | "skip"; stopped?: number }

export interface CardVisual {
  scene: "lock" | "packet" | "breaker" | "theft" | "flood" | "blackout" | "cover" | "quiet";
  try: string; stop_label: string; stop_reason: string; result: string;
  packet?: PacketView | null; original?: PacketView;
  gates?: Gate[] | null;
  wanted?: string; seen?: string;
  flip?: { byte: number; before: string; after: string };
  token?: { replayed: number; latest: number | null };
  steps?: { label: string; state: string; why?: string }[];
  counts?: { label: string; value: number; tone: string }[];
  total?: number; hospital_on?: boolean;
  series?: { hour: number; sent_kwh: number; reported_kwh: number; expected_loss_kwh: number; blamed: boolean; trust?: number }[];
  thief?: number; transformer?: string; suspect_below?: number; quarantine_below?: number;
  timeline?: { hour: number; statuses: Record<string, number> }[];
  late_command?: string; bill_matches?: boolean;
  keys?: { before: string; after: string };
  rules?: { rule: string; hit: boolean; note: string }[];
}

export type LiveMsg =
  | { type: "hello"; state: CityState }
  | TickMsg
  | { type: "attack"; card: Card }
  | ({ type: "control"; what: string; result: Record<string, unknown> } & Clock & News);
