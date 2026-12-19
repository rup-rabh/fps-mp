/**
 * Pure-math hitscan (ray vs AABB slab test). No Three.js, so a server can
 * re-run the exact same ray to validate hits in v2.
 */
import type { MapBox, Vec3 } from './mapData';

export type HitPart = 'head' | 'body';

export interface HitTarget {
  id: string;
  part: HitPart;
  min: Vec3;
  max: Vec3;
}

export interface RayHit {
  t: number;
  point: Vec3;
  normal: Vec3;
  target?: HitTarget; // undefined = hit world geometry
}

/** Returns entry distance and the axis of the entered face, or null. */
export function rayBox(o: Vec3, d: Vec3, min: Vec3, max: Vec3): { t: number; axis: number } | null {
  let tNear = -Infinity;
  let tFar = Infinity;
  let axis = 0;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      if (o[i] < min[i] || o[i] > max[i]) return null;
      continue;
    }
    const inv = 1 / d[i];
    let t1 = (min[i] - o[i]) * inv;
    let t2 = (max[i] - o[i]) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tNear) { tNear = t1; axis = i; }
    if (t2 < tFar) tFar = t2;
    if (tNear > tFar || tFar < 0) return null;
  }
  return tNear >= 0 ? { t: tNear, axis } : null; // origin inside box → ignore
}

/** Nearest hit among world boxes and target hitboxes, within maxDist. */
export function castRay(
  o: Vec3,
  d: Vec3,
  maxDist: number,
  world: readonly MapBox[],
  targets: readonly HitTarget[],
): RayHit | null {
  let best = maxDist;
  let axis = -1;
  let target: HitTarget | undefined;

  for (const b of world) {
    const h = rayBox(o, d, b.min, b.max);
    if (h && h.t < best) { best = h.t; axis = h.axis; target = undefined; }
  }
  for (const tg of targets) {
    const h = rayBox(o, d, tg.min, tg.max);
    if (h && h.t < best) { best = h.t; axis = h.axis; target = tg; }
  }
  if (axis < 0) return null;

  const point: Vec3 = [o[0] + d[0] * best, o[1] + d[1] * best, o[2] + d[2] * best];
  const normal: Vec3 = [0, 0, 0];
  normal[axis] = d[axis] > 0 ? -1 : 1;
  return { t: best, point, normal, target };
}

/** Hit on the side of an invisible desk volume (knee space): no floating bullet hole. Desk tops still mark. */
export function onClipSide(h: RayHit, boxes: readonly MapBox[]): boolean {
  const p = h.point, e = 1e-3;
  return h.normal[1] !== 1 && boxes.some((b) => b.mat === 'clip' && p.every((v, i) => v > b.min[i] - e && v < b.max[i] + e));
}
