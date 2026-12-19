/** Offline Practice: the single-player bot arena (pauses on ESC). All weapons work on bots. */
import type { Vec3 } from './mapData';
import { BotManager } from './bots';
import type { RadarInfo } from './radar';
import type { Game, GameMode } from './game';
import type { HitTarget, RayHit } from './hitscan';
import type { ShotFired } from './weapons';
import { hitDamage, isBackstab } from './weaponDefs';
import { StepTracker } from './footsteps';
import { heDamage } from './utilityRules';
import { scaleDamage } from './tuning';

const BOT_YAW = 0; // bots face -Z (their visor side)

export class OfflineMode implements GameMode {
  readonly pausesOnMenu = true;
  readonly canAct = true;
  readonly autoDetonate = true;
  readonly localId = '';
  private readonly bots: BotManager;
  private score = { kills: 0, shots: 0, hits: 0, heads: 0 };
  private readonly steps = new StepTracker(); // bot footsteps, same rules as remote players

  constructor(private readonly game: Game) {
    this.bots = new BotManager(game.scene, game.map.botSpawns);
    game.respawn(game.map.playerSpawns[0]);
    game.hud.stats(0, 0, 0, 0);
  }

  /** Bots are always enemies; they never fire, so the radar shows them only in line of sight. */
  radar(): RadarInfo {
    const blips = this.bots.bots.filter((b) => b.alive).map((b) => ({ id: b.id, p: b.pos, mate: false, shotAt: -Infinity }));
    return { blips, bomb: null, side: null, team: null };
  }

  hitTargets(): HitTarget[] {
    return this.bots.hitTargets();
  }

  onShot(shot: ShotFired, hit: RayHit | null): void {
    const s = this.score;
    const melee = shot.weapon.kind === 'melee';
    if (!melee) s.shots++;
    if (hit?.target) {
      const head = hit.target.part === 'head';
      const bot = this.bots.bots.find((b) => b.id === hit.target!.id);
      const back = melee && shot.heavy && !!bot && isBackstab(this.game.player.pos, bot.pos, BOT_YAW);
      const damage = scaleDamage(this.game.rules, shot.weapon.id, hitDamage(shot.weapon, head, shot.heavy, back, hit.t));
      const res = this.bots.damage(hit.target.id, damage);
      if (res) {
        if (!melee) s.hits++;
        if (head && !melee) s.heads++;
        if (res.killed) s.kills++;
        const { hud, sfx } = this.game;
        sfx.tick();
        // Offline damage is local, so "confirmation" is immediate.
        hud.hitmarker(res.killed ? 'kill' : head && !melee ? 'head' : 'hit');
        if (head && !melee) sfx.hit(true);
        if (head && !melee && this.game.fx.wantsDink()) sfx.dink();
        if (res.killed) sfx.kill();
        const tag = back ? 'BACKSTAB ' : head && !melee ? 'HEADSHOT ' : '';
        hud.log(`${tag}${hit.target.id} −${damage}${res.killed ? ' · KILLED' : ` · ${res.health} hp`}`, tag ? 'head' : '');
      }
    }
    this.game.hud.stats(s.kills, s.shots, s.hits, s.heads);
  }

  onThrow(): void { /* the local grenade detonates itself */ }

  /** Your HE went off: same falloff + wall rule as the server. */
  onBlast(p: Vec3): void {
    for (const b of this.bots.bots) {
      const dmg = b.alive ? scaleDamage(this.game.rules, 'he', heDamage(p, b.pos, this.game.map.boxes)) : 0;
      const res = dmg > 0 ? this.bots.damage(b.id, dmg) : null;
      if (!res) continue;
      if (res.killed) { this.score.kills++; this.game.sfx.kill(); }
      this.game.hud.hitmarker(res.killed ? 'kill' : 'hit');
      this.game.hud.log(`HE ${b.id} −${dmg}${res.killed ? ' · KILLED' : ` · ${res.health} hp`}`);
    }
    const s = this.score;
    this.game.hud.stats(s.kills, s.shots, s.hits, s.heads);
  }

  tick(dt: number): void {
    this.bots.tick(dt);
    for (const b of this.bots.bots) {
      if (!b.alive) this.steps.forget(b.id);
      else if (this.steps.update(b.id, b.pos, dt)) this.game.sfx.footstepAt([b.pos[0], b.pos[1] + 0.1, b.pos[2]]);
    }
  }

  frame(dt: number, alpha: number): void {
    this.bots.render(this.game.camera, dt, alpha);
  }

  statusText(): string {
    return 'offline practice';
  }

  dispose(): void {
    this.bots.dispose(this.game.scene);
    this.game.hud.statsText('');
  }
}
