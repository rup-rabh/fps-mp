/**
 * Wire protocol shared by the browser client and the Node GameRoom server
 * (WebSocket at /ws/<ROOM>). JSON messages, short keys for the hot paths (state/snap).
 */
import type { Vec3 } from './mapData';
import type { HitPart } from './hitscan';
import type { WeaponId } from './weaponDefs';

export type Team = 'red' | 'blue';
export type MatchMode = 'ffa' | 'tdm';

export const MAX_PLAYERS = 10;
export const MAX_HP = 100;
export const RESPAWN_MS = 3000;
// Client state → server: every 3rd 60 Hz tick. (No per-message quota on the Node host.)
export const SEND_HZ = 20;
export const SNAPSHOT_HZ = 20; // server snapshots → clients
// Interpolation delay: > one send interval (50 ms) + network jitter, so there are almost
// always two per-player samples (stamped with server receive time) to lerp between.
export const INTERP_DELAY_MS = 120;
export const ROOM_CODE_RE = /^[A-Z]{4}$/;

export interface RosterEntry {
  id: string;
  name: string;
  team: Team;
  kills: number;
  deaths: number;
  ping: number;
}

/** One player inside a snapshot. */
export interface SnapPlayer {
  id: string;
  p: Vec3; // feet
  y: number; // yaw
  x: number; // pitch
  c: 0 | 1; // crouched
  w: WeaponId;
  a: 0 | 1; // alive
  t: number; // server time this player's state was received (interpolation timestamp)
}

export interface SpawnInfo {
  p: Vec3;
  yaw: number;
  life: number; // increments every respawn; stale state packets are ignored
}

export type ClientMsg =
  | { t: 'join'; name: string }
  | { t: 'state'; life: number; p: Vec3; y: number; x: number; c: 0 | 1; w: WeaponId }
  | { t: 'shot'; o: Vec3; d: Vec3; w: WeaponId; h?: 1; hit?: { id: string; part: HitPart } } // h: knife stab
  | { t: 'throw'; o: Vec3; d: Vec3 }
  | { t: 'mode'; mode: MatchMode }
  | { t: 'team' }
  | { t: 'ping'; ts: number; rtt: number };

export type ServerMsg =
  | { t: 'welcome'; id: string; spawn: SpawnInfo; mode: MatchMode; hostId: string; roster: RosterEntry[] }
  | { t: 'roster'; mode: MatchMode; hostId: string; roster: RosterEntry[] }
  | { t: 'snap'; time: number; players: SnapPlayer[] }
  | { t: 'shot'; id: string; o: Vec3; d: Vec3; w: WeaponId; e: Vec3; h?: 1 } // e: where it landed (tracer end)
  | { t: 'throw'; id: string; o: Vec3; d: Vec3 }
  | { t: 'flash'; id: string; p: Vec3 } // server-timed detonation
  | { t: 'hit'; shooter: string; target: string; dmg: number; head: boolean; hp: number; from: Vec3 }
  | { t: 'kill'; killer: string; victim: string; w: WeaponId; head: boolean }
  | { t: 'spawn'; id: string; spawn: SpawnInfo; hp: number }
  | { t: 'pong'; ts: number }
  | { t: 'full' };

export function encode(msg: ClientMsg | ServerMsg): string {
  return JSON.stringify(msg);
}

/** Parses a message; returns null for anything malformed. Field checks are done by the receiver. */
export function decode<T extends ClientMsg | ServerMsg>(raw: unknown): T | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const m = JSON.parse(raw) as T;
    return m && typeof m === 'object' && typeof (m as { t?: unknown }).t === 'string' ? m : null;
  } catch {
    return null;
  }
}

export function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** Pronounceable 4-letter room code, e.g. KOLA, BIDU. */
export function makeRoomCode(): string {
  const C = 'BCDFGHJKLMNPRSTVZ';
  const V = 'AEIOU';
  const pick = (s: string) => s[Math.floor(Math.random() * s.length)];
  return pick(C) + pick(V) + pick(C) + pick(V);
}

export function sanitizeName(name: unknown): string {
  const s = typeof name === 'string' ? name.replace(/[^\w .\-]/g, '').trim().slice(0, 16) : '';
  return s || 'Player';
}
