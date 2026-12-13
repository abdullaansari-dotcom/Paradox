// One store for the whole screen, fed by ONE WebSocket (/live).
// Producer: the server pushes hello / tick / attack / control messages.
// Consumers: the 3D city and every panel read from here, so they always show the same moment.

import { create } from "zustand";
import type {
  AlertRow, BreakerView, Card, CityState, CommandsView, EventRow, GatewayView, HourReport, LinkView, LiveMsg,
  Meter, News, Scoreboard, SecondKeyWait, Skipped, TheftCase, Transformer, Ward,
} from "./types";

export type Mode = "story" | "control";

export type Tone = "ok" | "warn" | "bad" | "info";

export interface Pulse { id: number; device: number; ok: boolean; reason: string; born: number }

interface Store {
  connected: boolean;
  ready: boolean;
  mode: Mode;
  // city
  slot: number; minute: number; day: number; clock: string;
  wards: Ward[];
  transformers: Record<number, Transformer>;
  meters: Record<number, Meter>;
  link: LinkView | null;
  breaker: BreakerView | null;
  gateways: GatewayView[];
  commands: CommandsView | null;
  alerts: AlertRow[];
  events: EventRow[];
  totals: Record<string, number>;
  lastVerdicts: Record<string, number>;     // the latest 15-minute slot's verdicts (how fast rejects grow now)
  speed: number;
  paused: boolean;
  cases: TheftCase[];
  scoreboard: Scoreboard | null;
  secondKeyWait: SecondKeyWait[];
  holdSeconds: number;
  // animation + UI
  pulses: Pulse[];
  focus: { id: number; at: number } | null;
  selected: number | null;
  godView: boolean;
  card: Card | null;
  cardLoading: string | null;
  toast: { text: string; tone: Tone; at: number } | null;
  proofOpen: boolean;
  demoOpen: boolean;                        // the 3-scenario Demo page
  finalOpen: boolean;                       // the closing slide
  emergencyOpen: boolean;                   // national emergency (3 officials' keys)
  whatsNewOpen: boolean;                    // v5: "What's new in v5" panel
  v3Open: boolean;                          // V3 Low-Power IoT Secure Telemetry Lab
  skipped: Skipped | null;          // "While you skipped" summary after a day jump
  skipping: number;                 // days being skipped right now (0 = none)
  caseOpen: number | null;          // transformer id of the case file on screen
  // actions
  setMode: (m: Mode) => void;
  select: (id: number | null) => void;
  setGodView: (v: boolean) => void;
  closeCard: () => void;
  setProof: (v: boolean) => void;
  setDemo: (v: boolean) => void;
  setFinal: (v: boolean) => void;
  setEmergency: (v: boolean) => void;
  setWhatsNew: (v: boolean) => void;
  setV3: (v: boolean) => void;
  notify: (text: string, tone?: Tone) => void;
  runAttack: (code: string) => Promise<void>;
  post: (path: string, body?: unknown) => Promise<any>;
  skipDays: (days: number) => Promise<void>;
}

const MAX_EVENTS = 400;
const MAX_PULSES = 260;
let pulseId = 0;

export const useStore = create<Store>((set, get) => ({
  connected: false, ready: false, mode: "story",
  slot: 0, minute: 0, day: 1, clock: "00:00",
  wards: [], transformers: {}, meters: {},
  link: null, breaker: null, commands: null, gateways: [],
  alerts: [], events: [], totals: {}, lastVerdicts: {}, speed: 2, paused: false,
  pulses: [], focus: null, selected: null, godView: false,
  card: null, cardLoading: null, toast: null, proofOpen: false, demoOpen: false, finalOpen: false, emergencyOpen: false, whatsNewOpen: false, v3Open: false,
  cases: [], scoreboard: null, secondKeyWait: [], holdSeconds: 90,
  skipped: null, skipping: 0, caseOpen: null,

  setMode: (mode) => set({ mode }),
  select: (selected) => set({ selected, focus: selected ? { id: selected, at: performance.now() } : get().focus }),
  setGodView: (godView) => set({ godView }),
  closeCard: () => set({ card: null }),
  setProof: (proofOpen) => set({ proofOpen }),
  setDemo: (demoOpen) => set({ demoOpen }),
  setFinal: (finalOpen) => set({ finalOpen }),
  setEmergency: (emergencyOpen) => set({ emergencyOpen }),
  setWhatsNew: (whatsNewOpen) => set({ whatsNewOpen }),
  setV3: (v3Open) => set({ v3Open }),
  notify: (text, tone = "info") => set({ toast: { text, tone, at: performance.now() } }),

  post: async (path, body) => {
    const res = await fetch(path, {
      method: "POST",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = typeof data?.detail === "string" ? data.detail : `${path} failed (${res.status})`;
      get().notify(msg, "bad");
      throw new Error(msg);
    }
    return data;
  },

  skipDays: async (days) => {
    set({ skipping: days });
    try {
      const r = await get().post(`/sim/step?n=${96 * days}`);
      if (r.skipped) set({ skipped: { ...r.skipped, days } as Skipped });
    } finally {
      set({ skipping: 0 });
    }
  },

  runAttack: async (code) => {
    set({ cardLoading: code });
    try {
      const card = await get().post(`/attack/${code}`);
      set({ card });
    } finally {
      set({ cardLoading: null });
    }
  },
}));

// ---------------------------------------------------------------- applying server messages
function applyHello(s: CityState) {
  useStore.setState({
    ready: true,
    slot: s.slot, minute: s.minute, day: s.day, clock: s.clock,
    wards: s.wards,
    transformers: Object.fromEntries(s.transformers.map((t) => [t.id, t])),
    meters: Object.fromEntries(s.meters.map((m) => [m.id, m])),
    link: s.link, breaker: s.breaker, commands: s.commands, gateways: s.gateways ?? [],
    alerts: s.alerts.slice().reverse(),
    events: [],
    totals: { ...s.reason_counts },
    speed: s.speed, paused: s.paused,
    cases: s.cases ?? [], scoreboard: s.scoreboard ?? null,
    secondKeyWait: s.second_key_wait ?? [], holdSeconds: s.second_key_hold_s ?? 90,
  });
}

function applyNews(n: News, extra: Partial<Store> = {}) {
  const st = useStore.getState();
  const meters = { ...st.meters };
  for (const m of n.changed) meters[m.id] = m;
  const now = performance.now();
  const fresh: Pulse[] = n.events
    .filter((e) => e.device_id !== null && e.msg_class !== "WITNESS" && e.msg_class !== "COMMAND")
    .map((e) => ({ id: ++pulseId, device: e.device_id as number, ok: e.accepted, reason: e.reason, born: now }));
  const newAlerts = n.alerts.slice().reverse();
  let focus = st.focus;
  const loud = n.alerts.find((a) => a.device_id !== null && /QUARANTINED|SUSPECT|CLONE|UNMETERED/.test(a.kind));
  if (loud) focus = { id: loud.device_id as number, at: now };
  useStore.setState({
    meters,
    events: [...n.events.slice().reverse(), ...st.events].slice(0, MAX_EVENTS),
    alerts: [...newAlerts, ...st.alerts].slice(0, 200),
    link: n.link, breaker: n.breaker, commands: n.commands,
    ...(n.gateways ? { gateways: n.gateways } : {}),
    ...(n.cases ? { cases: n.cases } : {}),
    ...(n.scoreboard ? { scoreboard: n.scoreboard } : {}),
    pulses: [...st.pulses.filter((p) => now - p.born < 4000), ...fresh].slice(-MAX_PULSES),
    focus,
    ...(newAlerts.length ? { toast: { text: alertText(newAlerts[0]), tone: alertTone(newAlerts[0].kind) === "critical" ? "bad" : (alertTone(newAlerts[0].kind) as Tone), at: now } } : {}),
    ...extra,
  });
}

function applyReports(reports: HourReport[]) {
  if (!reports.length) return;
  const transformers = { ...useStore.getState().transformers };
  for (const r of reports) {
    const t = transformers[r.transformer_id];
    if (t) transformers[r.transformer_id] = { ...t, last_hour: r };
  }
  useStore.setState({ transformers });
}

function handle(msg: LiveMsg) {
  switch (msg.type) {
    case "hello":
      applyHello(msg.state);
      break;
    case "tick": {
      const totals = { ...useStore.getState().totals };
      for (const [k, v] of Object.entries(msg.verdicts)) totals[k] = (totals[k] ?? 0) + v;
      applyReports(msg.reports);
      const slots = msg.slots ?? 1;          // a jump merges many slots: show the per-slot average
      const lastVerdicts = Object.fromEntries(Object.entries(msg.verdicts).map(([k, v]) => [k, Math.round(v / slots)]));
      applyNews(msg, { slot: msg.slot, minute: msg.minute, day: msg.day, clock: msg.clock, totals, lastVerdicts,
                       secondKeyWait: msg.second_key_wait ?? [] });
      break;
    }
    case "control":
      applyNews(msg, { slot: msg.slot, minute: msg.minute, day: msg.day, clock: msg.clock,
                       secondKeyWait: msg.second_key_wait ?? [] });
      break;
    case "attack":
      useStore.setState({ card: msg.card });
      break;
  }
}

// ---------------------------------------------------------------- the connection
export function connectLive() {
  let retry = 500;
  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/live`);
    ws.onopen = () => { retry = 500; useStore.setState({ connected: true }); };
    ws.onmessage = (e) => handle(JSON.parse(e.data));
    ws.onclose = () => {
      useStore.setState({ connected: false });
      setTimeout(open, retry);
      retry = Math.min(retry * 2, 8000);           // back off: 0.5 s, 1 s, 2 s ... 8 s
    };
  };
  open();
}

// ---------------------------------------------------------------- words for humans
// Each alert: an icon, one plain sentence, and what a person should do next.
export interface AlertWords { icon: string; text: string; action?: string }

const ALERTS: Record<string, AlertWords> = {
  THEFT_SUSPECT: { icon: "⚑", text: "Usage stays below normal", action: "Send an inspector" },
  UNMETERED_LOAD: { icon: "⚡", text: "Energy vanishing with no meter", action: "Inspect the line for an illegal hook" },
  MASS_DISCONNECT_BLOCKED: { icon: "⛨", text: "Mass switch-off blocked by the circuit breaker", action: "Supervisor must review" },
  CREEPING_BLACKOUT: { icon: "⛨", text: "Someone is switching homes off a few at a time, just under the limit", action: "Every further OFF is held. Check the control room now" },
  BLACKOUT_CAP_REACHED: { icon: "⛨", text: "20% of the ward is already switched off by command", action: "Every further OFF is held. Check the control room now" },
  CLONE_DETECTED: { icon: "⧉", text: "Two devices are using one meter's key", action: "Change its key: open the house, press 🔑 Change key" },
  SEAL_GUESSING: { icon: "✱", text: "Someone is guessing one meter's seal", action: "No action: fakes die at the seal and can't silence the real meter" },
  WARD_SEAL_GUESSING: { icon: "✱", text: "Many broken seals across this ward", action: "Someone is guessing seals over many meters: look for a fake device nearby" },
  RETIRED_KEY: { icon: "🔑", text: "A changed (old) key was used", action: "The thief's copied key is dead: no action, keep the meter's new key" },
  REPLAY_ATTACK: { icon: "↺", text: "Old messages are being played back", action: "No action: all were refused" },
  FLOOD: { icon: "≋", text: "A real meter (or its copy) is sending too fast", action: "Extra messages refused. Inspect the meter" },
  TOTAL_WENT_DOWN: { icon: "↓", text: "Meter total went down (impossible)", action: "Send an inspector" },
  IMPOSSIBLE_JUMP: { icon: "↑", text: "Impossible jump in usage", action: "Send an inspector" },
  GATEWAY_DOWN: { icon: "◌", text: "A ward gateway stopped answering", action: "Restore the gateway" },
};

const QUARANTINE_WHY: Record<string, string> = {
  TRUST_LOW: "its readings kept failing the energy balance",
  TRACKED_LOW: "it reported far below its usual for days",
  COVER_OPEN: "its cover was opened (key wiped)",
  CLONE_DETECTED: "two devices use its key (change its key to lift this)",
};

export function alertWords(a: AlertRow): AlertWords {
  if (a.kind.startsWith("QUARANTINED:")) {
    const why = a.kind.split(":")[1];
    return { icon: "⛔", text: `Quarantined: ${QUARANTINE_WHY[why] ?? why.replace("_", " ").toLowerCase()}`,
             action: "Readings refused. Inspector visit required" };
  }
  return ALERTS[a.kind] ?? { icon: "•", text: a.kind.replace(/_/g, " ").toLowerCase() };
}

export function who(id: number | null): string {
  if (id === null) return "";
  const m = useStore.getState().meters[id];
  if (!m) return `#${id}`;
  return m.role === "transformer" ? `Transformer ${m.label}` : m.name || `${m.label} (#${id})`;
}

export function alertText(a: AlertRow): string {
  const w = alertWords(a);
  return `${w.icon} ${a.device_id !== null ? who(a.device_id) + ": " : ""}${w.text}${w.action ? `. ${w.action}.` : ""}`;
}

// Top priority: someone is trying to black out the city. Pinned above every other alert.
export const CRITICAL_ALERTS = new Set(["CREEPING_BLACKOUT", "BLACKOUT_CAP_REACHED", "MASS_DISCONNECT_BLOCKED"]);

export function alertTone(kind: string): Tone | "critical" {
  if (CRITICAL_ALERTS.has(kind)) return "critical";
  if (kind.startsWith("QUARANTINED") || kind === "CLONE_DETECTED" || kind === "MASS_DISCONNECT_BLOCKED" || kind === "GATEWAY_DOWN") return "bad";
  return "warn";
}

export function meterName(m: Meter | undefined): string {
  if (!m) return "";
  if (m.role === "transformer") return `Transformer ${m.label}`;
  if (m.name) return m.name;
  return `${m.kind.replace("_", " ")} ${m.label}`;
}
