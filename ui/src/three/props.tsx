// Shared 3D props, built from code (no downloaded models: works offline, no licences).
// Each prop is shaped so a stranger recognises it at a glance:
//   house        plastered walls, gable roof, lit windows, door, a tiny meter on the wall
//   transformer  concrete pole, cross-arm, 3 insulators, grey tank with cooling fins, danger board
//   gateway      lattice radio tower, equipment cabinet, antenna panels, red aviation light, 7 rings
//   street lamp  pole, arm, warm head
//   sky + skyline + stars for the backdrop

import { useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PerformanceMonitor, Text } from "@react-three/drei";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import monoUrl from "@fontsource/geist-mono/files/geist-mono-latin-500-normal.woff?url";
import sansUrl from "@fontsource/geist-sans/files/geist-sans-latin-600-normal.woff?url";

export const FONT_MONO = monoUrl;
export const FONT_SANS = sansUrl;
export const glow = (hex: string, k: number) => new THREE.Color(hex).multiplyScalar(k);

// ---------------------------------------------------------------- shared geometry + textures
const texCache = new Map<string, THREE.CanvasTexture>();

/** Transparent texture with a grid of white windows (and optionally a door). */
export function windowTexture(cols: number, rows: number, door = false): THREE.CanvasTexture {
  const key = `${cols}x${rows}${door ? "d" : ""}`;
  const hit = texCache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);
  g.fillStyle = "#fff";
  const cw = 256 / cols, rh = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      if (door && r === rows - 1 && k === Math.floor(cols / 2)) continue;
      g.fillRect(k * cw + cw * 0.24, r * rh + rh * 0.22, cw * 0.52, rh * 0.5);
    }
  }
  if (door) {
    const k = Math.floor(cols / 2);
    g.fillStyle = "rgba(255,255,255,0.55)";
    g.fillRect(k * cw + cw * 0.28, (rows - 1) * rh + rh * 0.2, cw * 0.44, rh * 0.8);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  texCache.set(key, t);
  return t;
}

/** The 4 side walls of a unit box (no top/bottom), for window overlays. */
export const wallsGeometry = (() => {
  const parts: THREE.BufferGeometry[] = [];
  const faces: [number, number, number, number][] = [   // x, z, rotY
    [0, 0.5, 0, 0], [0, -0.5, Math.PI, 0], [0.5, 0, Math.PI / 2, 0], [-0.5, 0, -Math.PI / 2, 0]];
  for (const [x, z, ry] of faces) {
    const p = new THREE.PlaneGeometry(1, 1);
    p.rotateY(ry);
    p.translate(x, 0, z);
    parts.push(p);
  }
  return mergeGeometries(parts)!;
})();

/** Gable roof: triangle 1 wide, 0.5 tall, extruded 1 deep, base at y=0. */
export const gableGeometry = (() => {
  const s = new THREE.Shape();
  s.moveTo(-0.5, 0); s.lineTo(0.5, 0); s.lineTo(0, 0.5); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false });
  g.translate(0, 0, -0.5);
  return g;
})();

const UP = new THREE.Vector3(0, 1, 0);

/** A thin cylinder from a to b (tower lattice, braces, cables). */
export function Beam({ a, b, r = 0.03, color = "#9aa3ad", metal = 0.6 }:
  { a: THREE.Vector3; b: THREE.Vector3; r?: number; color?: string; metal?: number }) {
  const { pos, quat, len } = useMemo(() => {
    const d = b.clone().sub(a);
    return { pos: a.clone().add(b).multiplyScalar(0.5), len: d.length(),
             quat: new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()) };
  }, [a, b]);
  return (
    <mesh position={pos} quaternion={quat}>
      <cylinderGeometry args={[r, r, len, 6]} />
      <meshStandardMaterial color={color} metalness={metal} roughness={0.45} />
    </mesh>
  );
}

// ---------------------------------------------------------------- house (single, detailed)
export const WALL_COLORS = ["#e8d9bf", "#f0e2a8", "#e9c9c0", "#cfdde6", "#ece9e2", "#d9e4c8", "#efd2a4"];

export function HouseProp({ position = [0, 0, 0], rotation = 0, size = [1, 0.9, 1], wall = "#e8d9bf",
  roof = "#8e3b2c", lit = true, flat = false, band, bandRef }: {
  position?: [number, number, number]; rotation?: number; size?: [number, number, number]; wall?: string;
  roof?: string; lit?: boolean; flat?: boolean; band?: THREE.Color;
  bandRef?: React.Ref<THREE.MeshBasicMaterial>;
}) {
  const [w, h, d] = size;
  const floors = Math.max(1, Math.round(h / 0.75));
  const tex = useMemo(() => windowTexture(flat ? 3 : 2, floors, true), [flat, floors]);
  return (
    <group position={position} rotation-y={rotation}>
      <mesh position-y={h / 2} castShadow>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial color={wall} roughness={0.85} />
      </mesh>
      <mesh position-y={h / 2} scale={[w * 1.004, h, d * 1.004]} geometry={wallsGeometry}>
        <meshBasicMaterial map={tex} transparent alphaTest={0.4} toneMapped={false}
                           color={lit ? glow("#ffc978", 1.5) : new THREE.Color("#15181d")} />
      </mesh>
      {flat ? (
        <mesh position-y={h + 0.04}><boxGeometry args={[w * 1.05, 0.08, d * 1.05]} />
          <meshStandardMaterial color="#9a9286" roughness={0.9} /></mesh>
      ) : (
        <mesh position-y={h} scale={[w * 1.14, Math.min(0.75, w * 0.9), d * 1.1]} geometry={gableGeometry}>
          <meshStandardMaterial color={roof} roughness={0.75} />
        </mesh>
      )}
      {band && (
        <mesh position-y={h - 0.03}>
          <boxGeometry args={[w * 1.03, 0.05, d * 1.03]} />
          <meshBasicMaterial ref={bandRef} color={band} toneMapped={false} />
        </mesh>
      )}
      {/* the smart meter on the wall, next to the door */}
      <mesh position={[w * 0.32, 0.42, d / 2 + 0.03]}><boxGeometry args={[0.13, 0.18, 0.05]} />
        <meshStandardMaterial color="#f2f1ec" /></mesh>
    </group>
  );
}

// ---------------------------------------------------------------- pole-mounted distribution transformer
/** `detail={false}` drops the small parts (insulators, fins, bushings): invisible from the city camera,
 *  but each one is a separate draw call. 12 poles x 18 parts = 216 draw calls saved per frame. */
export function PoleTransformer({ position = [0, 0, 0], scale = 1, ringRef, label, detail = true }: {
  position?: [number, number, number]; scale?: number; ringRef?: React.Ref<THREE.Mesh>; label?: string; detail?: boolean;
}) {
  return (
    <group position={position} scale={scale}>
      {/* two concrete poles (Indian DP structure) */}
      {[-0.55, 0.55].map((x) => (
        <mesh key={x} position={[x, 2.6, 0]}><cylinderGeometry args={[0.07, 0.11, 5.2, 8]} />
          <meshStandardMaterial color="#8d9196" roughness={0.9} /></mesh>
      ))}
      {/* cross-arms + insulators */}
      <mesh position={[0, 4.95, 0]}><boxGeometry args={[1.9, 0.09, 0.09]} />
        <meshStandardMaterial color="#5b6168" metalness={0.5} roughness={0.5} /></mesh>
      {detail && [-0.7, 0, 0.7].map((x) => (
        <group key={x} position={[x, 5.12, 0]}>
          {[0, 0.07, 0.14].map((y) => (
            <mesh key={y} position-y={y}><cylinderGeometry args={[0.07, 0.07, 0.04, 10]} />
              <meshStandardMaterial color="#b9c3cc" roughness={0.3} /></mesh>
          ))}
        </group>
      ))}
      {/* platform + tank */}
      <mesh position={[0, 2.55, 0]}><boxGeometry args={[1.5, 0.08, 0.8]} />
        <meshStandardMaterial color="#4c5258" metalness={0.5} /></mesh>
      <group position={[0, 3.15, 0]}>
        <mesh><boxGeometry args={[0.95, 1.05, 0.62]} />
          <meshStandardMaterial color="#7f8a94" metalness={0.55} roughness={0.4} /></mesh>
        {/* cooling fins */}
        {detail && [-0.3, -0.15, 0, 0.15, 0.3].map((x) => (
          <mesh key={x} position={[x, -0.05, 0.36]}><boxGeometry args={[0.05, 0.8, 0.12]} />
            <meshStandardMaterial color="#6f7a84" metalness={0.55} roughness={0.4} /></mesh>
        ))}
        {/* bushings on top */}
        {detail && [-0.28, 0, 0.28].map((x) => (
          <mesh key={x} position={[x, 0.66, 0]}><cylinderGeometry args={[0.045, 0.06, 0.28, 8]} />
            <meshStandardMaterial color="#c9cfd6" roughness={0.3} /></mesh>
        ))}
        {/* status ring around the tank (coloured by the witness verdict) */}
        <mesh ref={ringRef} rotation-x={Math.PI / 2}>
          <torusGeometry args={[0.78, 0.035, 8, 48]} />
          <meshBasicMaterial color={glow("#5ce1ff", 1.4)} toneMapped={false} />
        </mesh>
      </group>
      {/* red danger board */}
      <mesh position={[0.55, 1.7, 0.12]}><boxGeometry args={[0.32, 0.26, 0.02]} />
        <meshStandardMaterial color="#c8302f" /></mesh>
      {detail && <mesh position={[0.55, 1.7, 0.135]}><planeGeometry args={[0.24, 0.07]} />
        <meshBasicMaterial color="#f4f1ea" /></mesh>}
      {label && (
        <Text font={FONT_MONO} fontSize={0.16} position={[0, 2.1, 0.45]} color="#d7e2ec" anchorX="center">
          {label}
        </Text>
      )}
    </group>
  );
}

// ---------------------------------------------------------------- ward gateway: lattice radio tower
export function GatewayTower({ position = [0, 0, 0], scale = 1, rings = true, ringMats, down = false, name }: {
  position?: [number, number, number]; scale?: number; rings?: boolean;
  ringMats?: React.MutableRefObject<THREE.MeshBasicMaterial[]>; down?: boolean; name?: string;
}) {
  const H = 9;
  const legs = useMemo(() => [0, 1, 2].map((i) => {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
    return { base: new THREE.Vector3(Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95),
             top: new THREE.Vector3(Math.cos(a) * 0.22, H, Math.sin(a) * 0.22) };
  }), []);
  const at = (leg: number, t: number) => legs[leg].base.clone().lerp(legs[leg].top, t);
  const levels = [0.12, 0.27, 0.42, 0.57, 0.72, 0.87];
  const beacon = useRef<THREE.MeshBasicMaterial>(null!);
  const led = useRef<THREE.MeshBasicMaterial>(null!);
  useFrame(({ clock }) => {
    const on = Math.sin(clock.elapsedTime * 3) > 0.3;
    beacon.current.color.copy(on ? glow("#ff3b3b", 3) : glow("#ff3b3b", 0.25));
    led.current.color.copy(down ? glow("#ff4d5e", on ? 2.5 : 0.3) : glow("#3ddc97", 2));
  });
  return (
    <group position={position} scale={scale}>
      {legs.map((l, i) => <Beam key={i} a={l.base} b={l.top} r={0.05} />)}
      {levels.map((t) => [0, 1, 2].map((i) => (
        <group key={`${t}-${i}`}>
          <Beam a={at(i, t)} b={at((i + 1) % 3, t)} r={0.022} />
          <Beam a={at(i, t)} b={at((i + 1) % 3, t + 0.15)} r={0.018} />
        </group>
      )))}
      {/* antenna panels + dish */}
      {[0, 1, 2].map((i) => {
        const a = (i / 3) * Math.PI * 2;
        return (
          <mesh key={i} position={[Math.cos(a) * 0.38, H - 0.4, Math.sin(a) * 0.38]} rotation-y={-a + Math.PI / 2}>
            <boxGeometry args={[0.22, 1.0, 0.07]} />
            <meshStandardMaterial color="#e6e9ec" roughness={0.5} />
          </mesh>
        );
      })}
      <mesh position={[0, H + 0.45, 0]}><cylinderGeometry args={[0.02, 0.02, 0.9, 6]} />
        <meshStandardMaterial color="#cfd5db" /></mesh>
      <mesh position={[0, H + 0.95, 0]}><sphereGeometry args={[0.09, 12, 12]} />
        <meshBasicMaterial ref={beacon} toneMapped={false} /></mesh>
      {/* equipment cabinet */}
      <group position={[1.35, 0, 0.6]}>
        <mesh position-y={0.85}><boxGeometry args={[1.0, 1.7, 0.7]} />
          <meshStandardMaterial color="#c3c9cf" metalness={0.3} roughness={0.5} /></mesh>
        <mesh position={[0, 0.85, 0.352]}><planeGeometry args={[0.02, 1.5]} />
          <meshBasicMaterial color="#6b737b" /></mesh>
        {[0.3, 0.4, 0.5].map((y) => (
          <mesh key={y} position={[-0.25, y, 0.353]}><planeGeometry args={[0.3, 0.03]} />
            <meshBasicMaterial color="#7d858d" /></mesh>
        ))}
        <mesh position={[0.3, 1.45, 0.353]}><circleGeometry args={[0.04, 12]} />
          <meshBasicMaterial ref={led} toneMapped={false} /></mesh>
      </group>
      {/* 7 rings = 7 checks */}
      {rings && Array.from({ length: 7 }, (_, i) => {
        const t = 0.2 + i * 0.1;
        const r = 0.95 + (0.22 - 0.95) * t + 0.45;
        return (
          <mesh key={i} position-y={t * H} rotation-x={Math.PI / 2}>
            <torusGeometry args={[r, 0.04, 8, 64]} />
            <meshBasicMaterial ref={(m) => { if (m && ringMats) ringMats.current[i] = m; }}
                               color={down ? new THREE.Color("#2a2f36") : glow("#5ce1ff", 0.6 + i * 0.08)} toneMapped={false} />
          </mesh>
        );
      })}
      {name && (
        <Text font={FONT_MONO} fontSize={0.34} position={[1.35, 2.05, 0.6]} color={down ? "#ff8a95" : "#bfefff"}
              anchorX="center">
          {down ? `${name} · OFFLINE` : name}
        </Text>
      )}
    </group>
  );
}

// ---------------------------------------------------------------- street lamp (single)
export function StreetLamp({ position = [0, 0, 0], rotation = 0, light = false }:
  { position?: [number, number, number]; rotation?: number; light?: boolean }) {
  return (
    <group position={position} rotation-y={rotation}>
      <mesh position-y={1.6}><cylinderGeometry args={[0.035, 0.05, 3.2, 8]} />
        <meshStandardMaterial color="#3d434a" metalness={0.6} roughness={0.4} /></mesh>
      <mesh position={[0.32, 3.15, 0]} rotation-z={Math.PI / 2}><cylinderGeometry args={[0.025, 0.025, 0.65, 6]} />
        <meshStandardMaterial color="#3d434a" metalness={0.6} /></mesh>
      <mesh position={[0.62, 3.08, 0]}><boxGeometry args={[0.3, 0.08, 0.16]} />
        <meshBasicMaterial color={glow("#ffd59a", 2.4)} toneMapped={false} /></mesh>
      {light && <pointLight position={[0.62, 2.9, 0]} intensity={6} distance={9} decay={1.6} color="#ffb877" />}
    </group>
  );
}

// ---------------------------------------------------------------- sky dome + stars + skyline
export function SkyDome({ top, mid, horizon, radius = 400 }: { top: string; mid: string; horizon: string; radius?: number }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(top) }, mid: { value: new THREE.Color(mid) },
                horizon: { value: new THREE.Color(horizon) } },
    vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; varying vec3 vP;
      void main(){ float h = clamp(vP.y, -0.2, 1.0);
        vec3 c = h < 0.12 ? mix(horizon, mid, smoothstep(-0.05, 0.12, h)) : mix(mid, top, smoothstep(0.12, 0.6, h));
        gl_FragColor = vec4(c, 1.0); }`,
  }), [top, mid, horizon]);
  return <mesh material={mat} renderOrder={-1}><sphereGeometry args={[radius, 32, 16]} /></mesh>;
}

export function Stars({ count = 700, radius = 300 }: { count?: number; radius?: number }) {
  const geo = useMemo(() => {
    const p: number[] = [];
    for (let i = 0; i < count; i++) {
      const u = Math.random() * Math.PI * 2, v = 0.18 + Math.random() * 0.8;
      p.push(Math.cos(u) * Math.cos(v * 1.4) * radius, Math.sin(v * 1.4) * radius, Math.sin(u) * Math.cos(v * 1.4) * radius);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    return g;
  }, [count, radius]);
  return (
    <points geometry={geo}>
      <pointsMaterial size={1.3} sizeAttenuation={false} color="#ffffff" transparent opacity={0.8} fog={false} />
    </points>
  );
}

/** A band of far-away towers with lit windows. Either along a line (story) or on a ring (city). */
export function Skyline({ count = 90, ring, line, color = "#121626", seed = 1, dim = 1 }: {
  count?: number; ring?: { radius: number }; line?: { x0: number; x1: number; z: number }; color?: string; seed?: number;
  dim?: number;
}) {
  const bodies = useRef<THREE.InstancedMesh>(null!);
  const wins = useRef<THREE.InstancedMesh>(null!);
  const tex = useMemo(() => windowTexture(6, 16), []);
  const spots = useMemo(() => {
    let s = seed * 9301;
    const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
    return Array.from({ length: count }, (_, i) => {
      const w = 2.5 + rnd() * 4, h = 5 + rnd() * rnd() * 26, d = 2.5 + rnd() * 3;
      let x = 0, z = 0;
      if (ring) {
        const a = (i / count) * Math.PI * 2 + rnd() * 0.04;
        const r = ring.radius + rnd() * 30;
        x = Math.cos(a) * r; z = Math.sin(a) * r;
      } else if (line) {
        x = line.x0 + (i / count) * (line.x1 - line.x0) + rnd() * 2;
        z = line.z - rnd() * 18;
      }
      return { x, z, w, h, d };
    });
  }, [count, ring, line, seed]);
  useLayoutEffect(() => {
    {
      const o = new THREE.Object3D();
      spots.forEach((p, i) => {
        o.position.set(p.x, p.h / 2, p.z);
        o.scale.set(p.w, p.h, p.d);
        o.updateMatrix();
        bodies.current.setMatrixAt(i, o.matrix);
        o.scale.set(p.w * 1.01, p.h, p.d * 1.01);
        o.updateMatrix();
        wins.current.setMatrixAt(i, o.matrix);
        wins.current.setColorAt(i, glow(i % 3 ? "#ffcf8a" : "#9fd8ff", (0.35 + (i % 5) * 0.1) * dim));
      });
      bodies.current.instanceMatrix.needsUpdate = true;
      wins.current.instanceMatrix.needsUpdate = true;
      if (wins.current.instanceColor) wins.current.instanceColor.needsUpdate = true;
    }
  }, [spots, dim]);
  return (
    <group>
      <instancedMesh ref={bodies} args={[undefined, undefined, count]} frustumCulled={false}>
        <boxGeometry />
        <meshStandardMaterial color={color} roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={wins} args={[wallsGeometry, undefined, count]} frustumCulled={false}>
        <meshBasicMaterial map={tex} transparent alphaTest={0.4} toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

// ---------------------------------------------------------------- adaptive pixel density
/** Starts at `max` (never above the screen's own density) and drops to 1 when frames get slow.
 *  It changes density through the store from INSIDE the canvas: passing a new `dpr` prop to
 *  <Canvas> re-configures the root and unhooks drei's scroll listener in Story. */
export const MAX_DPR = Math.min(1.25, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
export function AutoDpr({ max = MAX_DPR }: { max?: number }) {
  const setDpr = useThree((s) => s.setDpr);
  return <PerformanceMonitor onDecline={() => setDpr(1)} onIncline={() => setDpr(max)} flipflops={3} onFallback={() => setDpr(1)} />;
}
