/**
 * Wire protocol shared by the browser client and the Node GameRoom server
 * (WebSocket at /ws/<ROOM>). Control messages are JSON (below); the 20 Hz hot path —
 * client moves and server snapshots — is binary (binaryProtocol.ts).
 */
import type { MapId, Vec3 } from './mapData';
import type { HitPart } from './hitscan';
import type { GrenadeId, WeaponId } from './weaponDefs';
import type { BombStatus, BuyItem, Gear, Phase, Side, SiteId } from './defusalRules';
import type { RoomSettings } from './presets';

export type Team = 'red' | 'blue';
export type MatchMode = 'ffa' | 'tdm' | 'defusal';
export const MATCH_MODES: readonly MatchMode[] = ['ffa', 'tdm', 'defusal'];

export const MAX_PLAYERS = 10;
export const MAX_HP = 100;
export const RESPAWN_MS = 3000;
// Client state → server: every 3rd 60 Hz tick. (No per-message quota on the Node host.)
export const SEND_HZ = 20;
export const SNAPSHOT_HZ = 20; // server snapshots → clients
// The server resamples every player at `now − SNAP_LAG_MS` from its lag-comp ring (evenly timed
// samples from unevenly arriving moves); clients then interpolate an adaptive delay behind that.
export const SNAP_LAG_MS = 50;
export const INTERP_MIN_MS = 50;
export const INTERP_MAX_MS = 140;
export const ROOM_CODE_RE = /^[A-Z]{4}$/;

export interface RosterEntry {
  id: string;
  name: string;
  team: Team;
  kills: number;
  deaths: number;
  ping: number;
  slot: number; // 0..15: the player's id in binary snapshots
  accent?: number; // secondary colour (teamColors.ts ACCENTS index)
}

/** One remote player's sample (decoded from a binary snapshot, client side). */
export interface SnapPlayer {
  id: string;
  p: Vec3; // feet
  y: number; // yaw
  x: number; // pitch
  c: 0 | 1; // crouched
  w: WeaponId;
  a: 0 | 1; // alive
  t: number; // server time of this sample (interpolation timestamp)
}

export interface SpawnInfo {
  p: Vec3;
  yaw: number;
  life: number; // increments every respawn; stale state packets are ignored
}

/** Bomb Defusal round state (server times are server-clock ms). Broadcast on change + every 1 s. */
/** A gun on the floor (Defusal). `o` / `at`: thrown from here at this server time (clients animate the arc). */
export type DropWeapon = 'rifle' | 'awp' | 'deagle';
export interface DropInfo { id: number; w: DropWeapon; p: Vec3; o?: Vec3; at?: number }

/** Match-end MVP banner: most kills (plants break ties), and the best K/D. */
export interface MatchSummary { mvp: string; kills: number; plants: number; best: string; k: number; d: number }

export const CHAT_MAX = 120; // characters
export const CHAT_GAP_MS = 1000; // one message per second per player

export interface RoundState {
  phase: Phase;
  endsAt: number; // phase end (LIVE + planted: the detonation time)
  liveAt: number; // when LIVE began (buy window), 0 before
  round: number;
  score: Record<Side, number>;
  alive: Record<Side, number>;
  players: Record<Side, number>;
  bomb: { s: BombStatus; id?: string; p?: Vec3; site?: SiteId; at?: number };
  act: { kind: 'plant' | 'defuse'; id: string; start: number; end: number } | null;
  win: { side: Side; reason: string } | null;
  matchWinner: Side | null;
  mvp?: MatchSummary; // match end only
  drops?: DropInfo[]; // guns on the floor this round
  toWin: number; // rounds needed to win the match (5 / 7 / 13); halftime after toWin − 1
  solo: boolean;
}

/** Your own Defusal inventory + money (sent only to you). */
export interface Loadout extends Gear { money: number; bomb: boolean; free: boolean } // free: warmup, every weapon

export type C4Event = 'plantStart' | 'planted' | 'defuseStart' | 'defused' | 'exploded' | 'dropped' | 'picked' | 'cancel';

export type ClientMsg =
  | { t: 'join'; name: string }
  | { t: 'state'; life: number; p: Vec3; y: number; x: number; c: 0 | 1; w: WeaponId } // JSON twin of the binary move (tests, tools)
  | { t: 'shot'; o: Vec3; d: Vec3; w: WeaponId; h?: 1; hit?: { id: string; part: HitPart } } // h: knife stab
  | { t: 'throw'; o: Vec3; d: Vec3; g?: GrenadeId } // g: which grenade (default flash)
  | { t: 'mode'; mode: MatchMode }
  | { t: 'team' }
  | { t: 'ping'; ts: number; rtt: number; interp?: number } // interp: total remote render delay (lag compensation)
  | { t: 'buy'; item: BuyItem }
  | { t: 'use'; on: boolean } // E held: plant / defuse
  | { t: 'drop' } // G: drop the held gun (Defusal)
  | { t: 'pickup'; id?: number } // E near a floor gun: swap it in
  | { t: 'solo'; on: boolean } // host: 1-player test rounds
  | { t: 'map'; map: MapId } // host: switch map (resets the match)
  | { t: 'settings'; s: Partial<RoomSettings> } // host: change room rules (a new roundsToWin restarts Defusal)
  | { t: 'chat'; text: string; team?: 1 }; // team: 1 → own team only (all chat in FFA)

export type ServerMsg =
  | { t: 'welcome'; id: string; spawn: SpawnInfo; mode: MatchMode; map: MapId; hostId: string; roster: RosterEntry[]; alive?: 0 | 1; epoch: number } // epoch: server ms at snapshot time 0
  | { t: 'roster'; mode: MatchMode; map: MapId; hostId: string; roster: RosterEntry[] }
  | { t: 'shot'; id: string; o: Vec3; d: Vec3; w: WeaponId; e: Vec3; h?: 1 } // e: where it landed (tracer end)
  | { t: 'throw'; id: string; o: Vec3; d: Vec3; g?: GrenadeId }
  | { t: 'flash'; id: string; p: Vec3 } // server-timed detonation
  | { t: 'smoke'; id: string; x: number; y: number; z: number; expiresAt: number; r?: number } // cloud until expiresAt (server ms), radius r m
  | { t: 'he'; id: string; p: Vec3 } // HE went off (damage arrives as hit / kill)
  | { t: 'hit'; shooter: string; target: string; dmg: number; head: boolean; hp: number; from: Vec3; tag?: 1 } // tag: slow the target
  | { t: 'kill'; killer: string; victim: string; w: WeaponId; head: boolean }
  | { t: 'spawn'; id: string; spawn: SpawnInfo; hp: number }
  | { t: 'pos'; p: Vec3; life: number } // your move was rejected (speed guard): you are here
  | { t: 'pong'; ts: number }
  | { t: 'full' }
  | { t: 'denied'; reason: string } // quota / maintenance: the room can't be joined now
  | { t: 'notice'; text: string } // server-wide admin notice
  | { t: 'dropev'; kind: 'pick' | 'drop'; w: DropWeapon } // your own pickup / drop (toast)
  | { t: 'round'; r: RoundState }
  | { t: 'loadout'; l: Loadout }
  | { t: 'buyres'; item: BuyItem; ok: boolean; reason?: string }
  | { t: 'c4'; ev: C4Event; id: string; p?: Vec3 }
  | { t: 'room_settings'; s: RoomSettings } // on join and on every host change
  | { t: 'chat'; id: string; name: string; text: string; team?: 1; at?: string }; // at: sender's callout (team chat)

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
