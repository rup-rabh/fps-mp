/**
 * Room registry: every live GameRoom plus its Public / Private flag, the server-wide caps,
 * maintenance (drain) mode, a server notice and outbound-byte telemetry.
 *
 * Admission (`admit`):
 *   maintenance on            → every join refused (MAINTENANCE_MSG)
 *   bandwidth cap reached     → every join refused (Render free-tier egress protection)
 *   public room, caps reached → refused with FULL_MSG: total players ≥ maxTotalPlayers, or a NEW
 *                               public room when maxPublicRooms are already open
 *   private room              → allowed up to the hard limits (HARD_ROOMS rooms, HARD_PLAYERS players)
 * Pure bookkeeping: no timers, no sockets of its own (index.ts glues it to HTTP / WS).
 */
import type { GameRoom } from './gameRoom';
import { MAX_PLAYERS } from '../src/protocol';
import { SMOKE } from '../src/utilityRules';
import { DEFAULT_SETTINGS, sanitizeSettings, type RoomSettings } from '../src/presets';
import { tuningError } from '../src/tuning';
import { hostAllowMap, hostPolicy, setHostAllow } from './hostPolicy';

export const FULL_MSG = 'Public servers full — try again later or play Offline Bots';
export const MAINTENANCE_MSG = 'Server in maintenance — try again later or play Offline Bots';
export const BANDWIDTH_MSG = 'Server bandwidth limit reached — try again later or play Offline Bots';
export const HARD_ROOMS = 200; // memory guard (512 MB instance)
export const HARD_PLAYERS = 120;

export interface Caps { maxPublicRooms: number; maxTotalPlayers: number; bandwidthCapMB: number }
export const CAP_LIMITS: Record<keyof Caps, [number, number]> = {
  maxPublicRooms: [0, 100], maxTotalPlayers: [0, HARD_PLAYERS], bandwidthCapMB: [1, 1_000_000],
};

export interface PublicRoom {
  code: string; mapName: string; mode: string; preset: string; players: number; maxPlayers: number; inProgress: boolean;
}

interface Closer { close(code: number, reason: string): void }

const envInt = (v: string | undefined, d: number, [lo, hi]: [number, number]) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d;
};

export function capsFromEnv(env: Record<string, string | undefined>): Caps {
  return {
    maxPublicRooms: envInt(env.MAX_PUBLIC_ROOMS, 4, CAP_LIMITS.maxPublicRooms),
    maxTotalPlayers: envInt(env.MAX_TOTAL_PLAYERS, 24, CAP_LIMITS.maxTotalPlayers),
    bandwidthCapMB: envInt(env.SESSION_BANDWIDTH_MB_CAP, 1500, CAP_LIMITS.bandwidthCapMB),
  };
}

export class RoomRegistry {
  readonly rooms = new Map<string, GameRoom>();
  private readonly pub = new Map<string, boolean>();
  private readonly sockets = new Map<string, Set<Closer>>();
  caps: Caps;
  maintenance = false;
  notice = '';
  defaultSmoke: number = SMOKE.radius;
  /** Server-wide tuning for new rooms (admin): damage, recoilRandom, moveSpeed, moveSpread, bhop. */
  tuning: Pick<RoomSettings, 'damage' | 'recoilRandom' | 'moveSpeed' | 'moveSpread' | 'bhop'> = {
    damage: { ...DEFAULT_SETTINGS.damage }, recoilRandom: DEFAULT_SETTINGS.recoilRandom, moveSpeed: DEFAULT_SETTINGS.moveSpeed,
    moveSpread: DEFAULT_SETTINGS.moveSpread, bhop: DEFAULT_SETTINGS.bhop,
  };
  readonly bytes = { http: 0, ws: 0 };
  readonly startedAt: number;

  constructor(env: Record<string, string | undefined> = {}, readonly now: () => number = Date.now) {
    this.caps = capsFromEnv(env);
    this.startedAt = now();
  }

  get mbSent(): number { return (this.bytes.http + this.bytes.ws) / 1e6; }
  isPublic(code: string): boolean { return this.pub.get(code) ?? false; }

  totalPlayers(): number {
    let n = 0;
    for (const r of this.rooms.values()) n += r.players.size;
    return n;
  }

  publicRoomCount(): number {
    let n = 0;
    for (const code of this.rooms.keys()) if (this.isPublic(code)) n++;
    return n;
  }

  /** null = may join; otherwise the message to show. `wantPublic` only matters when the room is new. */
  admit(code: string, wantPublic: boolean): string | null {
    if (this.maintenance) return MAINTENANCE_MSG;
    if (this.mbSent >= this.caps.bandwidthCapMB) return BANDWIDTH_MSG;
    const exists = this.rooms.has(code);
    const isPub = exists ? this.isPublic(code) : wantPublic;
    const players = this.totalPlayers();
    if (players >= HARD_PLAYERS || (!exists && this.rooms.size >= HARD_ROOMS)) return FULL_MSG;
    if (!isPub) return null;
    if (players >= this.caps.maxTotalPlayers) return FULL_MSG;
    if (!exists && this.publicRoomCount() >= this.caps.maxPublicRooms) return FULL_MSG;
    return null;
  }

  /** Register a new room (applies the global smoke default). */
  add(code: string, room: GameRoom, isPublic: boolean): void {
    this.rooms.set(code, room);
    this.pub.set(code, isPublic);
    room.settings = sanitizeSettings({ ...this.tuning, smokeRadius: this.defaultSmoke, locked: hostPolicy.locked }, room.settings);
  }

  remove(room: GameRoom): void {
    if (this.rooms.get(room.code) !== room) return;
    this.rooms.delete(room.code);
    this.pub.delete(room.code);
    this.sockets.delete(room.code);
  }

  /** Track a socket so the admin can close the room. Returns the untrack function. */
  track(code: string, s: Closer): () => void {
    let set = this.sockets.get(code);
    if (!set) this.sockets.set(code, (set = new Set()));
    set.add(s);
    return () => { set!.delete(s); };
  }

  listPublic(): PublicRoom[] {
    const out: PublicRoom[] = [];
    for (const [code, r] of this.rooms) {
      if (!this.isPublic(code)) continue;
      out.push({
        code, mapName: r.map.name, mode: r.mode, preset: r.settings.preset, players: r.players.size,
        maxPlayers: MAX_PLAYERS, inProgress: !!r.defusal && !r.defusal.warmup,
      });
    }
    return out.sort((a, b) => b.players - a.players || a.code.localeCompare(b.code));
  }

  /** Lobby: open public rooms + whether a new public room could be made right now. */
  lobbyInfo() {
    return {
      rooms: this.listPublic(), notice: this.notice, maintenance: this.maintenance,
      canCreatePublic: this.admit('\u0000new', true) === null,
    };
  }

  telemetry() {
    const rooms = [...this.rooms].map(([code, r]) => ({
      code, public: this.isPublic(code), map: r.map.name, mode: r.mode, players: r.players.size,
      sockets: r.connectionCount, smokeDiameter: r.settings.smokeRadius * 2, inProgress: !!r.defusal && !r.defusal.warmup,
    }));
    const mb = { http: this.bytes.http / 1e6, ws: this.bytes.ws / 1e6, total: this.mbSent };
    return {
      uptimeS: Math.round((this.now() - this.startedAt) / 1000), rooms, totalPlayers: this.totalPlayers(),
      publicRooms: this.publicRoomCount(), caps: { ...this.caps }, mbSent: mb,
      capUsedPct: Math.round((mb.total / this.caps.bandwidthCapMB) * 1000) / 10,
      maintenance: this.maintenance, notice: this.notice, defaultSmokeDiameter: this.defaultSmoke * 2,
      tuning: this.tuning, hostAllow: hostAllowMap(),
    };
  }

  /** Partial cap update; each value must be a number inside CAP_LIMITS. Returns an error or null. */
  setCaps(raw: Record<string, unknown>): string | null {
    const next = { ...this.caps };
    for (const k of Object.keys(CAP_LIMITS) as (keyof Caps)[]) {
      if (raw[k] === undefined) continue;
      const v = raw[k], [lo, hi] = CAP_LIMITS[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return `${k} must be ${lo}–${hi}`;
      next[k] = Math.round(v);
    }
    this.caps = next;
    return null;
  }

  /** Smoke radius (2.0–6.0 m) for one room (live, synced) or, with no code, the default for new rooms. */
  setSmoke(code: string | undefined, radius: unknown): string | null {
    if (typeof radius !== 'number' || !(radius >= SMOKE.minRadius && radius <= SMOKE.maxRadius)) return 'radius must be 2.0–6.0';
    if (code === undefined) {
      this.defaultSmoke = Math.round(radius * 10) / 10;
      return null;
    }
    const room = this.rooms.get(code);
    if (!room) return 'no such room';
    room.settings = sanitizeSettings({ ...room.settings, smokeRadius: radius }, room.settings);
    room.broadcast({ t: 'room_settings', s: room.settings });
    return null;
  }

  /** Tuning for one room (live) or, with no code, the server default: new rooms AND every live room. */
  setTuning(code: string | undefined, raw: Record<string, unknown>): string | null {
    const err = tuningError(raw);
    if (err) return err;
    const pick = Object.fromEntries(['damage', 'recoilRandom', 'moveSpeed', 'moveSpread', 'bhop'].filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
    if (code !== undefined && !this.rooms.has(code)) return 'no such room';
    if (code === undefined) {
      const t = sanitizeSettings({ ...pick }, { ...DEFAULT_SETTINGS, ...this.tuning });
      this.tuning = { damage: t.damage, recoilRandom: t.recoilRandom, moveSpeed: t.moveSpeed, moveSpread: t.moveSpread, bhop: t.bhop };
    }
    for (const [c, r] of this.rooms) if (code === undefined || c === code) this.patchRoom(r, pick);
    return null;
  }

  /** Which settings room hosts may change: { key: boolean }. Pushed to every live room at once. */
  setHostAllow(raw: unknown): string | null {
    const err = setHostAllow(raw);
    if (!err) for (const r of this.rooms.values()) this.patchRoom(r, { locked: hostPolicy.locked });
    return err;
  }

  private patchRoom(room: GameRoom, patch: Record<string, unknown>): void {
    room.settings = sanitizeSettings(patch, room.settings);
    room.broadcast({ t: 'room_settings', s: room.settings });
  }

  /** Close every socket of a room (the room disposes itself when the last one goes). */
  closeRoom(code: string, reason = 'Room closed by the server admin'): boolean {
    const room = this.rooms.get(code);
    if (!room) return false;
    room.broadcast({ t: 'denied', reason });
    for (const s of [...(this.sockets.get(code) ?? [])]) s.close(4001, 'closed by admin');
    return true;
  }

  /** Server-wide banner to everyone in a room now (and on the lobby list). Empty clears it. */
  setNotice(text: unknown): string | null {
    if (typeof text !== 'string') return 'text must be a string';
    this.notice = text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (this.notice) for (const r of this.rooms.values()) r.broadcast({ t: 'notice', text: this.notice });
    return null;
  }

  /** Maintenance / drain: blocks all joins; closes rooms with no match in progress (Defusal rounds finish). */
  setMaintenance(on: unknown): string | null {
    if (typeof on !== 'boolean') return 'on must be true or false';
    this.maintenance = on;
    if (on) {
      for (const [code, r] of [...this.rooms]) if (!(r.defusal && !r.defusal.warmup)) this.closeRoom(code, MAINTENANCE_MSG);
    }
    return null;
  }
}
