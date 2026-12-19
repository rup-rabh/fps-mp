/**
 * One instance per room code (in memory). Holds authoritative HP, scores,
 * teams and respawns for FFA / TDM, and hosts the Bomb Defusal round loop
 * (defusal.ts) when that mode is selected. Handlers: actions.ts, combat.ts, spawns.ts, chat.ts, hostPolicy.ts. */
import type { MapData } from '../src/mapData';
import { DEFAULT_MAP, getMap, isMapId } from '../src/maps';
import { MAX_SLOTS, SnapshotEncoder, decodeMove } from '../src/binaryProtocol';
import { DEFUSAL } from '../src/defusalRules';
import {
  MATCH_MODES, MAX_HP, MAX_PLAYERS, RESPAWN_MS, SNAPSHOT_HZ, decode, encode, sanitizeName,
  type ClientMsg, type MatchMode, type RosterEntry, type ServerMsg, type Team,
} from '../src/protocol';
import type { Player, RoomCtx } from './combat';
import { UtilityQueue, detonate, freeGrenades, onThrow } from './utility';
import { pickSpawn } from './spawns';
import { onChat } from './chat';
import { onMove, onShot, onState } from './actions';
import { LagRing } from './lagComp';
import { anchorAt, newGuardState } from './guards';
import { buildSnapshot } from './snapshots';
import { Defusal } from './defusal';
import { defusalAction } from './drops';
import { DEFAULT_SETTINGS, sameSettings, type RoomSettings } from '../src/presets';
import { hostSettings } from './hostPolicy';
import { accentFor } from './teamColors';

/** Transport-agnostic socket handle (the Node `ws` server adapts to this). */
export interface Connection { readonly id: string; send(data: string | ArrayBuffer): void; close(code: number, reason: string): void }

export interface RoomOptions {
  now?: () => number; // injectable clock (tests run whole rounds instantly)
  autoTick?: boolean; // false: the caller drives tick() (tests)
  trustMoves?: boolean; // tests that teleport players: skip the movement speed guard
}

export class GameRoom implements RoomCtx {
  readonly players = new Map<string, Player>();
  mode: MatchMode = 'ffa';
  map: MapData = getMap(DEFAULT_MAP);
  defusal: Defusal | null = null;
  /** Room rules: defaults until the host changes them; survive mode / map switches. */
  settings: RoomSettings = { ...DEFAULT_SETTINGS };
  private hostId = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRoster = 0;
  private readonly conns = new Set<Connection>();
  private readonly flashes = new UtilityQueue(); // grenades in flight (flash / smoke / HE)
  readonly now: () => number;
  readonly epoch: number; // snapshot times are ms since this
  readonly trustMoves: boolean;
  private readonly autoTick: boolean;
  private readonly snaps = new SnapshotEncoder();

  /** `onEmpty` fires once the last socket closes; the owner then drops the room. */
  constructor(readonly code: string, private readonly onEmpty: (room: GameRoom) => void, opts: RoomOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.epoch = this.now();
    this.autoTick = opts.autoTick ?? true;
    this.trustMoves = opts.trustMoves ?? false;
  }

  get connectionCount(): number { return this.conns.size; }

  onConnect(conn: Connection): void {
    this.conns.add(conn);
  }

  onMessage(conn: Connection, raw: unknown): void {
    const m = decode<ClientMsg>(raw);
    if (!m) return;
    if (m.t === 'join') return this.join(conn, m.name);
    const p = this.players.get(conn.id);
    if (!p || p.conn !== conn) return;
    const host = p.id === this.hostId;
    switch (m.t) {
      case 'state': return onState(this, p, m);
      case 'shot': return onShot(this, p, m);
      case 'throw': return onThrow(this, this.flashes, p, m);
      case 'ping':
        if (typeof m.rtt === 'number') p.ping = Math.max(0, Math.min(9999, Math.round(m.rtt)));
        if (typeof m.interp === 'number') p.interp = Math.max(0, Math.min(400, m.interp));
        return this.send(p, { t: 'pong', ts: m.ts });
      case 'mode':
        if (host && MATCH_MODES.includes(m.mode) && m.mode !== this.mode) this.setMode(m.mode);
        return;
      case 'map':
        if (host && isMapId(m.map) && m.map !== this.map.id) {
          this.map = getMap(m.map);
          this.resetMatch();
        }
        return;
      case 'solo':
        if (host) this.defusal?.setSolo(m.on === true);
        return;
      case 'settings': return this.changeSettings(p, host, m.s);
      case 'chat': return onChat(this, p, m);
      case 'buy': case 'use': case 'drop': case 'pickup': // Defusal only
        return this.defusal ? defusalAction(this.defusal, p, m) : undefined;
      case 'team':
        if (this.mode === 'ffa') return;
        if (p.alive) {
          this.kill(p); // switching team costs a respawn, no death counted
          p.deaths = Math.max(0, p.deaths - 1);
        }
        p.team = p.team === 'red' ? 'blue' : 'red';
        return this.broadcastRoster();
    }
  }

  /** Binary frame: the 20 Hz move (0x01). Anything else is ignored. */
  onBinary(conn: Connection, data: ArrayBuffer | Uint8Array): void {
    const p = this.players.get(conn.id);
    const m = p && p.conn === conn ? decodeMove(data) : null;
    if (p && m) onMove(this, p, m);
  }

  onClose(conn: Connection): void {
    if (!this.conns.delete(conn)) return;
    this.leave(conn);
    if (this.conns.size === 0) this.dispose();
  }

  /** Stop all timers and forget all state so nothing keeps the room alive. */
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.players.clear();
    this.conns.clear();
    this.flashes.clear();
    this.defusal = null;
    this.onEmpty(this);
  }

  // ---------- RoomCtx ----------

  broadcast(m: ServerMsg): void {
    const data = encode(m);
    for (const p of this.players.values()) p.conn.send(data);
  }

  send(p: Player, m: ServerMsg): void {
    p.conn.send(encode(m));
  }

  kill(p: Player): void {
    p.alive = false;
    p.hp = 0;
    p.deaths++;
    p.respawnAt = this.now() + (this.defusal?.respawnDelay() ?? RESPAWN_MS);
    this.defusal?.onDeath(p);
  }

  /** `fixed`: match / round start → strict team spawns. Otherwise the safest spot (spawns.ts). */
  respawn(p: Player, fixed = false): void {
    p.alive = true;
    p.hp = MAX_HP;
    p.life++;
    if (!this.defusal || this.defusal.warmup) freeGrenades(p); // Defusal: bought, not free
    this.placeAtSpawn(p, fixed);
    this.snaps.forceKeyframe();
    this.broadcast({ t: 'spawn', id: p.id, spawn: { p: p.p, yaw: p.yaw, life: p.life }, hp: p.hp });
  }

  rosterChanged(): void {
    this.broadcastRoster();
  }

  // ---------- membership ----------

  private join(conn: Connection, rawName: unknown): void {
    const existing = this.players.get(conn.id);
    if (!existing && this.players.size >= MAX_PLAYERS) {
      conn.send(encode({ t: 'full' } satisfies ServerMsg));
      conn.close(4000, 'room full');
      return;
    }
    const counts = this.teamCounts();
    const team: Team = existing?.team ?? (counts.red <= counts.blue ? 'red' : 'blue');
    const p: Player = {
      conn, id: conn.id, name: sanitizeName(rawName), team, hp: MAX_HP, alive: true, life: 1,
      kills: existing?.kills ?? 0, deaths: existing?.deaths ?? 0, ping: 0,
      p: [0, 0, 0], yaw: 0, pitch: 0, c: false, w: 'rifle', scoped: false, moving: false, respawnAt: 0, lastThrow: 0, lastChat: -Infinity,
      slot: existing?.slot ?? this.freeSlot(), lag: new LagRing(), guard: newGuardState(), interp: 150,
      flashes: 2, smokes: 1, hes: 1, money: DEFUSAL.startMoney, primary: null, secondary: 'pistol', kit: false, stateAt: 0,
    };
    this.players.set(p.id, p);
    if (!this.hostId || !this.players.has(this.hostId)) this.hostId = p.id;
    this.placeAtSpawn(p);
    this.defusal?.onJoin(p);
    this.send(p, {
      t: 'welcome', id: p.id, spawn: { p: p.p, yaw: p.yaw, life: p.life }, mode: this.mode, map: this.map.id,
      hostId: this.hostId, roster: this.roster(), alive: p.alive ? 1 : 0, epoch: this.epoch,
    });
    this.snaps.forceKeyframe(); // the newcomer gets everyone on the next tick
    this.send(p, { t: 'room_settings', s: this.settings });
    this.broadcastRoster();
    if (this.defusal) {
      this.defusal.sendLoadout(p);
      this.send(p, { t: 'round', r: this.defusal.stateFor(p) });
    }
    if (this.autoTick) this.timer ??= setInterval(() => this.tick(), 1000 / SNAPSHOT_HZ);
  }

  private leave(conn: Connection): void {
    const p = this.players.get(conn.id);
    if (!p || p.conn !== conn) return; // stale close after a reconnect
    this.defusal?.onLeave(p);
    this.players.delete(p.id);
    if (this.hostId === p.id) this.hostId = this.players.keys().next().value ?? '';
    if (this.players.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.broadcastRoster();
  }

  /** Host only. A rejected or no-op change re-sends the current rules so the sender's menu snaps back. */
  private changeSettings(p: Player, host: boolean, patch: unknown): void {
    const next = hostSettings(patch, this.settings); // admin-locked settings stay as they are
    if (!host || sameSettings(next, this.settings)) return this.send(p, { t: 'room_settings', s: this.settings });
    const restart = this.mode === 'defusal' && next.roundsToWin !== this.settings.roundsToWin;
    this.settings = next;
    this.broadcast({ t: 'room_settings', s: next });
    if (restart) this.resetMatch(); // a new match length starts a fresh match (scores 0–0)
  }

  private setMode(mode: MatchMode): void {
    this.mode = mode;
    this.resetMatch();
  }

  /** New mode or map: fresh teams / scores / Defusal match, everyone respawned on the active map. */
  private resetMatch(): void {
    this.flashes.clear();
    let i = 0;
    for (const p of this.players.values()) {
      p.team = i++ % 2 === 0 ? 'red' : 'blue';
      p.kills = p.deaths = 0;
    }
    const solo = this.defusal?.solo ?? false; // host's 1-player test toggle survives a map switch
    this.defusal = this.mode === 'defusal' ? new Defusal(this) : null;
    if (solo) this.defusal?.setSolo(true);
    this.broadcastRoster(); // carries the map id: clients load the map before the respawns below
    for (const p of this.players.values()) this.respawn(p, true);
    if (this.defusal) for (const p of this.players.values()) this.defusal.sendLoadout(p);
  }

  private placeAtSpawn(p: Player, fixed = false): void {
    const others = [...this.players.values()].filter((o) => o !== p && o.alive);
    const ffa = this.mode === 'ffa';
    const best = pickSpawn({
      map: this.map, mode: this.mode, team: p.team, fixed,
      enemies: others.filter((o) => ffa || o.team !== p.team), mates: ffa ? [] : others.filter((o) => o.team === p.team),
    });
    p.p = [...best.pos];
    p.yaw = best.yaw;
    p.stateAt = this.now();
    p.lag.reset(p.stateAt, p.p); // fresh path: no rewinding across a spawn
    anchorAt(p.guard, p.p, p.stateAt); // speed guard restarts here (round reset / map change too)
  }

  private freeSlot(): number {
    const used = new Set([...this.players.values()].map((o) => o.slot));
    for (let i = 0; i < MAX_SLOTS; i++) if (!used.has(i)) return i;
    return MAX_SLOTS - 1;
  }

  /** 20 Hz: respawns, snapshot, flashbang fuses, Defusal round loop. */
  tick(): void {
    const now = this.now();
    for (const p of this.players.values()) if (!p.alive && now >= p.respawnAt) this.respawn(p);
    const frame = buildSnapshot(this.players.values(), now, this.epoch, this.snaps).buf; // binary, deltas only
    for (const p of this.players.values()) p.conn.send(frame);
    for (const u of this.flashes.due(now)) detonate(this, u);
    this.defusal?.tick(now);
    if (now - this.lastRoster > 2000) this.broadcastRoster(); // refresh pings
  }

  // ---------- messaging ----------

  private roster(): RosterEntry[] {
    return [...this.players.values()].map((p) => ({
      id: p.id, name: p.name, team: p.team, kills: p.kills, deaths: p.deaths, ping: p.ping, slot: p.slot,
      accent: accentFor(this.players.values(), p, this.mode),
    }));
  }

  private teamCounts(): Record<Team, number> {
    const c = { red: 0, blue: 0 };
    for (const p of this.players.values()) c[p.team]++;
    return c;
  }

  private broadcastRoster(): void {
    this.lastRoster = this.now();
    this.broadcast({ t: 'roster', mode: this.mode, map: this.map.id, hostId: this.hostId, roster: this.roster() });
  }
}
