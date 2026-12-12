// Where everything sits in the 3D city. Pure maths, no React.
//
//                 Ward 1 · Jayanagar
//                 ┌──────────────────┐
//                 │ street ═══ street │   each street = one transformer + its 15 buildings,
//                 │ street ═══ street │   two rows facing each other, pole at the street end
//                 └────────┬─────────┘
//                          ▲ ward gateway tower (7 rings = 7 checks)
//                          │ avenue
//                   ◉ control room (centre)
//                 ╱                  ╲
//     Ward 2 · Koramangala      Ward 3 · Indiranagar
//
// One gateway per ward: if one dies, only its own ward goes quiet (partitioning, like DB sharding).

import * as THREE from "three";
import type { Meter, Transformer, Ward } from "../types";

/** The control room sits at the centre; the 3 wards form a compact triangle around it
 *  (tight enough to fit between the two side panels on a 16:9 screen). */
export const CONTROL = new THREE.Vector3(0, 0, -4);
const WARD_POS = [new THREE.Vector3(0, 0, -36), new THREE.Vector3(-23, 0, 17), new THREE.Vector3(23, 0, 17)];
const GATEWAY_GAP = 5.5;                // ward edge → its gateway tower
const CLUSTER_X = 9.5;                  // street centre offsets inside a ward (2 × 2 streets)
const CLUSTER_Z = 5.5;
const STREET_HALF = 0.9;                // half the road width
const SIDEWALK = 0.35;
const GAP = 0.35;                       // gap between neighbouring buildings
export const WARD_HALF = { x: 18, z: 10.5 };
export const POLE_SCALE = 0.6;
export const POLE_TOP = 5.1 * POLE_SCALE;

export interface Spot { pos: THREE.Vector3; size: THREE.Vector3; rot: number }
export interface Road { a: THREE.Vector3; b: THREE.Vector3; w: number }

/** Building size by kind: width (along the street), height, depth. */
export function sizeFor(kind: string, id: number): THREE.Vector3 {
  const j = 0.85 + hash(id) * 0.3;                       // small per-building variety
  switch (kind) {
    case "flat": return new THREE.Vector3(1.0, 2.3 * j + 0.5, 1.0);
    case "house": return new THREE.Vector3(1.05, 0.85 * j, 1.0);
    case "large_house": return new THREE.Vector3(1.4, 1.3 * j, 1.15);
    case "shop": return new THREE.Vector3(1.3, 0.8 * j, 1.0);
    case "hospital": return new THREE.Vector3(2.6, 2.6, 1.9);
    case "signal": return new THREE.Vector3(0.6, 2.4, 0.6);
    case "pump": return new THREE.Vector3(1.8, 1.0, 1.5);
    default: return new THREE.Vector3(1, 1, 1);
  }
}

export function wardCenter(index: number, count: number): THREE.Vector3 {
  if (count === 3) return WARD_POS[index].clone();
  const a = Math.PI / 2 + (index / count) * Math.PI * 2;
  return new THREE.Vector3(Math.cos(a) * 40, 0, -Math.sin(a) * 40);
}

export interface Layout {
  transformer: Record<number, THREE.Vector3>;   // pole position
  house: Record<number, Spot>;
  ward: Record<number, THREE.Vector3>;
  gateway: Record<number, THREE.Vector3>;        // one tower per ward, keyed by ward id
  wardOfTransformer: Record<number, number>;
  roads: Road[];
  lamps: { pos: THREE.Vector3; rot: number }[];
}

export function buildLayout(wards: Ward[], transformers: Record<number, Transformer>,
                            meters: Record<number, Meter>): Layout {
  const out: Layout = { transformer: {}, house: {}, ward: {}, gateway: {}, wardOfTransformer: {}, roads: [], lamps: [] };
  const V = (x: number, z: number) => new THREE.Vector3(x, 0, z);

  wards.forEach((w, wi) => {
    const c = wardCenter(wi, wards.length);
    out.ward[w.id] = c;
    // the gateway stands in front of the ward (on the side facing the control room)
    const front = c.z < CONTROL.z ? 1 : -1;
    const edge = c.clone().add(V(0, front * WARD_HALF.z));
    out.gateway[w.id] = edge.clone().add(V(0, front * GATEWAY_GAP));

    // ward roads: perimeter, a main road through the middle, a cross street, the avenue to the centre
    const { x: hx, z: hz } = WARD_HALF;
    const corners = [V(-hx, -hz), V(hx, -hz), V(hx, hz), V(-hx, hz)].map((p) => p.add(c));
    corners.forEach((p, i) => out.roads.push({ a: p, b: corners[(i + 1) % 4], w: 1.5 }));
    out.roads.push({ a: c.clone().add(V(-hx, 0)), b: c.clone().add(V(hx, 0)), w: 1.3 });
    out.roads.push({ a: c.clone().add(V(0, -hz)), b: c.clone().add(V(0, hz)), w: 1.8 });
    out.roads.push({ a: edge, b: out.gateway[w.id], w: 2.2 });
    out.roads.push({ a: out.gateway[w.id], b: CONTROL.clone().add(out.gateway[w.id].clone().sub(CONTROL).normalize().multiplyScalar(4)), w: 2.2 });

    const offsets = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    w.transformers.forEach((tid, ti) => {
      const [ox, oz] = offsets[ti % 4];
      const street = c.clone().add(V(ox * CLUSTER_X, oz * CLUSTER_Z));
      out.wardOfTransformer[tid] = w.id;
      out.roads.push({ a: street.clone().add(V(-7.6, 0)), b: street.clone().add(V(7.6, 0)), w: STREET_HALF * 2 });
      // the pole stands at the street's inner end, next to the ward's cross street
      out.transformer[tid] = street.clone().add(V(-ox * 7.15, 0));

      // two rows facing each other across the street
      const ids = transformers[tid]?.house_ids ?? [];
      const half = Math.ceil(ids.length / 2);
      [ids.slice(0, half), ids.slice(half)].forEach((row, side) => {
        const sizes = row.map((hid) => sizeFor(meters[hid]?.kind ?? "house", hid));
        const total = sizes.reduce((a, s) => a + s.x, 0) + GAP * (row.length - 1);
        let x = -total / 2;
        const sign = side === 0 ? -1 : 1;
        row.forEach((hid, i) => {
          const s = sizes[i];
          const z = sign * (STREET_HALF + SIDEWALK + s.z / 2);
          out.house[hid] = { pos: street.clone().add(V(x + s.x / 2, z)), size: s, rot: side === 0 ? 0 : Math.PI };
          x += s.x + GAP;
        });
      });
      // street lamps on alternating sides
      for (let k = -2; k <= 2; k++) {
        const side = k % 2 === 0 ? 1 : -1;
        out.lamps.push({ pos: street.clone().add(V(k * 3.2, side * (STREET_HALF + 0.12))), rot: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
      }
    });
  });
  return out;
}

/** Path a message takes: house roof → its transformer's pole → arc to its WARD's gateway tower. */
export function packetPath(layout: Layout, meter: Meter): THREE.CurvePath<THREE.Vector3> | null {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const tid = meter.role === "transformer" ? meter.id : meter.transformer_id;
  const pole = layout.transformer[tid];
  const ward = layout.wardOfTransformer[tid];
  const gwp = layout.gateway[ward];
  if (!pole || !gwp) return null;
  const top = pole.clone().setY(POLE_TOP);
  const gw = gwp.clone().setY(4.6);
  if (meter.role === "house") {
    const spot = layout.house[meter.id];
    if (!spot) return null;
    path.add(new THREE.LineCurve3(spot.pos.clone().setY(spot.size.y + 0.15), top));
  }
  path.add(arc(top, gw, 7));
  return path;
}

export function arc(a: THREE.Vector3, b: THREE.Vector3, lift: number): THREE.QuadraticBezierCurve3 {
  const mid = a.clone().lerp(b, 0.5);
  mid.y += lift;
  return new THREE.QuadraticBezierCurve3(a, mid, b);
}

/** A hanging cable between two points (catenary-ish: a quadratic that dips in the middle). */
export function sag(a: THREE.Vector3, b: THREE.Vector3, dip = 0.35, n = 8): THREE.Vector3[] {
  const mid = a.clone().lerp(b, 0.5);
  mid.y -= dip;
  return new THREE.QuadraticBezierCurve3(a, mid, b).getPoints(n);
}

export function hash(n: number): number {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}
