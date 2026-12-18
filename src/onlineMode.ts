/**
 * Online room mode. Local movement is fully client-predicted; we stream our
 * transform at 20 Hz, render others 100 ms in the past, and report hits that
 * the server re-validates before applying damage. Never pauses on ESC.
 */
import type { Game, GameMode } from './game';
import type { HitTarget, RayHit } from './hitscan';
import type { ShotFired } from './weapons';
import { WEAPONS } from './weaponDefs';
import { RoomNetwork, type NetworkInterface } from './networkInterface';
import { RemotePlayers } from './remotePlayers';
import { MultiHud } from './hudMulti';
import { WAKING_TEXT } from './lobby';
import {
  INTERP_DELAY_MS, MAX_HP, RESPAWN_MS, SEND_HZ,
  type MatchMode, type RosterEntry, type ServerMsg, type SpawnInfo, type Team,
} from './protocol';

const TICKS_PER_SEND = Math.round(60 / SEND_HZ); // 3 at 20 Hz

export class OnlineMode implements GameMode {
  readonly pausesOnMenu = false;
  localId = '';
  hostId = '';
  matchMode: MatchMode = 'ffa';
  roster: RosterEntry[] = [];
  /** Called when roster / mode / host changes (pause menu refresh). */
  onRoomChange: (() => void) | null = null;
  /** Called on unrecoverable errors (room full) → back to lobby. */
  onFatal: ((msg: string) => void) | null = null;

  private readonly net: NetworkInterface = new RoomNetwork();
  private readonly remotes: RemotePlayers;
  private readonly mhud = new MultiHud();
  private alive = false;
  private life = 0;
  private sendTicks = 0; // counts 60 Hz ticks; send every TICKS_PER_SEND
  private clockOffset: number | null = null; // serverTime - performance.now()
  private kills = 0;
  private deaths = 0;
  private unsubs: (() => void)[] = [];

  constructor(private readonly game: Game, readonly room: string, name: string) {
    this.remotes = new RemotePlayers(game.scene);
    this.mhud.show(true);
    this.mhud.health(MAX_HP);
    this.mhud.status(`Connecting to room ${room}…`);
    game.hud.statsText('');
    this.unsubs.push(
      this.net.onMessage((m) => this.handle(m)),
      this.net.onStatus((s) => {
        if (s === 'waking') this.mhud.status(WAKING_TEXT);
        else if (s === 'connecting' && this.localId) this.mhud.status('Connection lost — reconnecting…');
      }),
    );
    this.net.connect(room, name);
  }

  get canAct(): boolean { return this.alive; }

  get isHost(): boolean { return this.localId !== '' && this.localId === this.hostId; }

  get localTeam(): Team | null {
    return this.roster.find((r) => r.id === this.localId)?.team ?? null;
  }

  setMatchMode(mode: MatchMode): void { this.net.send({ t: 'mode', mode }); }
  switchTeam(): void { this.net.send({ t: 'team' }); }

  hitTargets(): HitTarget[] {
    return this.remotes.hitTargets(this.matchMode, this.localTeam);
  }

  onShot(shot: ShotFired, hit: RayHit | null): void {
    const target = hit?.target;
    this.net.send({
      t: 'shot', o: shot.origin, d: shot.dir, w: shot.weapon.id,
      hit: target ? { id: target.id, part: target.part } : undefined,
    });
  }

  tick(_dt: number): void {
    // Integer tick counting (not float accumulation) → exactly 20 Hz: one packet every 3 ticks.
    if (++this.sendTicks < TICKS_PER_SEND) return;
    this.sendTicks = 0;
    if (!this.alive) return;
    const p = this.game.player;
    this.net.send({
      t: 'state', life: this.life, p: [p.pos[0], p.pos[1], p.pos[2]], y: p.yaw, x: p.pitch,
      c: p.crouched ? 1 : 0, w: this.game.weapons.current,
    });
  }

  frame(dt: number): void {
    if (this.clockOffset !== null) {
      this.remotes.update(performance.now() + this.clockOffset - INTERP_DELAY_MS, dt);
    }
    this.mhud.frame(dt);
    const showBoard = this.game.input.isDown('Tab');
    this.mhud.scoreboard(showBoard, this.roster, this.matchMode, this.localId, this.room);
  }

  statusText(): string {
    return `room ${this.room} · ping ${Math.round(this.net.rtt)} ms`;
  }

  dispose(): void {
    for (const u of this.unsubs) u();
    this.net.disconnect();
    this.remotes.dispose();
    this.mhud.show(false);
    this.game.hud.statsText('');
  }

  // ---------- server messages ----------

  private handle(m: ServerMsg): void {
    switch (m.t) {
      case 'welcome':
        this.localId = m.id;
        this.mhud.status(null);
        this.applyRoster(m.roster, m.mode, m.hostId);
        this.spawnSelf(m.spawn, MAX_HP);
        return;
      case 'roster':
        return this.applyRoster(m.roster, m.mode, m.hostId);
      case 'snap': {
        const sample = m.time - performance.now();
        // Track the fastest-arriving packets (least delayed), drift slowly otherwise.
        if (this.clockOffset === null) this.clockOffset = sample;
        else this.clockOffset += (sample - this.clockOffset) * (sample > this.clockOffset ? 0.3 : 0.02);
        this.remotes.pushSnapshot(m.time, m.players, this.localId);
        return;
      }
      case 'shot': {
        const pos = this.remotes.position(m.id);
        const me = this.game.player.pos;
        const dist = pos ? Math.hypot(pos[0] - me[0], pos[2] - me[2]) : 30;
        this.game.sfx.gunshot(m.w, 1 / (1 + dist / 12));
        return;
      }
      case 'hit':
        if (m.shooter === this.localId) {
          this.game.hud.hitmarker(m.head, m.hp <= 0);
          this.game.sfx.hit(m.head);
        }
        if (m.target === this.localId) {
          this.mhud.health(m.hp);
          const p = this.game.player;
          const world = Math.atan2(-(m.from[0] - p.pos[0]), -(m.from[2] - p.pos[2]));
          this.mhud.damage(world - p.yaw);
          this.game.sfx.hurt();
        }
        return;
      case 'kill': {
        const name = (id: string) => this.roster.find((r) => r.id === id)?.name ?? '?';
        const team = (id: string) => (this.matchMode === 'tdm' ? this.roster.find((r) => r.id === id)?.team ?? null : null);
        const mine = m.killer === this.localId || m.victim === this.localId;
        this.mhud.kill({
          killer: name(m.killer), killerTeam: team(m.killer), victim: name(m.victim), victimTeam: team(m.victim),
          weapon: WEAPONS[m.w]?.name.split(' ')[0] ?? m.w, head: m.head, mine,
        });
        if (m.killer === this.localId) this.game.sfx.kill();
        if (m.victim === this.localId) {
          this.alive = false;
          this.mhud.health(0);
          this.mhud.death(m.killer === this.localId ? '' : name(m.killer), RESPAWN_MS);
        }
        return;
      }
      case 'spawn':
        if (m.id === this.localId) this.spawnSelf(m.spawn, m.hp);
        return;
      case 'full':
        this.onFatal?.(`Room ${this.room} is full (10 players max).`);
        return;
    }
  }

  private spawnSelf(s: SpawnInfo, hp: number): void {
    this.life = s.life;
    this.alive = true;
    this.mhud.health(hp);
    this.mhud.alive();
    this.game.respawn({ pos: s.p, yaw: s.yaw });
    this.sendTicks = TICKS_PER_SEND; // announce new position on the next tick
  }

  private applyRoster(roster: RosterEntry[], mode: MatchMode, hostId: string): void {
    this.roster = roster;
    this.matchMode = mode;
    this.hostId = hostId;
    this.remotes.setRoster(roster, mode, this.localId);
    const me = roster.find((r) => r.id === this.localId);
    if (me) {
      this.kills = me.kills;
      this.deaths = me.deaths;
      this.game.hud.statsText(`${mode.toUpperCase()} · K ${this.kills} · D ${this.deaths}`);
    }
    this.onRoomChange?.();
  }
}
