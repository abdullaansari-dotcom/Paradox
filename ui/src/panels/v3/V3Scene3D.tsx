// Interactive 3D technical blueprint visualizations for the V3 IoT Secure Telemetry Lab.
// Uses pure React Three Fiber geometry (no async Troika font stalls or 3D text clipping)
// paired with crisp HTML blueprint HUD overlays matching SilentShield's Phase 14 aesthetic.

import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

export type V3SceneMode = "ascon" | "counter" | "frame" | "radio" | "ota";

export interface V3SceneProps {
  mode: V3SceneMode;
  // Ascon state
  asconWeights?: [number, number, number, number, number];
  asconPhase?: "init" | "ad" | "duplex" | "final";
  asconOk?: boolean;
  asconTagBytes?: number;
  // Counter / Flash state
  activePage?: "A" | "B";
  pageACorrupt?: boolean;
  pageBCorrupt?: boolean;
  windowMaskHex?: string;
  reservedBlock?: number;
  // Frame / Batching state
  batchSize?: number;
  tagBytes?: number;
  syncFrame?: boolean;
  // Radio / Limiter state
  rxWindowMs?: number;
  attackProbes?: number;
  limiterAlarm?: boolean;
  // OTA state
  otaActiveSlot?: "A" | "B";
  otaVerdict?: string;
  otaReceivedRatio?: number;
}

const C_BG = "#0b2440";
const C_CYAN = "#8fd8f0";
const C_GOLD = "#ffc24b";
const C_SAGE = "#9be3b6";
const C_CORAL = "#ff6a4d";
const C_AMBER = "#ffa94d";
const C_LINE = "#2d5c8a";

function BlueprintGrid() {
  return (
    <group position={[0, -2.0, 0]}>
      <gridHelper args={[18, 18, "#3e70a3", "#1b446e"]} />
    </group>
  );
}

// ------------------------------------------------------------------ 1. 3D Ascon-AEAD128 320-bit Duplex Sponge
function AsconSpongeScene({
  weights = [32, 31, 33, 30, 34],
  phase = "duplex",
  ok = true,
}: {
  weights?: [number, number, number, number, number];
  phase?: "init" | "ad" | "duplex" | "final";
  ok?: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const ringRefs = useRef<(THREE.Mesh | null)[]>([]);
  const sboxRef = useRef<THREE.Group>(null);

  useFrame((state, delta) => {
    const t = state.clock.elapsedTime;
    if (groupRef.current) {
      groupRef.current.rotation.y += delta * 0.24;
    }
    ringRefs.current.forEach((mesh, idx) => {
      if (!mesh) return;
      const dir = idx % 2 === 0 ? 1 : -1;
      const speed = phase === "final" ? 0.9 : phase === "duplex" ? 0.65 : 0.45;
      mesh.rotation.z += delta * speed * dir * (1 + idx * 0.12);
      const pulse = 1 + Math.sin(t * 2.5 + idx * 0.9) * 0.032;
      mesh.scale.set(pulse, pulse, 1);
    });
    if (sboxRef.current) {
      sboxRef.current.rotation.y = -t * 0.72;
    }
  });

  const laneMeta = [
    { name: "x0", y: 1.22, color: C_CYAN },
    { name: "x1", y: 0.61, color: C_CYAN },
    { name: "x2", y: 0.0, color: C_GOLD },
    { name: "x3", y: -0.61, color: ok ? C_SAGE : C_CORAL },
    { name: "x4", y: -1.22, color: ok ? C_SAGE : C_CORAL },
  ];

  const orbitNodes = useMemo(
    () =>
      Array.from({ length: 5 }, (_, i) => {
        const a = (i / 5) * Math.PI * 2;
        return [Math.cos(a) * 2.35, Math.sin(a * 2) * 0.55, Math.sin(a) * 2.35] as [number, number, number];
      }),
    []
  );

  return (
    <group ref={groupRef}>
      {/* Central 320-bit state spine */}
      <mesh>
        <cylinderGeometry args={[0.24, 0.24, 3.05, 18]} />
        <meshStandardMaterial color={ok ? "#1a4e80" : "#7c261f"} metalness={0.3} roughness={0.38} />
      </mesh>
      {/* Top & bottom end caps */}
      <mesh position={[0, 1.56, 0]}>
        <cylinderGeometry args={[0.42, 0.24, 0.14, 18]} />
        <meshStandardMaterial color={C_CYAN} emissive={C_CYAN} emissiveIntensity={0.25} />
      </mesh>
      <mesh position={[0, -1.56, 0]}>
        <cylinderGeometry args={[0.24, 0.42, 0.14, 18]} />
        <meshStandardMaterial color={ok ? C_SAGE : C_CORAL} emissive={ok ? C_SAGE : C_CORAL} emissiveIntensity={0.35} />
      </mesh>

      {/* 5 x 64-bit state lane rings */}
      {laneMeta.map((lane, i) => {
        const w = weights[i] ?? 32;
        const radius = 0.98 + (w / 64) * 0.48;
        const activeColor = !ok && i >= 3 ? C_CORAL : lane.color;
        return (
          <group key={lane.name} position={[0, lane.y, 0]}>
            <mesh
              ref={(el) => {
                ringRefs.current[i] = el;
              }}
              rotation={[Math.PI / 2, 0, 0]}
            >
              <torusGeometry args={[radius, 0.105, 12, 36]} />
              <meshStandardMaterial
                color={activeColor}
                emissive={activeColor}
                emissiveIntensity={0.36}
                roughness={0.28}
                metalness={0.32}
              />
            </mesh>
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <torusGeometry args={[radius + 0.2, 0.015, 6, 36]} />
              <meshBasicMaterial color={C_LINE} />
            </mesh>
          </group>
        );
      })}

      {/* Orbiting bitsliced S-box column octahedrons (zero lookup tables) */}
      <group ref={sboxRef}>
        {orbitNodes.map((pos, idx) => (
          <mesh key={idx} position={pos}>
            <octahedronGeometry args={[0.16, 0]} />
            <meshStandardMaterial
              color={idx < 2 ? C_CYAN : ok ? C_GOLD : C_CORAL}
              emissive={idx < 2 ? C_CYAN : ok ? C_GOLD : C_CORAL}
              emissiveIntensity={0.48}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
}

// ------------------------------------------------------------------ 2. 3D Dual Alternating Flash & 32-Bit Window
function CounterFlashScene({
  activePage = "A",
  pageACorrupt = false,
  pageBCorrupt = false,
  windowMaskHex = "000000ff",
}: {
  activePage?: "A" | "B";
  pageACorrupt?: boolean;
  pageBCorrupt?: boolean;
  windowMaskHex?: string;
}) {
  const ringRef = useRef<THREE.Group>(null);
  const pulseRef = useRef<THREE.Mesh>(null);
  const bits = useMemo(() => {
    const val = parseInt(windowMaskHex || "ff", 16) >>> 0;
    return Array.from({ length: 32 }, (_, i) => Boolean((val >>> i) & 1));
  }, [windowMaskHex]);

  useFrame((state, delta) => {
    if (ringRef.current) ringRef.current.rotation.y += delta * 0.28;
    if (pulseRef.current) {
      const s = 1 + Math.sin(state.clock.elapsedTime * 2.8) * 0.06;
      pulseRef.current.scale.set(s, s, s);
    }
  });

  const colorA = pageACorrupt ? C_CORAL : activePage === "A" ? C_SAGE : "#32628f";
  const colorB = pageBCorrupt ? C_CORAL : activePage === "B" ? C_SAGE : "#32628f";

  return (
    <group>
      {/* Left: Dual Alternating Flash Pages (Section 10 atomic persistence) */}
      <group position={[-1.9, 0.0, 0]}>
        {/* Flash housing frame */}
        <mesh position={[0, 0, -0.78]}>
          <boxGeometry args={[2.15, 2.2, 0.1]} />
          <meshStandardMaterial color="#14375a" roughness={0.5} />
        </mesh>

        {/* Page A slab */}
        <mesh position={[0, 0.56, 0]}>
          <boxGeometry args={[1.85, 0.54, 1.15]} />
          <meshStandardMaterial color={colorA} emissive={colorA} emissiveIntensity={activePage === "A" || pageACorrupt ? 0.42 : 0.14} />
        </mesh>
        {/* Active/torn indicator beacon on Page A */}
        <mesh position={[-0.72, 0.56, 0.62]}>
          <sphereGeometry args={[0.1, 12, 12]} />
          <meshStandardMaterial color={pageACorrupt ? C_CORAL : C_GOLD} emissive={pageACorrupt ? C_CORAL : C_GOLD} emissiveIntensity={0.65} />
        </mesh>

        {/* Page B slab */}
        <mesh position={[0, -0.56, 0]}>
          <boxGeometry args={[1.85, 0.54, 1.15]} />
          <meshStandardMaterial color={colorB} emissive={colorB} emissiveIntensity={activePage === "B" || pageBCorrupt ? 0.42 : 0.14} />
        </mesh>
        <mesh position={[-0.72, -0.56, 0.62]}>
          <sphereGeometry args={[0.1, 12, 12]} />
          <meshStandardMaterial color={pageBCorrupt ? C_CORAL : C_CYAN} emissive={pageBCorrupt ? C_CORAL : C_CYAN} emissiveIntensity={0.65} />
        </mesh>

        {/* Connecting bridge rod between alternating pages */}
        <mesh ref={pulseRef} position={[0, 0, 0.25]}>
          <cylinderGeometry args={[0.07, 0.07, 0.6, 12]} />
          <meshStandardMaterial color={C_GOLD} emissive={C_GOLD} emissiveIntensity={0.45} />
        </mesh>
      </group>

      {/* Right: 32-bit Sliding Window Ring (Section 7.2) */}
      <group position={[1.65, 0, 0]}>
        {/* Central N_max anchor core */}
        <mesh>
          <cylinderGeometry args={[0.38, 0.38, 0.36, 20]} />
          <meshStandardMaterial color={C_GOLD} emissive={C_GOLD} emissiveIntensity={0.35} />
        </mesh>
        <group ref={ringRef}>
          {bits.map((set, i) => {
            const angle = (i / 32) * Math.PI * 2;
            const r = 1.4;
            const col = i === 0 ? C_GOLD : set ? C_CYAN : "#245485";
            return (
              <mesh key={i} position={[Math.cos(angle) * r, 0, Math.sin(angle) * r]} rotation={[0, -angle, 0]}>
                <boxGeometry args={[0.16, set || i === 0 ? 0.62 : 0.26, 0.16]} />
                <meshStandardMaterial color={col} emissive={col} emissiveIntensity={set || i === 0 ? 0.45 : 0.08} />
              </mesh>
            );
          })}
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[1.4, 0.03, 8, 48]} />
            <meshBasicMaterial color={C_LINE} />
          </mesh>
        </group>
      </group>
    </group>
  );
}

// ------------------------------------------------------------------ 3. 3D Wire Frame & Batching Conveyor
function FrameBatchScene({
  batchSize = 8,
  tagBytes = 4,
  syncFrame = false,
}: {
  batchSize?: number;
  tagBytes?: number;
  syncFrame?: boolean;
}) {
  const packetRef = useRef<THREE.Group>(null);
  const adRef = useRef<THREE.Mesh>(null);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (packetRef.current) {
      packetRef.current.position.y = 0.2 + Math.sin(t * 1.8) * 0.12;
      packetRef.current.rotation.y = Math.sin(t * 0.55) * 0.22;
    }
    if (adRef.current) {
      adRef.current.position.y = 1.15 + Math.cos(t * 2.0) * 0.08;
    }
  });

  const payloadW = Math.min(2.7, Math.max(0.75, batchSize * 0.26));
  const tagW = tagBytes === 16 ? 1.08 : tagBytes === 8 ? 0.74 : 0.5;
  const totalW = 0.45 + 0.62 + payloadW + tagW + 0.36;
  const startX = -totalW / 2;

  return (
    <group>
      <group ref={packetRef}>
        {/* 1B Flags */}
        <mesh position={[startX + 0.22, 0, 0]}>
          <boxGeometry args={[0.42, 0.86, 0.86]} />
          <meshStandardMaterial color={C_GOLD} emissive={C_GOLD} emissiveIntensity={0.34} />
        </mesh>
        {/* 2B Counter-low */}
        <mesh position={[startX + 0.82, 0, 0]}>
          <boxGeometry args={[0.6, 0.86, 0.86]} />
          <meshStandardMaterial color={C_CYAN} emissive={C_CYAN} emissiveIntensity={0.34} />
        </mesh>
        {/* Payload (batched readings) */}
        <mesh position={[startX + 1.2 + payloadW / 2, 0, 0]}>
          <boxGeometry args={[payloadW, 0.86, 0.86]} />
          <meshStandardMaterial
            color={syncFrame ? C_AMBER : "#2e84cf"}
            emissive={syncFrame ? C_AMBER : "#2e84cf"}
            emissiveIntensity={0.34}
          />
        </mesh>
        {/* Tag (4/8/16B) */}
        <mesh position={[startX + 1.32 + payloadW + tagW / 2, 0, 0]}>
          <boxGeometry args={[tagW, 0.86, 0.86]} />
          <meshStandardMaterial color={C_SAGE} emissive={C_SAGE} emissiveIntensity={0.38} />
        </mesh>

        {/* Implicit AD wireframe halo (authenticated, 0 B on air) */}
        <mesh ref={adRef} position={[0, 1.15, 0]}>
          <boxGeometry args={[totalW * 0.94, 0.28, 0.62]} />
          <meshStandardMaterial color={C_CYAN} wireframe />
        </mesh>
      </group>

      {/* Bottom comparison row: unbatched individual frames */}
      <group position={[0, -1.25, 0]}>
        {Array.from({ length: Math.min(8, batchSize) }, (_, i) => {
          const count = Math.min(8, batchSize);
          const x = (i - (count - 1) / 2) * 0.68;
          return (
            <group key={i} position={[x, 0, 0]}>
              <mesh>
                <boxGeometry args={[0.5, 0.32, 0.44]} />
                <meshStandardMaterial color="#48719c" roughness={0.45} />
              </mesh>
              <mesh position={[0, 0.2, 0]}>
                <boxGeometry args={[0.5, 0.08, 0.44]} />
                <meshStandardMaterial color={C_CORAL} emissive={C_CORAL} emissiveIntensity={0.35} />
              </mesh>
            </group>
          );
        })}
      </group>
    </group>
  );
}

// ------------------------------------------------------------------ 4. 3D Radio RX Window & Per-Link Shield
function RadioShieldScene({
  rxWindowMs = 30,
  attackProbes = 120,
}: {
  rxWindowMs?: number;
  attackProbes?: number;
}) {
  const ringRef = useRef<THREE.Mesh>(null);
  const probesRef = useRef<THREE.Group>(null);

  useFrame((state, delta) => {
    const t = state.clock.elapsedTime;
    if (ringRef.current) ringRef.current.rotation.z += delta * 0.65;
    if (probesRef.current) {
      probesRef.current.children.forEach((child, idx) => {
        const phase = (t * 1.4 + idx * 0.45) % 2.4;
        const dist = 3.1 - phase * 0.82;
        const angle = (idx / 8) * Math.PI * 2;
        const r = Math.max(1.48, dist);
        child.position.set(Math.cos(angle) * r, Math.sin(angle * 2) * 0.35, Math.sin(angle) * r);
      });
    }
  });

  const probeCount = Math.min(8, Math.max(2, Math.round(attackProbes / 25)));

  return (
    <group>
      {/* Sleeping IoT Node */}
      <mesh>
        <icosahedronGeometry args={[0.8, 1]} />
        <meshStandardMaterial color={C_SAGE} emissive={C_SAGE} emissiveIntensity={0.3} roughness={0.35} />
      </mesh>
      {/* Sleep Isolation Shell */}
      <mesh>
        <sphereGeometry args={[1.38, 24, 16]} />
        <meshBasicMaterial color={C_CYAN} wireframe transparent opacity={0.38} />
      </mesh>
      {/* Short post-TX RX window arc */}
      <mesh ref={ringRef} rotation={[Math.PI / 2.2, 0.2, 0]}>
        <torusGeometry args={[1.66, 0.09, 10, 32, Math.min(Math.PI * 0.5, Math.max(0.28, rxWindowMs / 110))]} />
        <meshStandardMaterial color={C_GOLD} emissive={C_GOLD} emissiveIntensity={0.62} />
      </mesh>

      {/* Attacker spoofed probes bouncing off */}
      <group ref={probesRef}>
        {Array.from({ length: probeCount }, (_, i) => (
          <mesh key={i}>
            <sphereGeometry args={[0.14, 10, 10]} />
            <meshStandardMaterial color={C_CORAL} emissive={C_CORAL} emissiveIntensity={0.65} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

// ------------------------------------------------------------------ 5. 3D Dual-Slot OTA & Ed25519 Bootloader
function OtaSlotsScene({
  activeSlot = "B",
  verdict = "ACTIVATED_SLOT_B",
  receivedRatio = 1,
}: {
  activeSlot?: "A" | "B";
  verdict?: string;
  receivedRatio?: number;
}) {
  const chunksRef = useRef<THREE.Group>(null);
  const bad = verdict.startsWith("REJECTED") || verdict.startsWith("REVERTED");

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (chunksRef.current) {
      chunksRef.current.children.forEach((c, idx) => {
        c.position.y = 1.5 - ((t * 0.85 + idx * 0.35) % 1.4);
      });
    }
  });

  return (
    <group>
      {/* Protected Ed25519 Bootloader Base */}
      <mesh position={[0, -1.2, 0]}>
        <boxGeometry args={[4.4, 0.52, 1.75]} />
        <meshStandardMaterial color="#1d568c" emissive={C_CYAN} emissiveIntensity={0.22} />
      </mesh>
      {/* Ed25519 pubkey lock bar */}
      <mesh position={[0, -1.2, 0.9]}>
        <boxGeometry args={[3.2, 0.14, 0.08]} />
        <meshStandardMaterial color={C_GOLD} emissive={C_GOLD} emissiveIntensity={0.5} />
      </mesh>

      {/* Slot A */}
      <mesh position={[-1.22, -0.08, 0]}>
        <boxGeometry args={[1.75, 1.48, 1.25]} />
        <meshStandardMaterial
          color={activeSlot === "A" ? C_SAGE : "#2d5c8a"}
          emissive={activeSlot === "A" ? C_SAGE : "#102840"}
          emissiveIntensity={activeSlot === "A" ? 0.36 : 0.12}
        />
      </mesh>

      {/* Slot B (OTA staging / activated / rejected) */}
      <mesh position={[1.22, -0.08, 0]}>
        <boxGeometry args={[1.75, Math.max(0.32, 1.48 * receivedRatio), 1.25]} />
        <meshStandardMaterial
          color={bad ? C_CORAL : activeSlot === "B" ? C_SAGE : C_GOLD}
          emissive={bad ? C_CORAL : activeSlot === "B" ? C_SAGE : C_GOLD}
          emissiveIntensity={0.38}
        />
      </mesh>

      {/* Falling indexed OTA chunks into Slot B */}
      <group ref={chunksRef}>
        {[0, 1, 2, 3].map((i) => (
          <mesh key={i} position={[0.68 + i * 0.36, 1.2, 0]}>
            <boxGeometry args={[0.24, 0.24, 0.24]} />
            <meshStandardMaterial color={bad ? C_CORAL : C_GOLD} emissive={bad ? C_CORAL : C_GOLD} emissiveIntensity={0.45} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

function getHudCopy(props: V3SceneProps): {
  title: string;
  badge: string;
  tone: "ok" | "bad" | "warn" | "info";
  legend: { dot: string; label: string }[];
} {
  switch (props.mode) {
    case "ascon": {
      const ok = props.asconOk ?? true;
      return {
        title: `ASCON-AEAD128 · 320-BIT SPONGE · ${(props.asconPhase ?? "final").toUpperCase()}`,
        badge: ok ? `TAG VERIFIED (${props.asconTagBytes ?? 4} B)` : "TAG MISMATCH · DROPPED",
        tone: ok ? "ok" : "bad",
        legend: [
          { dot: C_CYAN, label: "x0–x1 Rate (128b)" },
          { dot: C_GOLD, label: "x2 Capacity" },
          { dot: ok ? C_SAGE : C_CORAL, label: ok ? "x3–x4 Key/Tag OK" : "x3–x4 Tamper Fail" },
        ],
      };
    }
    case "counter": {
      const torn = Boolean(props.pageACorrupt || props.pageBCorrupt);
      return {
        title: `DUAL FLASH (ACTIVE PAGE ${props.activePage ?? "A"} · B=${props.reservedBlock ?? 1}) + 32-BIT WINDOW`,
        badge: torn ? "TORN PAGE RECOVERED · 0 REUSE" : "ATOMIC BLOCK RESERVED",
        tone: torn ? "warn" : "ok",
        legend: [
          { dot: C_SAGE, label: "Valid Flash Page" },
          { dot: C_CORAL, label: "Torn Write Fault" },
          { dot: C_GOLD, label: "N_max Anchor" },
          { dot: C_CYAN, label: "Seen Bitmask" },
        ],
      };
    }
    case "frame": {
      const b = props.batchSize ?? 8;
      const tb = props.tagBytes ?? 4;
      return {
        title: `WIRE FRAME (${3 + b * 2 + tb} B BATCHED vs ${b * (5 + tb)} B SEPARATE)`,
        badge: props.syncFrame ? "SYNC FRAME (FULL 32b CTR)" : "STANDARD 7B OVERHEAD",
        tone: props.syncFrame ? "warn" : "info",
        legend: [
          { dot: C_GOLD, label: "1B Flags" },
          { dot: C_CYAN, label: "2B Ctr-Low + AD Halo" },
          { dot: props.syncFrame ? C_AMBER : "#2e84cf", label: "Payload" },
          { dot: C_SAGE, label: `${tb}B Tag` },
        ],
      };
    }
    case "radio": {
      return {
        title: `SLEEP SHIELD · ${props.rxWindowMs ?? 30} ms POST-TX RX WINDOW`,
        badge: props.limiterAlarm ? "PER-LINK ALARM · DEVICE SAFE" : "PROBES DEFLECTED",
        tone: props.limiterAlarm ? "warn" : "ok",
        legend: [
          { dot: C_SAGE, label: "Sleeping Node" },
          { dot: C_GOLD, label: "Short RX Arc" },
          { dot: C_CORAL, label: "Deflected Spoof Probes" },
        ],
      };
    }
    case "ota": {
      const v = props.otaVerdict ?? "ACTIVATED_SLOT_B";
      const bad = v.startsWith("REJECTED") || v.startsWith("REVERTED");
      return {
        title: `DUAL-SLOT OTA · ACTIVE SLOT ${props.otaActiveSlot ?? "B"} · ED25519 BOOT`,
        badge: v.replace(/_/g, " "),
        tone: bad ? "bad" : "ok",
        legend: [
          { dot: C_SAGE, label: "Active Verified Slot" },
          { dot: C_GOLD, label: "Chunked Staging" },
          { dot: C_CORAL, label: "Rejected / Reverted" },
        ],
      };
    }
  }
}

export function V3Scene3D(props: V3SceneProps) {
  const hud = getHudCopy(props);
  return (
    <div className="v3-canvas-wrap">
      <div className="v3-hud-top">
        <span className="mono small v3-hud-title">{hud.title}</span>
        <span className={`chip-s ${hud.tone}`}>{hud.badge}</span>
      </div>

      <Canvas
        camera={{ position: [0, 1.75, 6.9], fov: 40 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "default" }}
      >
        <color attach="background" args={[C_BG]} />
        <ambientLight intensity={0.82} />
        <directionalLight position={[5, 8, 6]} intensity={1.2} color="#ffffff" />
        <pointLight position={[-5, 3, -4]} intensity={0.7} color={C_CYAN} />
        <BlueprintGrid />
        {props.mode === "ascon" && (
          <AsconSpongeScene
            weights={props.asconWeights}
            phase={props.asconPhase}
            ok={props.asconOk}
          />
        )}
        {props.mode === "counter" && (
          <CounterFlashScene
            activePage={props.activePage}
            pageACorrupt={props.pageACorrupt}
            pageBCorrupt={props.pageBCorrupt}
            windowMaskHex={props.windowMaskHex}
          />
        )}
        {props.mode === "frame" && (
          <FrameBatchScene
            batchSize={props.batchSize}
            tagBytes={props.tagBytes}
            syncFrame={props.syncFrame}
          />
        )}
        {props.mode === "radio" && (
          <RadioShieldScene
            rxWindowMs={props.rxWindowMs}
            attackProbes={props.attackProbes}
          />
        )}
        {props.mode === "ota" && (
          <OtaSlotsScene
            activeSlot={props.otaActiveSlot}
            verdict={props.otaVerdict}
            receivedRatio={props.otaReceivedRatio}
          />
        )}
        <OrbitControls enablePan={false} enableZoom={true} minDistance={4.4} maxDistance={10.5} maxPolarAngle={Math.PI / 1.92} />
      </Canvas>

      <div className="v3-hud-bottom">
        <div className="v3-legend mono small">
          {hud.legend.map((l) => (
            <span key={l.label} className="v3-leg-item">
              <i style={{ background: l.dot }} />
              {l.label}
            </span>
          ))}
        </div>
        <div className="v3-canvas-hint mono small">Drag to orbit · Scroll to zoom</div>
      </div>
    </div>
  );
}
