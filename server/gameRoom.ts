/**
 * One instance per room code (in memory). Holds authoritative HP, scores,
 * teams and respawns. Movement is client-authoritative (sanity-checked);
 * shots are client-reported and re-validated here against a short history
 * of the target's positions (lightweight lag compensation) + world occlusion.
 */

/** Transport-agnostic socket handle (the Node `ws` server adapts to this). */
export interface Connection { readonly id: string; send(data: string): void; close(code: number, reason: string): void }
import { MAP, type SpawnPoint, type Vec3 } from '../src/mapData';
import { castRay, rayBox, type HitPart } from '../src/hitscan';
import { hitboxesFor } from '../src/hitboxes';
import { WEAPONS, type WeaponId } from '../src/weaponDefs';
import { PLAYER_CFG } from '../src/playerController';
import {
  MAX_HP, MAX_PLAYERS, RESPAWN_MS, SNAPSHOT_HZ, decode, encode, isVec3, sanitizeName,
  type ClientMsg, type MatchMode, type RosterEntry, type ServerMsg, type SnapPlayer, type Team,
} from '../src/protocol';

const HISTORY_MS = 600; // how far back a shot may be validated (≈ RTT + interp delay)
const HIT_TOLERANCE = 0.25; // hitbox inflation (m) for interpolation / timing error
const MAX_ORIGIN_ERROR = 1.5; // shot origin vs last known eye position (m)

interface Sample { t: number; p: Vec3; c: boolean }

interface Player {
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
  history: Sample[];
  respawnAt: number;
  lastShot: number;
  stateAt: number; // server receive time of p (snapshot sample timestamp)
}

export class GameRoom {
  private players = new Map<string, Player>();
  private mode: MatchMode = 'ffa';
  private hostId = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRoster = 0;
  private readonly conns = new Set<Connection>();

  /** `onEmpty` fires once the last socket closes; the owner then drops the room. */
  constructor(readonly code: string, private readonly onEmpty: (room: GameRoom) => void) {}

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
    switch (m.t) {
      case 'state': return this.onState(p, m);
      case 'shot': return this.onShot(p, m);
      case 'ping':
        if (typeof m.rtt === 'number') p.ping = Math.max(0, Math.min(9999, Math.round(m.rtt)));
        return this.send(conn, { t: 'pong', ts: m.ts });
      case 'mode':
        if (p.id === this.hostId && (m.mode === 'ffa' || m.mode === 'tdm') && m.mode !== this.mode) this.setMode(m.mode);
        return;
      case 'team':
        if (this.mode !== 'tdm') return;
        p.team = p.team === 'red' ? 'blue' : 'red';
        this.kill(p); // switching team costs a respawn, no death counted
        p.deaths = Math.max(0, p.deaths - 1);
        return this.broadcastRoster();
    }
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
    this.onEmpty(this);
  }

  // ---------- membership ----------

  private join(conn: Connection, rawName: unknown): void {
    const existing = this.players.get(conn.id);
    if (!existing && this.players.size >= MAX_PLAYERS) {
      this.send(conn, { t: 'full' });
      conn.close(4000, 'room full');
      return;
    }
    const counts = this.teamCounts();
    const team: Team = existing?.team ?? (counts.red <= counts.blue ? 'red' : 'blue');
    const p: Player = {
      conn, id: conn.id, name: sanitizeName(rawName), team, hp: MAX_HP, alive: true, life: 1,
      kills: existing?.kills ?? 0, deaths: existing?.deaths ?? 0, ping: 0,
      p: [0, 0, 0], yaw: 0, pitch: 0, c: false, w: 'rifle', history: [], respawnAt: 0, lastShot: 0, stateAt: 0,
    };
    this.players.set(p.id, p);
    if (!this.hostId || !this.players.has(this.hostId)) this.hostId = p.id;
    this.placeAtSpawn(p);
    this.send(conn, {
      t: 'welcome', id: p.id, spawn: { p: p.p, yaw: p.yaw, life: p.life }, mode: this.mode,
      hostId: this.hostId, roster: this.roster(),
    });
    this.broadcastRoster();
    this.timer ??= setInterval(() => this.tick(), 1000 / SNAPSHOT_HZ);
  }

  private leave(conn: Connection): void {
    const p = this.players.get(conn.id);
    if (!p || p.conn !== conn) return; // stale close after a reconnect
    this.players.delete(p.id);
    if (this.hostId === p.id) this.hostId = this.players.keys().next().value ?? '';
    if (this.players.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.broadcastRoster();
  }

  private setMode(mode: MatchMode): void {
    this.mode = mode;
    let i = 0;
    for (const p of this.players.values()) {
      p.team = i++ % 2 === 0 ? 'red' : 'blue';
      p.kills = p.deaths = 0;
      this.respawn(p);
    }
    this.broadcastRoster();
  }

  // ---------- gameplay ----------

  private onState(p: Player, m: Extract<ClientMsg, { t: 'state' }>): void {
    if (!p.alive || m.life !== p.life || !isVec3(m.p)) return;
    const { x: hx, z: hz } = MAP.halfExtents;
    if (Math.abs(m.p[0]) > hx + 1 || Math.abs(m.p[2]) > hz + 1 || m.p[1] < -40 || m.p[1] > 20) return;
    p.p = m.p;
    p.yaw = Number(m.y) || 0;
    p.pitch = Number(m.x) || 0;
    p.c = m.c === 1;
    p.w = m.w in WEAPONS ? m.w : 'rifle';
    const now = Date.now();
    p.stateAt = now;
    p.history.push({ t: now, p: m.p, c: p.c });
    while (p.history.length && p.history[0].t < now - HISTORY_MS) p.history.shift();
  }

  private onShot(s: Player, m: Extract<ClientMsg, { t: 'shot' }>): void {
    const def = WEAPONS[m.w];
    if (!s.alive || !def || !isVec3(m.o) || !isVec3(m.d)) return;
    const len = Math.hypot(m.d[0], m.d[1], m.d[2]);
    if (len < 0.5 || len > 1.5) return;
    const d: Vec3 = [m.d[0] / len, m.d[1] / len, m.d[2] / len];
    const now = Date.now();
    if (now - s.lastShot < def.fireInterval * 1000 * 0.5) return; // allow network clumping
    s.lastShot = now;
    const eyeY = s.p[1] + (s.c ? PLAYER_CFG.crouchEye : PLAYER_CFG.standEye);
    if (Math.hypot(m.o[0] - s.p[0], m.o[1] - eyeY, m.o[2] - s.p[2]) > MAX_ORIGIN_ERROR) return;

    const shot = encode({ t: 'shot', id: s.id, o: m.o, d, w: def.id } satisfies ServerMsg);
    for (const p of this.players.values()) if (p !== s) p.conn.send(shot);
    if (!m.hit) return;

    const t = this.players.get(m.hit.id);
    if (!t || !t.alive || t.id === s.id) return;
    if (this.mode === 'tdm' && t.team === s.team) return;
    const part = this.validateHit(m.o, d, def.range, t, m.hit.part === 'head' ? 'head' : 'body');
    if (!part) return;

    const head = part === 'head';
    const dmg = Math.round(def.damage * (head ? def.headMultiplier : 1));
    t.hp = Math.max(0, t.hp - dmg);
    this.broadcastMsg({ t: 'hit', shooter: s.id, target: t.id, dmg, head, hp: t.hp, from: m.o });
    if (t.hp <= 0) {
      this.kill(t);
      s.kills++;
      this.broadcastMsg({ t: 'kill', killer: s.id, victim: t.id, w: def.id, head });
      this.broadcastRoster();
    }
  }

  /** Re-cast the shot against the target's recent positions; returns confirmed part or null. */
  private validateHit(o: Vec3, d: Vec3, range: number, t: Player, claimed: HitPart): HitPart | null {
    const wall = castRay(o, d, range, MAP.boxes, []);
    const maxT = wall ? wall.t : range;
    const samples: Sample[] = t.history.length ? t.history : [{ t: Date.now(), p: t.p, c: t.c }];
    let best: HitPart | null = null;
    for (const s of samples) {
      for (const hb of hitboxesFor(t.id, s.p, s.c, HIT_TOLERANCE)) {
        const h = rayBox(o, d, hb.min, hb.max);
        if (!h || h.t > maxT) continue;
        if (hb.part === claimed) return claimed;
        best ??= hb.part;
      }
    }
    return best;
  }

  private kill(p: Player): void {
    p.alive = false;
    p.hp = 0;
    p.deaths++;
    p.respawnAt = Date.now() + RESPAWN_MS;
  }

  private respawn(p: Player): void {
    p.alive = true;
    p.hp = MAX_HP;
    p.life++;
    p.history = [];
    this.placeAtSpawn(p);
    this.broadcastMsg({ t: 'spawn', id: p.id, spawn: { p: p.p, yaw: p.yaw, life: p.life }, hp: p.hp });
  }

  /** Spawn point that maximizes distance to the nearest living enemy. */
  private placeAtSpawn(p: Player): void {
    const pool: SpawnPoint[] = this.mode === 'tdm' ? MAP.teamSpawns[p.team] : MAP.ffaSpawns;
    const enemies = [...this.players.values()].filter(
      (o) => o !== p && o.alive && (this.mode === 'ffa' || o.team !== p.team),
    );
    let best = pool[Math.floor(Math.random() * pool.length)];
    let bestScore = -1;
    if (enemies.length) {
      for (const s of pool) {
        let near = Infinity;
        for (const e of enemies) near = Math.min(near, Math.hypot(s.pos[0] - e.p[0], s.pos[2] - e.p[2]));
        if (near > bestScore) { bestScore = near; best = s; }
      }
    }
    p.p = [...best.pos];
    p.yaw = best.yaw;
    p.stateAt = Date.now();
  }

  private tick(): void {
    const now = Date.now();
    const snap: SnapPlayer[] = [];
    for (const p of this.players.values()) {
      if (!p.alive && now >= p.respawnAt) this.respawn(p);
      snap.push({ id: p.id, p: p.p, y: p.yaw, x: p.pitch, c: p.c ? 1 : 0, w: p.w, a: p.alive ? 1 : 0, t: p.stateAt || now });
    }
    this.broadcastMsg({ t: 'snap', time: now, players: snap });
    if (now - this.lastRoster > 2000) this.broadcastRoster(); // refresh pings
  }

  // ---------- messaging ----------

  private roster(): RosterEntry[] {
    return [...this.players.values()].map((p) => ({
      id: p.id, name: p.name, team: p.team, kills: p.kills, deaths: p.deaths, ping: p.ping,
    }));
  }

  private teamCounts(): Record<Team, number> {
    const c = { red: 0, blue: 0 };
    for (const p of this.players.values()) c[p.team]++;
    return c;
  }

  private broadcastRoster(): void {
    this.lastRoster = Date.now();
    this.broadcastMsg({ t: 'roster', mode: this.mode, hostId: this.hostId, roster: this.roster() });
  }

  private broadcastMsg(m: ServerMsg): void {
    const data = encode(m);
    for (const p of this.players.values()) p.conn.send(data);
  }

  private send(conn: Connection, m: ServerMsg): void {
    conn.send(encode(m));
  }
}
