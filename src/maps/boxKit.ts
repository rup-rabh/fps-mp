/**
 * Helpers for maps laid out as explicit boxes (ODC Floor): box shorthand, a merge pass
 * that welds touching same-material boxes (fewer collision boxes), and clear-spot
 * sampling for FFA spawns and practice bots. Pure data, shared with the server.
 */
import type { BotSpawn, MapBox, MatId, SpawnPoint, Vec3 } from '../mapData';

/** Box from two corners in any order. */
export function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: MatId): MapBox {
  return { min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)], max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)], mat };
}

const E = 1e-6;
const same = (a: number, b: number) => Math.abs(a - b) < E;

/**
 * Removes duplicates and welds pairs that share material and the same extent on two axes
 * while touching or overlapping on the third (e.g. the spines of pods stacked in a row).
 * Collision-equivalent: the union of the boxes is unchanged.
 */
export function mergeBoxes(input: MapBox[]): MapBox[] {
  const out = input.map((b) => ({ min: [...b.min] as Vec3, max: [...b.max] as Vec3, mat: b.mat }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length && !merged; j++) {
        const a = out[i], b = out[j];
        if (a.mat !== b.mat) continue;
        const eq = [0, 1, 2].map((k) => same(a.min[k], b.min[k]) && same(a.max[k], b.max[k]));
        const free = eq.indexOf(false);
        if (free < 0) { out.splice(j, 1); merged = true; break; } // duplicate
        if (eq.filter(Boolean).length !== 2 || a.min[free] > b.max[free] + E || b.min[free] > a.max[free] + E) continue;
        a.min[free] = Math.min(a.min[free], b.min[free]);
        a.max[free] = Math.max(a.max[free], b.max[free]);
        out.splice(j, 1);
        merged = true;
      }
    }
  }
  return out;
}

/** True when a player-sized column (radius r, 0.05 m .. h) at (x, z) touches no solid box. */
export function isClear(boxes: readonly MapBox[], x: number, z: number, r: number, h = 1.8): boolean {
  return !boxes.some((b) => x + r > b.min[0] && x - r < b.max[0] && z + r > b.min[2] && z - r < b.max[2] && b.max[1] > 0.05 && b.min[1] < h);
}

/** Facing the point `look` from `p` (yaw 0 = toward -Z). */
export function facing(p: Vec3, look: Vec3 = [0, 0, 0]): SpawnPoint {
  return { pos: p, yaw: Math.atan2(-(look[0] - p[0]), -(look[2] - p[2])) };
}

/** `count` open floor spots spread over the map by farthest-point sampling (1 m lattice). */
export function spreadSpots(boxes: readonly MapBox[], hx: number, hz: number, count: number, clearance = 0.9): SpawnPoint[] {
  const cand: Vec3[] = [];
  for (let x = -hx + 1.5; x <= hx - 1.5; x += 1) {
    for (let z = -hz + 1.5; z <= hz - 1.5; z += 1) if (isClear(boxes, x, z, clearance)) cand.push([x, 0, z]);
  }
  const d2 = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2;
  const chosen: Vec3[] = [cand.reduce((best, p) => (d2(p, [0, 0, 0]) < d2(best, [0, 0, 0]) ? p : best), cand[0])];
  while (chosen.length < Math.min(count, cand.length)) {
    let far = -1, next = cand[0];
    for (const p of cand) {
      const near = Math.min(...chosen.map((c) => d2(p, c)));
      if (near > far) { far = near; next = p; }
    }
    chosen.push(next);
  }
  return chosen.map((p) => facing(p));
}

/** Practice bots on the given spots: strafe along X or Z only where the whole strafe path is clear. */
export function botsAt(spots: SpawnPoint[], boxes: readonly MapBox[], n: number): BotSpawn[] {
  const range = 1.2;
  const pathClear = (p: Vec3, axis: 0 | 2) => [-range, -range / 2, 0, range / 2, range].every((d) =>
    isClear(boxes, p[0] + (axis === 0 ? d : 0), p[2] + (axis === 2 ? d : 0), 0.5));
  return spots.slice(0, n).map((s, i) => {
    const axis = i % 2 === 0 ? null : pathClear(s.pos, 0) ? 'x' : pathClear(s.pos, 2) ? 'z' : null;
    return { pos: s.pos, strafeAxis: axis, strafeRange: axis ? range : 0, strafeSpeed: 3 };
  });
}
