/**
 * Flashbang math — pure (no Three.js / DOM), shared by client and server.
 *  - Trajectory: fixed 60 Hz steps, gravity, separate-axis AABB bounce against
 *    the map boxes (same idea as the player controller), plus the arena bounds.
 *    Deterministic: every client and the server get the same landing spot.
 *  - Blind: distance, line of sight (map walls) and camera facing (dot product).
 */
import { castRay } from './hitscan';
import type { MapBox, MapData, Vec3 } from './mapData';

export const FLASH = {
  fuse: 1.5, // seconds from throw to detonation
  speed: 15, // throw speed along the aim (m/s)
  lift: 2.5, // extra upward velocity (m/s), a slight lob
  gravity: 20,
  radius: 0.07,
  bounce: 0.45, // restitution on the hit axis
  friction: 0.65, // tangential damping on each floor bounce
  step: 1 / 60,
  maxDist: 24, // no effect beyond this
  fullHold: 1.8, // seconds of solid white when looking straight at it
  fullFade: 2.2, // then fades out over this long
  glanceFade: 0.4, // turned away (> 90°): brief flash only
} as const;

export interface GrenadeState { p: Vec3; v: Vec3; t: number }
type World = Pick<MapData, 'boxes' | 'halfExtents'>;

export function throwGrenade(origin: Vec3, dir: Vec3): GrenadeState {
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const k = FLASH.speed / len;
  return { p: [origin[0], origin[1], origin[2]], v: [dir[0] * k, dir[1] * k + FLASH.lift, dir[2] * k], t: 0 };
}

function overlaps(p: Vec3, boxes: readonly MapBox[]): boolean {
  const r = FLASH.radius;
  for (const b of boxes) {
    if (p[0] + r > b.min[0] && p[0] - r < b.max[0] && p[1] + r > b.min[1] && p[1] - r < b.max[1]
      && p[2] + r > b.min[2] && p[2] - r < b.max[2]) return true;
  }
  return false;
}

/** Advance one fixed step. Returns true if it bounced (for a clink sound). */
export function stepGrenade(g: GrenadeState, world: World, dt: number = FLASH.step): boolean {
  const { p, v } = g;
  g.t += dt;
  v[1] -= FLASH.gravity * dt;
  let bounced = false;
  const lim = [world.halfExtents.x - FLASH.radius, Infinity, world.halfExtents.z - FLASH.radius];
  for (const a of [0, 2, 1] as const) {
    const old = p[a];
    p[a] += v[a] * dt;
    if (overlaps(p, world.boxes) || Math.abs(p[a]) > lim[a]) {
      p[a] = old;
      const impact = Math.abs(v[a]);
      v[a] = -v[a] * FLASH.bounce;
      if (a === 1) {
        v[0] *= FLASH.friction;
        v[2] *= FLASH.friction;
        if (Math.abs(v[1]) < 0.6) v[1] = 0; // settle instead of micro-bouncing
      }
      if (impact > 1.5) bounced = true;
    }
  }
  return bounced;
}

/** Where a grenade thrown from `origin` along `dir` is after `duration` seconds. */
export function simulateGrenade(origin: Vec3, dir: Vec3, world: World, duration: number = FLASH.fuse): Vec3 {
  const g = throwGrenade(origin, dir);
  const steps = Math.round(duration / FLASH.step);
  for (let i = 0; i < steps; i++) stepGrenade(g, world);
  return g.p;
}

export interface Blind {
  peak: number; // overlay opacity at full strength (0..1)
  hold: number; // seconds held at peak
  fade: number; // seconds to fade back to 0
}

/**
 * How badly a flash at `pos` blinds a viewer at `eye` looking along unit `forward`.
 * null = no effect (too far, or a wall blocks line of sight).
 */
export function flashBlind(eye: Vec3, forward: Vec3, pos: Vec3, boxes: readonly MapBox[]): Blind | null {
  const d: Vec3 = [pos[0] - eye[0], pos[1] - eye[1], pos[2] - eye[2]];
  const dist = Math.hypot(d[0], d[1], d[2]);
  if (dist >= FLASH.maxDist) return null;
  if (dist > 1e-4) {
    d[0] /= dist; d[1] /= dist; d[2] /= dist;
    const wall = castRay(eye, d, dist, boxes, []);
    if (wall && wall.t < dist - 0.05) return null; // occluded
  }
  const dot = dist > 1e-4 ? d[0] * forward[0] + d[1] * forward[1] + d[2] * forward[2] : 1;
  if (dot < 0) return { peak: 0.75, hold: 0, fade: FLASH.glanceFade }; // turned away (> 90°)
  // Full within ~60° of the view; weaker toward 90°, and weaker with distance (down to 50 %).
  const facing = dot >= 0.5 ? 1 : 0.4 + 1.2 * dot;
  const near = 1 - 0.5 * Math.min(Math.max((dist - 6) / (FLASH.maxDist - 6), 0), 1);
  const k = facing * near;
  return { peak: 1, hold: FLASH.fullHold * k, fade: FLASH.fullFade * k };
}

/** Overlay opacity `t` seconds after detonation. */
export function blindOpacity(b: Blind, t: number): number {
  if (t < 0) return 0;
  if (t <= b.hold) return b.peak;
  const f = (t - b.hold) / Math.max(b.fade, 1e-3);
  return f >= 1 ? 0 : b.peak * (1 - f) * (1 - f * 0.3);
}

/** Unit view vector from yaw / pitch (yaw 0 looks toward -Z). */
export function viewForward(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}
