/**
 * Server-side combat rules (pure, no sockets): player record, lag-compensated
 * hit validation (lagComp.ts rewinds the target), knife/gun damage, spawn choice
 * and server-timed flashbangs. Fire-rate / movement guards live in guards.ts.
 */
import type { MapBox, MapData, SpawnPoint, Vec3 } from '../src/mapData';
import { castRay, rayBox, type HitPart } from '../src/hitscan';
import { hitboxesFor } from '../src/hitboxes';
import { FLASH, simulateGrenade } from '../src/flashbang';
import { KNIFE, hitDamage, isBackstab, type WeaponDef, type WeaponId } from '../src/weaponDefs';
import type { MatchMode, ServerMsg, Team } from '../src/protocol';
import type { Primary } from '../src/defusalRules';
import type { Defusal } from './defusal';
import type { RoomSettings } from '../src/presets';
import type { Connection } from './gameRoom';
import type { LagRing } from './lagComp';
import type { GuardState } from './guards';

const HIT_TOLERANCE = 0.25; // hitbox inflation (m) for interpolation / timing error
const KNIFE_REACH_SLACK = 0.6; // extra melee reach for movement during the RTT

export interface Player {
  conn: Connection;
  id: string;
  name: string;
  team: Team;
  hp: number;
  alive: boolean;
  life: number;
  kills: number;
  deaths: number;
  ping: number;
  p: Vec3;
  yaw: number;
  pitch: number;
  c: boolean;
  w: WeaponId;
  scoped: boolean; // from the move flags (relayed in snapshots)
  moving: boolean;
  slot: number; // 0..15 in binary snapshots
  lag: LagRing; // recent positions for hitbox rewind + snapshot resampling
  guard: GuardState; // fire-rate + movement checks
  interp: number; // the client's total remote render delay (ms), for the rewind
  respawnAt: number;
  lastThrow: number;
  flashes: number; // flashbangs left this life
  money: number; // Defusal economy
  primary: Primary; // Defusal: bought rifle / AWP (kept while you survive)
  kit: boolean; // Defusal: defuse kit
  stateAt: number; // server receive time of p (snapshot sample timestamp)
}

/** What shot handlers, the Defusal round loop and tests need from a room. */
export interface RoomCtx {
  readonly players: Map<string, Player>;
  readonly mode: MatchMode;
  readonly map: MapData; // the room's active map: collision, hitscan, grenades, spawns, zones
  readonly defusal: Defusal | null;
  readonly settings: RoomSettings; // preset / recoil / sounds / gravity / auto-reload
  readonly trustMoves?: boolean; // tests only: skip the movement speed guard
  now(): number;
  broadcast(m: ServerMsg): void;
  send(p: Player, m: ServerMsg): void;
  kill(victim: Player): void;
  respawn(p: Player): void;
  rosterChanged(): void;
}

export interface Resolved { part: HitPart; dmg: number; backstab: boolean; t: number }

/**
 * Re-cast a reported hit against the target rewound to `rewindAt` (what the shooter saw),
 * with world occlusion. Returns the confirmed part, damage and hit distance, or null.
 */
export function resolveHit(
  s: Player, t: Player, o: Vec3, d: Vec3, def: WeaponDef, claimed: HitPart, heavy: boolean, boxes: readonly MapBox[],
  rewindAt: number,
): Resolved | null {
  const melee = def.kind === 'melee';
  const range = melee ? KNIFE.range + KNIFE_REACH_SLACK : def.range;
  const wall = castRay(o, d, range, boxes, []);
  const maxT = wall ? wall.t : range;
  const then = t.lag.at(rewindAt) ?? { p: t.p, c: t.c }; // a copy: live positions are never touched
  let best: { part: HitPart; t: number } | null = null;
  for (const hb of hitboxesFor(t.id, then.p, then.c, HIT_TOLERANCE)) {
    const h = rayBox(o, d, hb.min, hb.max);
    if (!h || h.t > maxT) continue;
    if (hb.part === claimed) { best = { part: claimed, t: h.t }; break; }
    best ??= { part: hb.part, t: h.t };
  }
  if (!best) return null;
  const backstab = melee && heavy && isBackstab(s.p, t.p, t.yaw);
  return { ...best, backstab, dmg: hitDamage(def, best.part === 'head', heavy, backstab) };
}

/** Where a shot visibly ends (tracer end): first wall, else max range. */
export function shotEnd(o: Vec3, d: Vec3, range: number, hitT: number | null, boxes: readonly MapBox[]): Vec3 {
  const wall = castRay(o, d, range, boxes, []);
  const t = Math.min(hitT ?? Infinity, wall ? wall.t : range);
  return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
}

/** Spawn point that maximizes distance to the nearest living enemy. */
export function chooseSpawn(pool: readonly SpawnPoint[], enemies: readonly Vec3[]): SpawnPoint {
  let best = pool[Math.floor(Math.random() * pool.length)];
  let bestScore = -1;
  if (!enemies.length) return best;
  for (const s of pool) {
    let near = Infinity;
    for (const e of enemies) near = Math.min(near, Math.hypot(s.pos[0] - e[0], s.pos[2] - e[2]));
    if (near > bestScore) { bestScore = near; best = s; }
  }
  return best;
}

interface PendingFlash { id: string; at: number; p: Vec3 }

/** Server-timed flashbangs: the landing spot is simulated at throw time (deterministic). */
export class FlashQueue {
  private pending: PendingFlash[] = [];

  get size(): number { return this.pending.length; }

  add(id: string, o: Vec3, d: Vec3, map: MapData, now = Date.now()): Vec3 {
    const p = simulateGrenade(o, d, map);
    this.pending.push({ id, at: now + FLASH.fuse * 1000, p });
    return p;
  }

  /** Remove and return every flash whose fuse has run out. */
  due(now = Date.now()): PendingFlash[] {
    if (!this.pending.length) return [];
    const ready = this.pending.filter((f) => f.at <= now);
    if (ready.length) this.pending = this.pending.filter((f) => f.at > now);
    return ready;
  }

  clear(): void { this.pending = []; }
}
