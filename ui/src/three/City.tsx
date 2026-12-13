// The 3D night city of Bengaluru. Every glow means something:
//   windows       warm = power ON, dark = switched OFF by a command
//   LED band      on each roof edge = trust (cyan trusted, amber suspect, pulsing red quarantined)
//   moving dots   real messages from /live (cyan accepted, red rejected), house → pole → ward gateway
//   gateway rings 7 checks; ring 5 flashes red when a fake dies at the seal (v5 order); grey when the gateway is down
//   twin bars     transformer witness: energy SENT (blue) vs energy REPORTED (cyan), gap in red
//
// Performance: 180 buildings are drawn with INSTANCING (one draw call per layer, not per house).

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { CameraControls, Html, Line, Sparkles, Text } from "@react-three/drei";
import * as THREE from "three";
import { useStore } from "../store";
import type { Meter } from "../types";
import { arc, buildLayout, CONTROL, hash, packetPath, POLE_SCALE, POLE_TOP, sag, WARD_HALF, type Layout } from "./layout";
import { FONT_MONO, gableGeometry, GatewayTower, glow, PoleTransformer, SkyDome, Skyline, Stars, WALL_COLORS,
         wallsGeometry, windowTexture } from "./props";

const C = {
  trusted: glow("#5ce1ff", 1.15),
  critical: glow("#e9f4ff", 1.3),
  suspect: glow("#ffb547", 2.6),
  bad: glow("#ff4d5e", 3.2),
  off: new THREE.Color("#1a1f26"),
  thief: glow("#ff3df2", 2.4),
  packet: glow("#5ce1ff", 3.2),
  packetBad: glow("#ff4d5e", 4),
  sent: glow("#257de0", 1.8),
  reported: glow("#5ce1ff", 1.4),
  winOn: glow("#ffc46e", 1.35),
  winCool: glow("#dfe9ff", 1.15),
  winOff: new THREE.Color("#101318"),
  ringDown: new THREE.Color("#2a2f36"),
};

export function useLayout(): Layout | null {
  const wards = useStore((s) => s.wards);
  const transformers = useStore((s) => s.transformers);
  const ready = useStore((s) => s.ready);
  // layout depends only on the city's structure, which never changes during a run
  return useMemo(() => {
    if (!ready) return null;
    return buildLayout(wards, transformers, useStore.getState().meters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, wards]);
}

export function City() {
  const layout = useLayout();
  return (
    <group>
      <SkyDome top="#02040b" mid="#0a1130" horizon="#26305e" />
      <Stars count={900} />
      <Skyline ring={{ radius: 150 }} count={150} color="#0a0e1a" seed={7} dim={0.55} />
      {layout && (
        <>
          <Ground layout={layout} />
          <Lamps layout={layout} />
          <Wires layout={layout} />
          <Buildings layout={layout} />
          <Specials layout={layout} />
          <KeptOn layout={layout} />
          <Transformers layout={layout} />
          <Gateways layout={layout} />
          <ControlRoom />
          <Packets layout={layout} />
          <Labels layout={layout} />
          <TruthLayer layout={layout} />
          <CaseChips layout={layout} />
          <Selection layout={layout} />
          <CameraRig layout={layout} />
        </>
      )}
      <Sparkles count={160} scale={[160, 24, 160]} position={[0, 10, -5]} size={2} speed={0.15}
                opacity={0.25} color="#ffe2b8" />
    </group>
  );
}

// ---------------------------------------------------------------- ground, ward plots, roads
function Ground({ layout }: { layout: Layout }) {
  const roads = useRef<THREE.InstancedMesh>(null!);
  const dashes = useRef<THREE.InstancedMesh>(null!);
  const dashList = useMemo(() => {
    const out: { pos: THREE.Vector3; rot: number }[] = [];
    for (const r of layout.roads) {
      const d = r.b.clone().sub(r.a), len = d.length(), rot = Math.atan2(d.x, d.z);
      for (let s = 0.8; s < len - 0.5; s += 1.5) out.push({ pos: r.a.clone().addScaledVector(d, s / len), rot });
    }
    return out;
  }, [layout]);
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    layout.roads.forEach((r, i) => {
      const d = r.b.clone().sub(r.a);
      o.position.copy(r.a).lerp(r.b, 0.5).setY(0.01);
      o.rotation.set(-Math.PI / 2, 0, Math.atan2(d.x, d.z));
      o.scale.set(r.w, d.length() + r.w, 1);
      o.updateMatrix();
      roads.current.setMatrixAt(i, o.matrix);
    });
    roads.current.instanceMatrix.needsUpdate = true;
    dashList.forEach((p, i) => {
      o.position.copy(p.pos).setY(0.02);
      o.rotation.set(-Math.PI / 2, 0, p.rot);
      o.scale.set(0.07, 0.6, 1);
      o.updateMatrix();
      dashes.current.setMatrixAt(i, o.matrix);
    });
    dashes.current.instanceMatrix.needsUpdate = true;
  }, [layout, dashList]);
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position-y={-0.02}>
        <planeGeometry args={[700, 700]} />
        <meshStandardMaterial color="#0d1119" roughness={1} />
      </mesh>
      {Object.values(layout.ward).map((c, i) => (
        <mesh key={i} rotation-x={-Math.PI / 2} position={[c.x, 0, c.z]}>
          <planeGeometry args={[WARD_HALF.x * 2 + 1.5, WARD_HALF.z * 2 + 1.5]} />
          <meshStandardMaterial color="#1b2029" roughness={0.95} />
        </mesh>
      ))}
      <mesh rotation-x={-Math.PI / 2} position={[CONTROL.x, 0.005, CONTROL.z]}>
        <circleGeometry args={[7, 48]} />
        <meshStandardMaterial color="#1b2029" roughness={0.95} />
      </mesh>
      <instancedMesh ref={roads} args={[undefined, undefined, layout.roads.length]} frustumCulled={false}>
        <planeGeometry />
        <meshStandardMaterial color="#07090d" roughness={0.85} />
      </instancedMesh>
      <instancedMesh ref={dashes} args={[undefined, undefined, dashList.length]} frustumCulled={false}>
        <planeGeometry />
        <meshBasicMaterial color="#6d6553" />
      </instancedMesh>
    </group>
  );
}

// ---------------------------------------------------------------- street lamps (instanced) + warm pools of light
function Lamps({ layout }: { layout: Layout }) {
  const poles = useRef<THREE.InstancedMesh>(null!);
  const heads = useRef<THREE.InstancedMesh>(null!);
  const pools = useRef<THREE.InstancedMesh>(null!);
  const n = layout.lamps.length;
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    layout.lamps.forEach((l, i) => {
      o.rotation.set(0, 0, 0);
      o.position.copy(l.pos).setY(1.1);
      o.scale.set(1, 1, 1);
      o.updateMatrix();
      poles.current.setMatrixAt(i, o.matrix);
      const dir = new THREE.Vector3(Math.sin(l.rot), 0, Math.cos(l.rot));
      o.position.copy(l.pos).addScaledVector(dir, 0.35).setY(2.18);
      o.rotation.set(0, l.rot, 0);
      o.updateMatrix();
      heads.current.setMatrixAt(i, o.matrix);
      o.position.copy(l.pos).addScaledVector(dir, 0.5).setY(0.03);
      o.rotation.set(-Math.PI / 2, 0, 0);
      o.updateMatrix();
      pools.current.setMatrixAt(i, o.matrix);
    });
    [poles, heads, pools].forEach((r) => (r.current.instanceMatrix.needsUpdate = true));
  }, [layout]);
  return (
    <group>
      <instancedMesh ref={poles} args={[undefined, undefined, n]} frustumCulled={false}>
        <cylinderGeometry args={[0.025, 0.035, 2.2, 6]} />
        <meshStandardMaterial color="#3d434a" metalness={0.6} roughness={0.4} />
      </instancedMesh>
      <instancedMesh ref={heads} args={[undefined, undefined, n]} frustumCulled={false}>
        <boxGeometry args={[0.08, 0.06, 0.45]} />
        <meshBasicMaterial color={glow("#ffd59a", 2.6)} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={pools} args={[undefined, undefined, n]} frustumCulled={false}>
        <circleGeometry args={[1.1, 24]} />
        <meshBasicMaterial color="#ffb26b" transparent opacity={0.05} depthWrite={false} blending={THREE.AdditiveBlending} />
      </instancedMesh>
    </group>
  );
}

// ---------------------------------------------------------------- overhead cables: pole → every house it feeds
function Wires({ layout }: { layout: Layout }) {
  const meters = useStore.getState().meters;
  const gateways = useStore((s) => s.gateways);
  const local = useMemo(() => {
    const pts: number[] = [];
    for (const m of Object.values(meters)) {
      if (m.role !== "house") continue;
      const h = layout.house[m.id];
      const t = layout.transformer[m.transformer_id];
      if (!h || !t) continue;
      const p = sag(t.clone().setY(POLE_TOP - 0.05), h.pos.clone().setY(h.size.y * 0.92), 0.4, 6);
      for (let i = 0; i < p.length - 1; i++) pts.push(p[i].x, p[i].y, p[i].z, p[i + 1].x, p[i + 1].y, p[i + 1].z);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return g;
  }, [layout, meters]);

  // data uplinks: pole → its ward gateway, and gateway → control room
  const uplinks = useMemo(() => Object.entries(layout.transformer).map(([tid, t]) => ({
    ward: layout.wardOfTransformer[Number(tid)],
    pts: arc(t.clone().setY(POLE_TOP), layout.gateway[layout.wardOfTransformer[Number(tid)]].clone().setY(4.6), 7).getPoints(30),
  })), [layout]);
  const trunks = useMemo(() => Object.entries(layout.gateway).map(([w, g]) => ({
    ward: Number(w), pts: arc(g.clone().setY(7.4), CONTROL.clone().setY(3.2), 5).getPoints(30),
  })), [layout]);
  const isDown = (w: number) => gateways.some((g) => g.ward === w && !g.up);

  return (
    <group>
      <lineSegments geometry={local}>
        <lineBasicMaterial color="#56606c" transparent opacity={0.5} />
      </lineSegments>
      {uplinks.map((u, i) => (
        <Line key={i} points={u.pts} color={isDown(u.ward) ? "#5a2a33" : "#3fb8e0"} lineWidth={1}
              transparent opacity={isDown(u.ward) ? 0.35 : 0.22} dashed={isDown(u.ward)} dashSize={0.6} gapSize={0.5} />
      ))}
      {trunks.map((u) => (
        <Line key={u.ward} points={u.pts} color={isDown(u.ward) ? "#ff4d5e" : "#7fe6ff"} lineWidth={2}
              transparent opacity={isDown(u.ward) ? 0.45 : 0.55} dashed={isDown(u.ward)} dashSize={0.8} gapSize={0.6} />
      ))}
    </group>
  );
}

// ---------------------------------------------------------------- buildings (instanced layers)
const KIND_STYLE: Record<string, { cols: number; rows: number; door: boolean; roof: "gable" | "flat" }> = {
  house: { cols: 2, rows: 1, door: true, roof: "gable" },
  large_house: { cols: 3, rows: 2, door: true, roof: "gable" },
  flat: { cols: 3, rows: 4, door: true, roof: "flat" },
  shop: { cols: 2, rows: 1, door: true, roof: "flat" },
  hospital: { cols: 6, rows: 4, door: true, roof: "flat" },
  pump: { cols: 2, rows: 1, door: true, roof: "flat" },
};
const ROOF_TILES = ["#8e3b2c", "#a24c34", "#7b3328", "#94402e", "#5f6b76"];

function wallColor(m: Meter | undefined, id: number): THREE.Color {
  switch (m?.kind) {
    case "flat": return new THREE.Color(["#cfc7bb", "#d9cdb4", "#c2ccd3", "#dcd2c6"][id % 4]);
    case "shop": return new THREE.Color(["#e6d3ac", "#d9e0d0", "#ecd0bd"][id % 3]);
    case "hospital": return new THREE.Color("#f1f4f7");
    case "pump": return new THREE.Color("#a9b8c6");
    case "signal": return new THREE.Color("#2f343a");
    default: return new THREE.Color(WALL_COLORS[Math.floor(hash(id) * WALL_COLORS.length)]);
  }
}

function Buildings({ layout }: { layout: Layout }) {
  const meters = useStore.getState().meters;
  const ids = useMemo(() => Object.keys(layout.house).map(Number).sort((a, b) => a - b), [layout]);
  const byKind = useMemo(() => {
    const g: Record<string, number[]> = {};
    for (const id of ids) {
      const k = meters[id]?.kind ?? "house";
      if (KIND_STYLE[k]) (g[k] ??= []).push(id);
    }
    return g;
  }, [ids, meters]);
  const gables = useMemo(() => ids.filter((id) => KIND_STYLE[meters[id]?.kind ?? "house"]?.roof === "gable"), [ids, meters]);
  const flats = useMemo(() => ids.filter((id) => KIND_STYLE[meters[id]?.kind ?? ""]?.roof === "flat"), [ids, meters]);
  const shops = useMemo(() => ids.filter((id) => meters[id]?.kind === "shop"), [ids, meters]);

  const bodies = useRef<THREE.InstancedMesh>(null!);
  const bands = useRef<THREE.InstancedMesh>(null!);
  const roofG = useRef<THREE.InstancedMesh>(null!);
  const roofF = useRef<THREE.InstancedMesh>(null!);
  const awnings = useRef<THREE.InstancedMesh>(null!);
  const select = useStore((s) => s.select);
  const col = useMemo(() => new THREE.Color(), []);

  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    const place = (s: { pos: THREE.Vector3; rot: number }, y: number, sx: number, sy: number, sz: number) => {
      o.position.set(s.pos.x, y, s.pos.z);
      o.rotation.set(0, s.rot, 0);
      o.scale.set(sx, sy, sz);
      o.updateMatrix();
      return o.matrix;
    };
    ids.forEach((id, i) => {
      const s = layout.house[id];
      bodies.current.setMatrixAt(i, place(s, s.size.y / 2, s.size.x, s.size.y, s.size.z));
      bodies.current.setColorAt(i, wallColor(meters[id], id));
      bands.current.setMatrixAt(i, place(s, s.size.y - 0.03, s.size.x * 1.03, 0.06, s.size.z * 1.03));
    });
    gables.forEach((id, i) => {
      const s = layout.house[id];
      // ridge runs along the street: rotate the triangle's extrude axis to the building's width
      o.position.set(s.pos.x, s.size.y, s.pos.z);
      o.rotation.set(0, s.rot + Math.PI / 2, 0);
      o.scale.set(s.size.z * 1.12, Math.min(0.62, s.size.x * 0.55), s.size.x * 1.08);
      o.updateMatrix();
      roofG.current.setMatrixAt(i, o.matrix);
      roofG.current.setColorAt(i, new THREE.Color(ROOF_TILES[Math.floor(hash(id + 3) * ROOF_TILES.length)]));
    });
    flats.forEach((id, i) => {
      const s = layout.house[id];
      roofF.current.setMatrixAt(i, place(s, s.size.y + 0.04, s.size.x * 1.05, 0.08, s.size.z * 1.05));
    });
    shops.forEach((id, i) => {
      const s = layout.house[id];
      // awning sticks out over the pavement on the street side (local +z, rotated with the building)
      const dir = new THREE.Vector3(Math.sin(s.rot), 0, Math.cos(s.rot));
      o.position.copy(s.pos).addScaledVector(dir, s.size.z / 2 + 0.18).setY(0.52);
      o.rotation.set(0.45, s.rot, 0, "YXZ");
      o.scale.set(s.size.x * 0.92, 0.04, 0.42);
      o.updateMatrix();
      awnings.current.setMatrixAt(i, o.matrix);
      awnings.current.setColorAt(i, new THREE.Color(["#c8433a", "#2f7d5b", "#d08a2a"][id % 3]));
    });
    for (const m of [bodies, bands, roofG, roofF, awnings]) {
      m.current.instanceMatrix.needsUpdate = true;
      if (m.current.instanceColor) m.current.instanceColor.needsUpdate = true;
    }
  }, [ids, gables, flats, shops, layout, meters]);

  useFrame(({ clock }) => {
    const { meters, godView, selected } = useStore.getState();
    const t = clock.elapsedTime;
    ids.forEach((id, i) => {
      const m = meters[id];
      if (!m) return;
      if (!m.relay_on) col.copy(C.off);
      else if (m.status === "QUARANTINED") col.copy(C.bad).multiplyScalar(0.55 + 0.45 * Math.sin(t * 5 + id));
      else if (m.status === "SUSPECT") col.copy(C.suspect).multiplyScalar(0.75 + 0.25 * Math.sin(t * 3 + id));
      else if (m.critical) col.copy(C.critical);
      else col.copy(C.trusted);
      if (godView && (m.truth.hides ?? 0) > 0 && m.status !== "QUARANTINED") col.lerp(C.thief, 0.5 + 0.5 * Math.sin(t * 6));
      if (selected === id) col.multiplyScalar(1.8);
      bands.current.setColorAt(i, col);
    });
    if (bands.current.instanceColor) bands.current.instanceColor.needsUpdate = true;
  });

  const onClick = (e: { stopPropagation: () => void; instanceId?: number }) => {
    e.stopPropagation();
    if (e.instanceId !== undefined) select(ids[e.instanceId]);
  };

  return (
    <group>
      <instancedMesh ref={bodies} args={[undefined, undefined, ids.length]} onClick={onClick}
                     onPointerOver={() => (document.body.style.cursor = "pointer")}
                     onPointerOut={() => (document.body.style.cursor = "")}>
        <boxGeometry />
        <meshStandardMaterial roughness={0.85} />
      </instancedMesh>
      {Object.entries(byKind).map(([kind, list]) => (
        <WindowLayer key={kind} ids={list} layout={layout} {...KIND_STYLE[kind]} />
      ))}
      <instancedMesh ref={bands} args={[undefined, undefined, ids.length]}>
        <boxGeometry />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={roofG} args={[gableGeometry, undefined, Math.max(1, gables.length)]} count={gables.length}>
        <meshStandardMaterial roughness={0.75} />
      </instancedMesh>
      <instancedMesh ref={roofF} args={[undefined, undefined, Math.max(1, flats.length)]} count={flats.length}>
        <boxGeometry />
        <meshStandardMaterial color="#8a857c" roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={awnings} args={[undefined, undefined, Math.max(1, shops.length)]} count={shops.length}>
        <boxGeometry />
        <meshStandardMaterial roughness={0.7} />
      </instancedMesh>
    </group>
  );
}

/** Lit windows on the 4 walls of one kind of building. Warm when the power is ON, dark when OFF. */
function WindowLayer({ ids, layout, cols, rows, door }: { ids: number[]; layout: Layout; cols: number; rows: number; door: boolean }) {
  const mesh = useRef<THREE.InstancedMesh>(null!);
  const tex = useMemo(() => windowTexture(cols, rows, door), [cols, rows, door]);
  const col = useMemo(() => new THREE.Color(), []);
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    ids.forEach((id, i) => {
      const s = layout.house[id];
      o.position.set(s.pos.x, s.size.y / 2, s.pos.z);
      o.rotation.set(0, s.rot, 0);
      o.scale.set(s.size.x * 1.006, s.size.y, s.size.z * 1.006);
      o.updateMatrix();
      mesh.current.setMatrixAt(i, o.matrix);
    });
    mesh.current.instanceMatrix.needsUpdate = true;
  }, [ids, layout]);
  useFrame(() => {
    const { meters, selected } = useStore.getState();
    ids.forEach((id, i) => {
      const m = meters[id];
      if (!m?.relay_on) col.copy(C.winOff);
      else col.copy(hash(id + 11) > 0.78 ? C.winCool : C.winOn).multiplyScalar(0.8 + hash(id) * 0.4);
      if (selected === id && m?.relay_on) col.multiplyScalar(1.5);
      mesh.current.setColorAt(i, col);
    });
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[wallsGeometry, undefined, ids.length]}>
      <meshBasicMaterial map={tex} transparent alphaTest={0.4} toneMapped={false} />
    </instancedMesh>
  );
}

// ---------------------------------------------------------------- the 3 critical buildings get their own details
function Specials({ layout }: { layout: Layout }) {
  const meters = useStore.getState().meters;
  const list = Object.values(meters).filter((m) => m.role === "house" && (m.kind === "hospital" || m.kind === "signal" || m.kind === "pump"));
  return (
    <group>
      {list.map((m) => {
        const s = layout.house[m.id];
        if (!s) return null;
        return (
          <group key={m.id} position={[s.pos.x, 0, s.pos.z]} rotation-y={s.rot}>
            {m.kind === "hospital" && <HospitalBits size={s.size} />}
            {m.kind === "signal" && <SignalBits size={s.size} id={m.id} />}
            {m.kind === "pump" && <PumpBits size={s.size} />}
          </group>
        );
      })}
    </group>
  );
}

/** During a big blackout (national emergency) the critical buildings that stay ON get a glow and a label,
 *  so it's obvious at a glance: the city is dark, the hospital, signals and water pump are not. */
function KeptOn({ layout }: { layout: Layout }) {
  const gl = useThree((st) => st.gl);
  const layer = useMemo(() => ({ current: gl.domElement.parentNode as HTMLElement }), [gl]);
  const meters = useStore((s) => s.meters);
  const homes = Object.values(meters).filter((m) => m.role === "house");
  const off = homes.filter((m) => !m.relay_on).length;
  if (!homes.length || off < homes.length / 2) return null;
  const icon: Record<string, string> = { hospital: "🏥", signal: "🚦", pump: "💧" };
  return (
    <group>
      {homes.filter((m) => m.critical && m.relay_on).map((m) => {
        const s = layout.house[m.id];
        if (!s) return null;
        return (
          <group key={m.id}>
            <pointLight position={[s.pos.x, s.size.y + 1.5, s.pos.z]} intensity={18} distance={9} color="#fff1c9" />
            <Html position={[s.pos.x, s.size.y + 2.4, s.pos.z]} center portal={layer} zIndexRange={[5, 0]}
                  style={{ pointerEvents: "none" }}>
              <div className="kept-on mono">{icon[m.kind] ?? "⚡"} {m.name} · power ON</div>
            </Html>
          </group>
        );
      })}
    </group>
  );
}

function HospitalBits({ size }: { size: THREE.Vector3 }) {
  const cross = glow("#ff3b3b", 2.2);
  return (
    <group>
      {/* red cross on the roof and over the entrance */}
      <group position-y={size.y + 0.1}>
        <mesh><boxGeometry args={[0.9, 0.06, 0.28]} /><meshBasicMaterial color={cross} toneMapped={false} /></mesh>
        <mesh><boxGeometry args={[0.28, 0.06, 0.9]} /><meshBasicMaterial color={cross} toneMapped={false} /></mesh>
      </group>
      <group position={[0, size.y * 0.78, size.z / 2 + 0.02]}>
        <mesh><planeGeometry args={[0.5, 0.16]} /><meshBasicMaterial color={cross} toneMapped={false} /></mesh>
        <mesh><planeGeometry args={[0.16, 0.5]} /><meshBasicMaterial color={cross} toneMapped={false} /></mesh>
      </group>
      <mesh position={[0, 0.35, size.z / 2 + 0.25]}><boxGeometry args={[1.0, 0.06, 0.5]} />
        <meshStandardMaterial color="#d9dee3" /></mesh>
    </group>
  );
}

function SignalBits({ size, id }: { size: THREE.Vector3; id: number }) {
  const lamps = useRef<THREE.MeshBasicMaterial[]>([]);
  useFrame(({ clock }) => {
    const phase = Math.floor((clock.elapsedTime + id) / 2.5) % 3;     // red → green → amber
    const on = ["#ff3b3b", "#ffb547", "#3ddc97"];
    const which = [0, 2, 1][phase];
    lamps.current.forEach((m, i) => m?.color.copy(i === which ? glow(on[i], 3) : glow(on[i], 0.12)));
  });
  return (
    <group position={[0, size.y - 0.55, size.z / 2 + 0.05]}>
      <mesh><boxGeometry args={[0.32, 0.9, 0.12]} /><meshStandardMaterial color="#15181c" /></mesh>
      {[0, 1, 2].map((i) => (
        <mesh key={i} position={[0, 0.27 - i * 0.27, 0.065]}>
          <circleGeometry args={[0.09, 16]} />
          <meshBasicMaterial ref={(m) => { if (m) lamps.current[i] = m; }} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function PumpBits({ size }: { size: THREE.Vector3 }) {
  return (
    <group>
      <mesh position={[size.x / 2 + 0.55, 1.1, 0]}><cylinderGeometry args={[0.5, 0.5, 2.2, 20]} />
        <meshStandardMaterial color="#7f9bb3" metalness={0.4} roughness={0.5} /></mesh>
      <mesh position={[size.x / 2 + 0.55, 2.25, 0]}><coneGeometry args={[0.55, 0.3, 20]} />
        <meshStandardMaterial color="#6a8399" metalness={0.4} /></mesh>
      <mesh position={[size.x / 2 + 0.1, 0.5, 0]} rotation-z={Math.PI / 2}><cylinderGeometry args={[0.08, 0.08, 0.9, 8]} />
        <meshStandardMaterial color="#4f6a80" metalness={0.6} /></mesh>
    </group>
  );
}

// ---------------------------------------------------------------- transformers on poles + witness bars
function Transformers({ layout }: { layout: Layout }) {
  const ids = Object.keys(layout.transformer).map(Number);
  return <group>{ids.map((id) => <TransformerNode key={id} id={id} pos={layout.transformer[id]} />)}</group>;
}

function TransformerNode({ id, pos }: { id: number; pos: THREE.Vector3 }) {
  const report = useStore((s) => s.transformers[id]?.last_hour);
  const meter = useStore((s) => s.meters[id]);
  const select = useStore((s) => s.select);
  const ring = useRef<THREE.Mesh>(null!);

  const sent = report?.sent_kwh ?? 0;
  const reported = report?.houses_kwh ?? 0;
  const excess = Math.max(0, report?.excess_kwh ?? 0);
  const k = 0.22;
  const hs = Math.min(5, sent * k);
  const hr = Math.min(5, reported * k);
  const he = Math.min(3, excess * k * 2.5);
  const status = report?.status ?? "WAITING";
  const alarm = status === "THEFT" || status === "MIXED" || meter?.status === "UNMETERED_LOAD";
  const hookish = status === "UNMETERED";

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    ring.current.rotation.z = t * 0.6;
    const m = ring.current.material as THREE.MeshBasicMaterial;
    // UNCERTAIN = "not judged this hour" (e.g. most of the street switched off): the line is still live, so keep it lit
    const c = alarm ? C.bad : hookish ? C.suspect : C.trusted;
    m.color.copy(c).multiplyScalar(alarm ? 0.6 + 0.6 * Math.abs(Math.sin(t * 4)) : 1.3);
  });

  return (
    <group position={pos}>
      <group rotation-y={Math.PI / 2} onClick={(e) => { e.stopPropagation(); select(id); }}
             onPointerOver={() => (document.body.style.cursor = "pointer")}
             onPointerOut={() => (document.body.style.cursor = "")}>
        <PoleTransformer scale={POLE_SCALE} ringRef={ring} detail={false} />
      </group>
      {/* witness: sent vs reported, standing on the pavement next to the pole */}
      <group position={[0, 0, 1.35]}>
        <mesh position={[-0.18, hs / 2, 0]}>
          <boxGeometry args={[0.24, Math.max(hs, 0.01), 0.24]} />
          <meshBasicMaterial color={C.sent} toneMapped={false} transparent opacity={0.9} />
        </mesh>
        <mesh position={[0.18, hr / 2, 0]}>
          <boxGeometry args={[0.24, Math.max(hr, 0.01), 0.24]} />
          <meshBasicMaterial color={C.reported} toneMapped={false} transparent opacity={0.9} />
        </mesh>
        {he > 0.05 && (
          <mesh position={[0.18, hr + he / 2, 0]}>
            <boxGeometry args={[0.26, he, 0.26]} />
            <meshBasicMaterial color={C.bad} toneMapped={false} transparent opacity={0.85} />
          </mesh>
        )}
      </group>
    </group>
  );
}

// ---------------------------------------------------------------- the 3 ward gateways
const GW_SCALE = 0.85;

function Gateways({ layout }: { layout: Layout }) {
  const wards = useStore((s) => s.wards);
  return <group>{wards.map((w) => <WardGateway key={w.id} ward={w.id} pos={layout.gateway[w.id]} />)}</group>;
}

function WardGateway({ ward, pos }: { ward: number; pos: THREE.Vector3 }) {
  const mats = useRef<THREE.MeshBasicMaterial[]>([]);
  const down = useStore((s) => s.gateways.find((g) => g.ward === ward)?.up === false);
  useFrame(() => {
    const { pulses, meters } = useStore.getState();
    const now = performance.now();
    // a rejected message from THIS ward is arriving: flash ring 5 (the seal check, v5 order)
    const hot = !down && pulses.some((p) => !p.ok && meters[p.device]?.ward === ward && now - p.born > 1200 && now - p.born < 2200);
    mats.current.forEach((m, i) => {
      if (!m) return;
      if (down) m.color.copy(C.ringDown);
      else m.color.copy(hot && i === 4 ? C.bad : C.packet).multiplyScalar(hot && i === 4 ? 1 : 0.3 + 0.06 * i);
    });
  });
  // face the cabinet toward the city centre
  const rot = Math.atan2(-pos.x, -pos.z) - Math.PI / 4;
  return (
    <group position={pos} rotation-y={rot}>
      <mesh rotation-x={-Math.PI / 2} position-y={0.02}>
        <circleGeometry args={[2.4, 40]} />
        <meshStandardMaterial color="#232a35" roughness={0.9} />
      </mesh>
      <GatewayTower scale={GW_SCALE} ringMats={mats} down={down} />
      <pointLight position={[0, 6, 0]} intensity={down ? 4 : 14} distance={16} color={down ? "#ff4d5e" : "#5ce1ff"} />
    </group>
  );
}

// ---------------------------------------------------------------- the control room at the centre
function ControlRoom() {
  const tex = useMemo(() => windowTexture(12, 2), []);
  const dish = useRef<THREE.Group>(null!);
  useFrame(({ clock }) => { dish.current.rotation.y = Math.sin(clock.elapsedTime * 0.3) * 0.6; });
  return (
    <group position={CONTROL}>
      <mesh position-y={1.3}><boxGeometry args={[7, 2.6, 4.4]} />
        <meshStandardMaterial color="#1a2433" metalness={0.5} roughness={0.35} /></mesh>
      <mesh position-y={1.3} scale={[7.02, 2.6, 4.42]} geometry={wallsGeometry}>
        <meshBasicMaterial map={tex} transparent alphaTest={0.4} toneMapped={false} color={glow("#7fe6ff", 1.3)} />
      </mesh>
      <mesh position-y={2.66}><boxGeometry args={[7.2, 0.12, 4.6]} />
        <meshStandardMaterial color="#2c3646" metalness={0.5} /></mesh>
      <mesh position-y={2.62}><boxGeometry args={[7.25, 0.04, 4.65]} />
        <meshBasicMaterial color={glow("#5ce1ff", 1.6)} toneMapped={false} /></mesh>
      <group ref={dish} position={[2, 2.72, 0.6]}>
        <mesh position-y={0.3}><cylinderGeometry args={[0.05, 0.08, 0.6, 8]} />
          <meshStandardMaterial color="#9aa3ad" /></mesh>
        <mesh position={[0, 0.75, 0.1]} rotation-x={-0.9}><sphereGeometry args={[0.55, 24, 12, 0, Math.PI * 2, 0, 0.9]} />
          <meshStandardMaterial color="#e6e9ec" side={THREE.DoubleSide} /></mesh>
      </group>
      <mesh position={[-2.2, 3.6, -0.8]}><cylinderGeometry args={[0.03, 0.03, 1.8, 6]} />
        <meshStandardMaterial color="#cfd5db" /></mesh>
      <Text font={FONT_MONO} fontSize={0.42} position={[0, 1.95, 2.24]} color="#bff3ff" anchorX="center">CONTROL ROOM</Text>
      <pointLight position={[0, 4, 3]} intensity={10} distance={14} color="#5ce1ff" />
    </group>
  );
}

// ---------------------------------------------------------------- messages in flight
const PACKET_SECONDS = 1.9;
const POOL = 300;

function Packets({ layout }: { layout: Layout }) {
  const mesh = useRef<THREE.InstancedMesh>(null!);
  const tmp = useMemo(() => new THREE.Object3D(), []);
  const cache = useMemo(() => new Map<number, THREE.CurvePath<THREE.Vector3> | null>(), []);
  const pathFor = (m: Meter) => {
    if (!cache.has(m.id)) cache.set(m.id, packetPath(layout, m));
    return cache.get(m.id)!;
  };

  useFrame(() => {
    const { pulses, meters } = useStore.getState();
    const now = performance.now();
    let n = 0;
    for (const p of pulses) {
      if (n >= POOL) break;
      // stagger: spread a tick's messages over half a second so they flow, not blink
      const age = (now - p.born - (p.id % 17) * 30) / 1000;
      if (age < 0 || age > PACKET_SECONDS) continue;
      const m = meters[p.device];
      if (!m) continue;
      const path = pathFor(m);
      if (!path) continue;
      const u = Math.min(1, age / PACKET_SECONDS);
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;   // ease in-out
      path.getPointAt(Math.min(0.999, e), tmp.position);
      tmp.scale.setScalar(p.ok ? 0.12 : 0.15 + (u > 0.85 ? (u - 0.85) * 3 : 0));
      tmp.updateMatrix();
      mesh.current.setMatrixAt(n, tmp.matrix);
      mesh.current.setColorAt(n, p.ok ? C.packet : C.packetBad);
      n++;
    }
    mesh.current.count = n;
    mesh.current.instanceMatrix.needsUpdate = true;
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, POOL]} frustumCulled={false}>
      <sphereGeometry args={[1, 10, 10]} />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  );
}

// ---------------------------------------------------------------- labels
function Labels({ layout }: { layout: Layout }) {
  // a FIXED mount point for every label. Without it the first label is mounted before the event
  // system connects, gets re-mounted into the same element, and the old copy's late unmount wipes it.
  const gl = useThree((st) => st.gl);
  const layer = useMemo(() => ({ current: gl.domElement.parentNode as HTMLElement }), [gl]);
  const wards = useStore((s) => s.wards);
  const transformers = useStore((s) => s.transformers);
  const gateways = useStore((s) => s.gateways);
  return (
    <group>
      {wards.map((w) => {
        const c = layout.ward[w.id];
        const g = gateways.find((x) => x.ward === w.id);
        return (
          <group key={w.id}>
            <Html position={[c.x, 9, c.z]} center portal={layer} zIndexRange={[4, 0]} style={{ pointerEvents: "none" }}>
              <div className="ward-label">
                <span className="label">Ward {w.id}</span>
                <span className="display">{w.name}</span>
              </div>
            </Html>
            <Html position={layout.gateway[w.id].clone().setY(10.6)} center portal={layer} zIndexRange={[4, 0]}
                  style={{ pointerEvents: "none" }}>
              <div className={`gw-label ${g && !g.up ? "down" : ""}`}>
                <span className="label">{w.name} gateway</span>
                <span className="mono">{g && !g.up ? "Offline: ward blind" : "7 checks on every message"}</span>
              </div>
            </Html>
          </group>
        );
      })}
      {Object.values(transformers).map((t) => (
        <Html key={t.id} position={layout.transformer[t.id].clone().setY(POLE_TOP + 1.1)} center portal={layer}
              zIndexRange={[4, 0]} style={{ pointerEvents: "none" }}>
          <div className="tf-label mono">{t.label}</div>
        </Html>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------- selection ring
function Selection({ layout }: { layout: Layout }) {
  const selected = useStore((s) => s.selected);
  const ref = useRef<THREE.Mesh>(null!);
  useFrame(({ clock }) => {
    if (ref.current) ref.current.scale.setScalar(1 + 0.08 * Math.sin(clock.elapsedTime * 4));
  });
  if (selected === null) return null;
  const spot = layout.house[selected];
  const pos = spot?.pos ?? layout.transformer[selected];
  if (!pos) return null;
  const r = spot ? Math.max(spot.size.x, spot.size.z) * 0.8 + 0.2 : 1.3;
  return (
    <mesh ref={ref} position={[pos.x, 0.05, pos.z]} rotation-x={-Math.PI / 2}>
      <ringGeometry args={[r, r + 0.16, 48]} />
      <meshBasicMaterial color={glow("#ffffff", 2)} toneMapped={false} transparent opacity={0.9} />
    </mesh>
  );
}

// ---------------------------------------------------------------- camera
export const OVERVIEW: [number, number, number, number, number, number] = [0, 138, 50, 0, 0, -5];

function CameraRig({ layout }: { layout: Layout }) {
  const ref = useRef<CameraControls>(null!);
  const focus = useStore((s) => s.focus);
  const { camera } = useThree();

  useEffect(() => {
    camera.position.set(0, 140, 170);
    ref.current?.setLookAt(...OVERVIEW, true);
    const back = () => ref.current?.setLookAt(...OVERVIEW, true);
    window.addEventListener("ss:overview", back);
    return () => window.removeEventListener("ss:overview", back);
  }, [camera]);

  // dev only: lets the test browser frame screenshots (stripped from the production build)
  useEffect(() => { if (import.meta.env.DEV) (window as unknown as { __ssCam?: CameraControls }).__ssCam = ref.current; }, []);

  useEffect(() => {
    if (!focus || !ref.current) return;
    const p = layout.house[focus.id]?.pos ?? layout.transformer[focus.id];
    if (!p) return;
    ref.current.setLookAt(p.x + 8, 11, p.z + 14, p.x, 1, p.z, true);
  }, [focus, layout]);

  return <CameraControls ref={ref} makeDefault minDistance={5} maxDistance={220} maxPolarAngle={Math.PI / 2.15}
                         smoothTime={0.6} />;
}

// ---------------------------------------------------------------- "Show the truth" (audience only)
// The guard can't see who is lying. The audience can: a red beam over every rigged meter,
// a red marker on a pole with an illegal hook, an icon on every opened meter cover.
function TruthLayer({ layout }: { layout: Layout }) {
  const god = useStore((s) => s.godView);
  const meters = useStore((s) => s.meters);
  const gl = useThree((st) => st.gl);
  const layer = useMemo(() => ({ current: gl.domElement.parentNode as HTMLElement }), [gl]);
  if (!god) return null;
  const all = Object.values(meters);
  const rigged = all.filter((m) => m.role === "house" && (m.truth.hides ?? 0) > 0 && layout.house[m.id]);
  const hooks = all.filter((m) => m.role === "transformer" && (m.truth.hook_kw ?? 0) > 0 && layout.transformer[m.id]);
  const covers = all.filter((m) => m.truth.cover_open);
  const byPole: Record<number, Meter[]> = {};
  for (const m of rigged) (byPole[m.transformer_id] ??= []).push(m);
  return (
    <group>
      {rigged.map((m) => {
        const s = layout.house[m.id];
        return (
          <group key={`r${m.id}`} position={[s.pos.x, 0, s.pos.z]}>
            <TruthBeam height={s.size.y + 7} />
          </group>
        );
      })}
      {Object.entries(byPole).map(([tid, list]) => {
        const p = layout.transformer[Number(tid)];
        if (!p) return null;
        const pcts = [...new Set(list.map((m) => Math.round((m.truth.hides ?? 0) * 100)))].join("/");
        return (
          <Html key={`t${tid}`} position={[p.x, POLE_TOP + 8.5, p.z]} center portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }}>
            <div className="truth-label">
              {list.length === 1 ? `${list[0].label} rigged` : `${list.length} rigged meters`} · hide {pcts}% of usage
            </div>
          </Html>
        );
      })}
      {hooks.map((m) => {
        const p = layout.transformer[m.id];
        return (
          <group key={`h${m.id}`} position={[p.x, 0, p.z]}>
            <TruthBeam height={POLE_TOP + 6} />
            <mesh position={[0.5, POLE_TOP - 0.4, 0]}>
              <torusGeometry args={[0.32, 0.07, 8, 20]} />
              <meshBasicMaterial color={C.thief} toneMapped={false} />
            </mesh>
            <Html position={[0, POLE_TOP + 6.6, 0]} center portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }}>
              <div className="truth-label">Illegal hook on {m.label}: {m.truth.hook_kw} kW, no meter</div>
            </Html>
          </group>
        );
      })}
      {covers.map((m) => {
        const pos = m.role === "house" ? layout.house[m.id]?.pos : layout.transformer[m.id];
        const h = m.role === "house" ? (layout.house[m.id]?.size.y ?? 1) + 1.4 : POLE_TOP + 1.8;
        if (!pos) return null;
        return (
          <Html key={`c${m.id}`} position={[pos.x, h, pos.z]} center portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }}>
            <div className="truth-label">🔓 {m.label}: cover opened, key wiped</div>
          </Html>
        );
      })}
    </group>
  );
}

function TruthBeam({ height }: { height: number }) {
  const ref = useRef<THREE.Mesh>(null!);
  useFrame(({ clock }) => {
    const m = ref.current.material as THREE.MeshBasicMaterial;
    m.opacity = 0.28 + 0.18 * Math.sin(clock.elapsedTime * 4);
  });
  return (
    <mesh ref={ref} position={[0, height / 2, 0]}>
      <cylinderGeometry args={[0.07, 0.24, height, 10, 1, true]} />
      <meshBasicMaterial color={C.thief} transparent opacity={0.5} toneMapped={false} depthWrite={false} side={THREE.DoubleSide} />
    </mesh>
  );
}

/** Product view: homes that need an inspector or are quarantined carry a chip on the map. */
function CaseChips({ layout }: { layout: Layout }) {
  const meters = useStore((s) => s.meters);
  const select = useStore((s) => s.select);
  const gl = useThree((st) => st.gl);
  const layer = useMemo(() => ({ current: gl.domElement.parentNode as HTMLElement }), [gl]);
  const flagged = Object.values(meters).filter((m) => m.role === "house" && (m.status === "SUSPECT" || m.status === "QUARANTINED") && layout.house[m.id]);
  return (
    <group>
      {flagged.slice(0, 24).map((m) => {
        const s = layout.house[m.id];
        return (
          <Html key={m.id} position={[s.pos.x, s.size.y + 1.0, s.pos.z]} center portal={layer} zIndexRange={[5, 0]}>
            <button className={`case-chip ${m.status === "QUARANTINED" ? "bad" : "warn"}`} onClick={() => select(m.id)}>
              {m.status === "QUARANTINED" ? "⛔ Quarantined" : "⚑ Inspector needed"}
            </button>
          </Html>
        );
      })}
    </group>
  );
}
