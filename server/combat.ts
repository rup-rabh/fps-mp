/**
 * Server-side combat rules (pure, no sockets): player record, lag-compensated
 * hit validation (lagComp.ts rewinds the target) and knife/gun damage. Grenades:
 * utility.ts; spawns: spawns.ts; fire-rate / movement guards: guards.ts.
 */
import type { MapBox, MapData, Vec3 } from '../src/mapData';
import { castRay, rayBox, type HitPart } from '../src/hitscan';
import { hitboxesFor } from '../src/hitboxes';
import { KNIFE, hitDamage, isBackstab, type WeaponDef, type WeaponId } from '../src/weaponDefs';
import type { MatchMode, ServerMsg, Team } from '../src/protocol';
import type { Gear } from '../src/defusalRules';
import type { Defusal } from './defusal';
import type { RoomSettings } from '../src/presets';
import type { Connection } from './gameRoom';
import type { LagRing } from './lagComp';
import type { GuardState } from './guards';

const HIT_TOLERANCE = 0.25; // hitbox inflation (m) for interpolation / timing error
const KNIFE_REACH_SLACK = 0.6; // extra melee reach for movement during the RTT

export interface Player extends Gear {
  conn: Connection;
  id: string;
  name: string;
  team: Team;
  accent?: number; // secondary colour index (teamColors.ts), unique within the team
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
  lastChat: number; // chat rate limit (server ms)
  money: number; // Defusal economy (gear: primary, secondary, flashes / smokes / hes, kit — see Gear)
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
  respawn(p: Player, fixed?: boolean): void;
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
  return { ...best, backstab, dmg: hitDamage(def, best.part === 'head', heavy, backstab, best.t) };
}

/** Where a shot visibly ends (tracer end): first wall, else max range. */
export function shotEnd(o: Vec3, d: Vec3, range: number, hitT: number | null, boxes: readonly MapBox[]): Vec3 {
  const wall = castRay(o, d, range, boxes, []);
  const t = Math.min(hitT ?? Infinity, wall ? wall.t : range);
  return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
}
