/**
 * Fair spawns (pure: no sockets).
 *
 * FFA: every ffaSpawn is scored by its distance to the nearest alive enemy, minus heavy
 * penalties when an enemy is right next to it or can see it (one AABB ray from the enemy's
 * eye to the spot's chest and head). The best spot wins; when nobody is alive, a random one.
 *
 * TDM / Defusal: strict fixed team spawns (tSpawns for red / T, ctSpawns for blue / CT) at
 * match and round start, spread out so teammates never stack. A TDM mid-match respawn picks
 * the own-team spawn farthest from enemies that no enemy can see; if every team spawn is
 * watched or crowded, a safe FFA spot on the team's own half of the map instead.
 */
import type { MapBox, MapData, SpawnPoint, Vec3 } from '../src/mapData';
import { castRay } from '../src/hitscan';
import { PLAYER_CFG } from '../src/playerController';

export const ADJACENT_M = 8; // closer than this to an alive enemy counts as "next to"
const LOS_PENALTY = 1000;
const ADJACENT_PENALTY = 500;
const MATE_GAP_M = 1.5; // teammates never share a spawn spot

export interface Body { p: Vec3; c?: boolean }

/** Can someone standing at `from` see a player standing at `spot`? (eye → chest or head) */
export function seesSpot(from: Body, spot: Vec3, boxes: readonly MapBox[]): boolean {
  const eyeY = from.p[1] + (from.c ? PLAYER_CFG.crouchEye : PLAYER_CFG.standEye);
  const o: Vec3 = [from.p[0], eyeY, from.p[2]];
  for (const h of [1.2, PLAYER_CFG.standEye]) {
    const d: Vec3 = [spot[0] - o[0], spot[1] + h - o[1], spot[2] - o[2]];
    const len = Math.hypot(d[0], d[1], d[2]);
    if (len < 1e-3) return true;
    if (!castRay(o, [d[0] / len, d[1] / len, d[2] / len], len, boxes, [])) return true;
  }
  return false;
}

/** Higher is safer: nearest enemy distance, minus penalties for being seen or adjacent. */
export function spawnScore(spot: Vec3, enemies: readonly Body[], boxes: readonly MapBox[]): number {
  if (!enemies.length) return 0;
  let near = Infinity;
  let seen = false;
  for (const e of enemies) {
    near = Math.min(near, Math.hypot(spot[0] - e.p[0], spot[2] - e.p[2]));
    seen ||= seesSpot(e, spot, boxes);
  }
  return near - (seen ? LOS_PENALTY : 0) - (near < ADJACENT_M ? ADJACENT_PENALTY : 0);
}

/** Best-scoring spot; ties (e.g. nobody alive) are broken at random. */
export function safestSpawn(pool: readonly SpawnPoint[], enemies: readonly Body[], boxes: readonly MapBox[], rnd = Math.random): SpawnPoint {
  let best: SpawnPoint[] = [];
  let bestScore = -Infinity;
  for (const s of pool) {
    const v = spawnScore(s.pos, enemies, boxes);
    if (v > bestScore + 1e-6) { bestScore = v; best = [s]; } else if (Math.abs(v - bestScore) <= 1e-6) best.push(s);
  }
  return best[Math.floor(rnd() * best.length)] ?? pool[0];
}

const free = (s: SpawnPoint, mates: readonly Body[]) => mates.every((m) => Math.hypot(s.pos[0] - m.p[0], s.pos[2] - m.p[2]) > MATE_GAP_M);

export interface SpawnRequest {
  map: MapData;
  mode: 'ffa' | 'tdm' | 'defusal';
  team: 'red' | 'blue';
  enemies: readonly Body[]; // alive
  mates: readonly Body[]; // alive teammates (empty in FFA)
  fixed: boolean; // match / round start: strict team spawns
}

export function pickSpawn(q: SpawnRequest, rnd = Math.random): SpawnPoint {
  const { map, enemies, mates } = q;
  if (q.mode === 'ffa') return safestSpawn(map.ffaSpawns, enemies, map.boxes, rnd);
  const own = q.team === 'red' ? map.tSpawns : map.ctSpawns;
  const open = own.filter((s) => free(s, mates));
  const pool = open.length ? open : own;
  if (q.fixed || q.mode === 'defusal') return pool[Math.floor(rnd() * pool.length)];
  // TDM respawn: an unwatched team spawn, else a safe spot on our own half.
  const best = safestSpawn(pool, enemies, map.boxes, rnd);
  if (spawnScore(best.pos, enemies, map.boxes) >= 0) return best;
  const side = Math.sign(own.reduce((a, s) => a + s.pos[2], 0)) || -1;
  const half = map.ffaSpawns.filter((s) => Math.sign(s.pos[2]) === side && free(s, mates));
  const alt = half.length ? safestSpawn(half, enemies, map.boxes, rnd) : best;
  return spawnScore(alt.pos, enemies, map.boxes) > spawnScore(best.pos, enemies, map.boxes) ? alt : best;
}
