/**
 * Smoke + HE grenade rules — pure (no Three.js / DOM), shared by the server (authority),
 * the offline mode and the client visuals / radar. Flight uses the flashbang bounce
 * (flashbang.ts), so every client and the server agree on where a grenade lands.
 *
 *   flash  1.5 s fuse (flashbang.ts)
 *   smoke  pops 1.4 s after the throw, or as soon as it settles; 3.6 m cloud for 15 s
 *   HE     1.8 s fuse; 98 damage at the centre, linear to 0 at 6.5 m, −65 % through a wall
 */
import { castRay } from './hitscan';
import { FLASH, stepGrenade, throwGrenade } from './flashbang';
import type { MapData, MapBox, Vec3 } from './mapData';
import type { GrenadeId } from './weaponDefs';

export const SMOKE = { fuse: 1.4, radius: 3.6, minRadius: 2, maxRadius: 6, durationMs: 15_000, fadeMs: 2000, growMs: 900 } as const;
export const HE = { fuse: 1.8, maxDamage: 98, radius: 6.5, wallMult: 0.35, chest: 1.0 } as const;
export const FUSE: Record<GrenadeId, number> = { flash: FLASH.fuse, smoke: SMOKE.fuse, he: HE.fuse };

type World = Pick<MapData, 'boxes' | 'halfExtents'>;

/** Where (and after how long) a grenade goes off. Smokes pop early once they stop moving. */
export function simulateUtility(kind: GrenadeId, origin: Vec3, dir: Vec3, world: World): { p: Vec3; t: number } {
  const g = throwGrenade(origin, dir);
  const steps = Math.round(FUSE[kind] / FLASH.step);
  for (let i = 0; i < steps; i++) {
    stepGrenade(g, world);
    if (kind === 'smoke' && i > 20 && Math.hypot(g.v[0], g.v[1], g.v[2]) < 0.05) break; // settled
  }
  return { p: [g.p[0], g.p[1], g.p[2]], t: g.t };
}

/** HE damage to a player standing at `feet` (null = out of range). */
export function heDamage(blast: Vec3, feet: Vec3, boxes: readonly MapBox[]): number {
  const chest: Vec3 = [feet[0], feet[1] + HE.chest, feet[2]];
  const d: Vec3 = [chest[0] - blast[0], chest[1] - blast[1], chest[2] - blast[2]];
  const dist = Math.hypot(d[0], d[1], d[2]);
  if (dist >= HE.radius) return 0;
  let dmg = HE.maxDamage * (1 - dist / HE.radius);
  if (dist > 1e-3) {
    const o: Vec3 = [blast[0], blast[1] + 0.15, blast[2]]; // lift off the floor it rests on
    const dd: Vec3 = [chest[0] - o[0], chest[1] - o[1], chest[2] - o[2]];
    const len = Math.hypot(dd[0], dd[1], dd[2]);
    if (castRay(o, [dd[0] / len, dd[1] / len, dd[2] / len], len, boxes, [])) dmg *= HE.wallMult;
  }
  return Math.round(dmg);
}

/** at: pop time (local clock); r: radius (m, the room's smokeRadius when it popped; default SMOKE.radius). */
export interface SmokeCloud { id: string; p: Vec3; expiresAt: number; at: number; r?: number }

/** Does the segment a→b pass through any live smoke (its own radius)? */
export function smokeBlocks(a: Vec3, b: Vec3, smokes: readonly SmokeCloud[], now: number): boolean {
  for (const s of smokes) {
    if (now >= s.expiresAt - SMOKE.fadeMs * 0.5 || now < s.at) continue; // gone (or nearly) / not popped
    const c = s.p;
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1e-9;
    const k = Math.max(0, Math.min(1, ((c[0] - a[0]) * d[0] + (c[1] + 1 - a[1]) * d[1] + (c[2] - a[2]) * d[2]) / len2));
    const q: Vec3 = [a[0] + d[0] * k - c[0], a[1] + d[1] * k - (c[1] + 1), a[2] + d[2] * k - c[2]];
    if (Math.hypot(q[0], q[1], q[2]) < (s.r ?? SMOKE.radius)) return true;
  }
  return false;
}

/** Is a point inside a live smoke? (screen veil) */
export function insideSmoke(p: Vec3, smokes: readonly SmokeCloud[], now: number): number {
  let best = 0;
  for (const s of smokes) {
    if (now < s.at || now >= s.expiresAt) continue;
    const d = Math.hypot(p[0] - s.p[0], p[1] - (s.p[1] + 1), p[2] - s.p[2]);
    const grow = Math.min(1, (now - s.at) / SMOKE.growMs), fade = Math.min(1, (s.expiresAt - now) / SMOKE.fadeMs);
    const depth = Math.max(0, Math.min(1, ((s.r ?? SMOKE.radius) * grow - d) / 1.2 + 0.4));
    best = Math.max(best, depth * fade);
  }
  return best;
}
