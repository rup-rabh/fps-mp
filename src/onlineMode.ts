/**
 * Online room mode. Local movement is fully client-predicted; we stream our
 * transform at 20 Hz as 13-byte binary moves, render others an adaptive 50–140 ms
 * in the past (netClock.ts), and report hits that the server re-validates
 * (rewound to what we saw) before applying damage. Never pauses on ESC.
 */
import type { Game, GameMode } from './game';
import type { HitTarget, RayHit } from './hitscan';
import type { MapId, Vec3 } from './mapData';
import type { ShotFired } from './weapons';
import { SLOTS, WEAPONS, type GrenadeId } from './weaponDefs';
import { encodeMove } from './binaryProtocol';
import { SnapFeed } from './netClock';
import { RoomNetwork, type NetworkInterface } from './networkInterface';
import { RemotePlayers } from './remotePlayers';
import { MultiHud } from './hudMulti';
import { WAKING_TEXT } from './lobby';
import {
  MAX_HP, RESPAWN_MS, SEND_HZ, isVec3,
  type ClientMsg, type MatchMode, type RosterEntry, type ServerMsg, type SpawnInfo, type Team,
} from './protocol';
import { DefusalClient, type DefusalHost } from './defusalClient';
import { getMap, isMapId } from './maps';
import type { CamPose } from './spectate';
import { sanitizeSettings, type RoomSettings } from './presets';
import { StepTracker } from './footsteps';
import type { RadarInfo } from './radar';

const TICKS_PER_SEND = Math.round(60 / SEND_HZ); // 3 at 20 Hz

export class OnlineMode implements GameMode {
  readonly pausesOnMenu = false;
  readonly autoDetonate = false;
  localId = '';
  hostId = '';
  matchMode: MatchMode = 'ffa';
  roster: RosterEntry[] = [];
  /** Called when roster / mode / host changes (pause menu refresh). */
  onRoomChange: (() => void) | null = null;
  /** Chat line received (rendered by chat.ts). */
  onChat: ((m: Extract<ServerMsg, { t: 'chat' }>) => void) | null = null;
  /** Called on unrecoverable errors (room full) → back to lobby. */
  onFatal: ((msg: string) => void) | null = null;

  private readonly net: NetworkInterface = new RoomNetwork();
  private readonly remotes: RemotePlayers;
  private readonly mhud = new MultiHud();
  private alive = false;
  private life = 0;
  private sendTicks = 0; // counts 60 Hz ticks; send every TICKS_PER_SEND
  private readonly feed = new SnapFeed(); // binary snapshots → remote samples, server clock
  private kills = 0;
  private deaths = 0;
  private unsubs: (() => void)[] = [];
  private dz: DefusalClient | null = null; // Bomb Defusal presentation (null in FFA / TDM)
  private readonly steps = new StepTracker(); // remote footsteps

  constructor(private readonly game: Game, readonly room: string, name: string) {
    this.remotes = new RemotePlayers(game.scene);
    this.mhud.show(true);
    this.mhud.health(MAX_HP);
    this.mhud.status(`Connecting to room ${room}…`);
    game.hud.statsText('');
    this.unsubs.push(
      this.net.onMessage((m) => this.handle(m)),
      this.net.onBinary((buf, at) => {
        const f = this.feed.onFrame(buf, at);
        if (f) this.remotes.pushSnapshot(f.time, f.players, this.localId);
      }),
      this.net.onStatus((s) => {
        if (s === 'waking') this.mhud.status(WAKING_TEXT);
        else if (s === 'connecting' && this.localId) this.mhud.status('Connection lost — reconnecting…');
      }),
    );
    this.net.connect(room, name);
  }

  get canAct(): boolean { return this.alive; }
  get frozen(): boolean { return this.dz?.frozen ?? false; }
  get menuSuppressed(): boolean { return this.dz?.menuOpen ?? false; }
  get isAlive(): boolean { return this.alive; }
  get soloTest(): boolean { return this.dz?.r?.solo ?? false; }

  camera(): CamPose | null { return this.dz?.camera() ?? null; }
  onKey(code: string): boolean { return this.dz?.onKey(code) ?? false; }
  setSolo(on: boolean): void { this.net.send({ t: 'solo', on }); }
  serverNow(): number { return this.feed.clock.serverNow(performance.now()); }
  send(m: ClientMsg): void { this.net.send(m); }
  sendChat(text: string, team: boolean): void { this.net.send({ t: 'chat', text, team: team ? 1 : undefined }); }
  radar(): RadarInfo { return this.remotes.radar(this.matchMode, this.localTeam, this.localId, this.game.player.pos, this.dz?.r ?? null); }

  get isHost(): boolean { return this.localId !== '' && this.localId === this.hostId; }

  get localTeam(): Team | null {
    return this.roster.find((r) => r.id === this.localId)?.team ?? null;
  }

  setMatchMode(mode: MatchMode): void { this.net.send({ t: 'mode', mode }); }
  setMap(map: MapId): void { this.net.send({ t: 'map', map }); }
  switchTeam(): void { this.net.send({ t: 'team' }); }
  /** Host: change room rules (the server validates and broadcasts `room_settings`). */
  setSettings(s: Partial<RoomSettings>): void { this.net.send({ t: 'settings', s }); }

  hitTargets(): HitTarget[] {
    return this.remotes.hitTargets(this.matchMode, this.localTeam);
  }

  onShot(shot: ShotFired, hit: RayHit | null): void {
    const target = hit?.target;
    this.net.send({
      t: 'shot', o: shot.origin, d: shot.dir, w: shot.weapon.id, h: shot.heavy ? 1 : undefined,
      hit: target ? { id: target.id, part: target.part } : undefined,
    });
    // Instant feedback against what we SEE (masks ping). The server still decides damage.
    if (target) {
      this.game.hud.hitmarker('predict');
      this.game.sfx.tick();
    }
  }

  onThrow(origin: Vec3, dir: Vec3, kind: GrenadeId): void {
    this.net.send({ t: 'throw', o: origin, d: dir, g: kind === 'flash' ? undefined : kind });
  }

  tick(_dt: number): void {
    // Integer tick counting (not float accumulation) → exactly 20 Hz: one packet every 3 ticks.
    this.dz?.tick();
    if (++this.sendTicks < TICKS_PER_SEND) return;
    this.sendTicks = 0;
    if (!this.alive) return;
    const p = this.game.player, w = this.game.weapons;
    this.net.sendBinary(encodeMove({
      p: p.pos, yaw: p.yaw, pitch: p.pitch, crouch: p.crouched, scoped: w.ads || w.zoom > 0,
      moving: p.horizontalSpeed > 0.5, weapon: Math.max(0, SLOTS.indexOf(w.current)), life: this.life,
    }));
  }

  frame(dt: number): void {
    const clock = this.feed.clock;
    this.net.interpMs = clock.totalDelay; // reported with pings: the server rewinds shots by this + rtt/2
    if (clock.ready) {
      this.remotes.update(clock.renderTime(performance.now()), dt);
      this.remotes.footsteps(dt, this.steps, (p) => this.game.sfx.footstepAt(p));
    }
    this.mhud.frame(dt);
    this.dz?.frame(dt);
    const showBoard = this.game.input.isDown('Tab');
    this.mhud.scoreboard(showBoard, this.roster, this.matchMode, this.localId, this.room);
  }

  statusText(): string {
    return `room ${this.room} · ping ${Math.round(this.net.rtt)} ms`;
  }

  dispose(): void {
    for (const u of this.unsubs) u();
    this.net.disconnect();
    this.dz?.dispose();
    this.dz = null;
    this.remotes.dispose();
    this.mhud.show(false);
    this.game.hud.statsText('');
  }

  // ---------- server messages ----------

  private handle(m: ServerMsg): void {
    if (this.dz?.handle(m) || this.game.util.handle(m, this.localId, this.serverNow())) return;
    switch (m.t) {
      case 'welcome':
        this.localId = m.id;
        this.feed.setEpoch(m.epoch);
        this.mhud.status(null);
        this.applyRoster(m.roster, m.mode, m.hostId, m.map);
        this.spawnSelf(m.spawn, MAX_HP);
        if (m.alive === 0) this.setDead(); // joined mid-round in Defusal: spectate until the next round
        return;
      case 'roster':
        return this.applyRoster(m.roster, m.mode, m.hostId, m.map);
      case 'pos': // the server refused a move (speed guard): back to where it has us
        if (m.life === this.life && isVec3(m.p)) this.game.player.teleport(m.p);
        return;
      case 'shot': {
        if (!isVec3(m.o)) return;
        if (m.w === 'knife') return this.game.sfx.swishAt(m.h === 1, m.o);
        this.game.sfx.gunshotAt(m.w, m.o); // panned, distance-muffled, wall-occluded
        this.remotes.fired(m.id);
        if (isVec3(m.e)) this.game.remoteTracer(this.remotes.muzzle(m.id) ?? m.o, m.e);
        return;
      }
      case 'hit':
        if (m.shooter === this.localId) {
          // Server confirmation: bright red on kill, red + dink on headshot.
          this.game.hud.hitmarker(m.hp <= 0 ? 'kill' : m.head ? 'head' : 'hit');
          if (m.head) this.game.sfx.hit(true);
          if (m.head && this.game.fx.wantsDink()) this.game.sfx.dink();
        }
        if (m.target === this.localId) {
          this.mhud.health(m.hp);
          const p = this.game.player;
          const world = Math.atan2(-(m.from[0] - p.pos[0]), -(m.from[2] - p.pos[2]));
          this.mhud.damage(world - p.yaw);
          this.game.sfx.hurt();
          if (m.tag === 1) p.tag(); // Valorant tagging (server-decided)
        }
        return;
      case 'kill': {
        const name = (id: string) => this.roster.find((r) => r.id === id)?.name ?? '?';
        const team = (id: string) => (this.matchMode !== 'ffa' ? this.roster.find((r) => r.id === id)?.team ?? null : null);
        const mine = m.killer === this.localId || m.victim === this.localId;
        this.mhud.kill({
          killer: name(m.killer), killerTeam: team(m.killer), victim: name(m.victim), victimTeam: team(m.victim),
          weapon: WEAPONS[m.w]?.name.split(' ')[0] ?? m.w, head: m.head, mine,
        });
        if (m.killer === this.localId) this.game.sfx.kill();
        if (m.victim === this.localId) {
          this.setDead();
          if (!this.dz || this.dz.warmup) this.mhud.death(m.killer === this.localId ? '' : name(m.killer), RESPAWN_MS);
        }
        return;
      }
      case 'spawn':
        if (m.id === this.localId) this.spawnSelf(m.spawn, m.hp);
        return;
      case 'chat':
        return this.onChat?.(m);
      case 'room_settings':
        this.game.setRules(sanitizeSettings(m.s));
        this.onRoomChange?.();
        return;
      case 'full':
        this.onFatal?.(`Room ${this.room} is full (10 players max).`);
        return;
      case 'denied': // server caps / maintenance / admin closed the room
        this.onFatal?.(m.reason);
        return;
      case 'notice': return showNotice(m.text);
    }
  }

  private dzHost(): DefusalHost {
    const self = this; // live getters: the client always sees current roster / alive state
    return {
      game: this.game, remotes: this.remotes,
      get localId() { return self.localId; }, get roster() { return self.roster; }, get alive() { return self.alive; },
      send: (m) => this.net.send(m), serverNow: () => this.serverNow(),
    };
  }

  private setDead(): void {
    this.alive = false;
    this.mhud.health(0);
  }

  private spawnSelf(s: SpawnInfo, hp: number): void {
    this.life = s.life;
    this.alive = true;
    this.mhud.health(hp);
    this.mhud.alive();
    this.game.respawn({ pos: s.p, yaw: s.yaw });
    this.sendTicks = TICKS_PER_SEND; // announce new position on the next tick
  }

  private applyRoster(roster: RosterEntry[], mode: MatchMode, hostId: string, map: MapId): void {
    if (isMapId(map) && map !== this.game.map.id) { // host switched map: rebuild before the respawns arrive
      this.game.setMap(getMap(map));
    }
    this.roster = roster;
    this.feed.setRoster(roster);
    this.matchMode = mode;
    this.hostId = hostId;
    if (mode === 'defusal' && !this.dz) this.dz = new DefusalClient(this.dzHost());
    else if (mode !== 'defusal' && this.dz) {
      this.dz.dispose();
      this.dz = null;
    }
    this.remotes.setRoster(roster, mode, this.localId);
    const me = roster.find((r) => r.id === this.localId);
    if (me) {
      this.kills = me.kills;
      this.deaths = me.deaths;
      const label = mode === 'defusal' ? `DEFUSAL · ${me.team === 'red' ? 'T' : 'CT'}` : mode.toUpperCase();
      this.game.hud.statsText(`${label} · K ${this.kills} · D ${this.deaths}`);
    }
    this.onRoomChange?.();
  }
}

/** Server-wide admin banner (top centre, 10 s). */
function showNotice(text: string): void {
  const el = document.getElementById('notice');
  if (!el) return;
  el.textContent = text;
  el.style.display = 'block';
  clearTimeout(Number(el.dataset.timer));
  el.dataset.timer = String(setTimeout(() => { el.style.display = 'none'; }, 10_000));
}
