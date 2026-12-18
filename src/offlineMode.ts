/** Offline Practice: the single-player bot arena (pauses on ESC). */
import { MAP } from './mapData';
import { BotManager } from './bots';
import type { Game, GameMode } from './game';
import type { HitTarget, RayHit } from './hitscan';
import type { ShotFired } from './weapons';

export class OfflineMode implements GameMode {
  readonly pausesOnMenu = true;
  readonly canAct = true;
  private readonly bots: BotManager;
  private score = { kills: 0, shots: 0, hits: 0, heads: 0 };

  constructor(private readonly game: Game) {
    this.bots = new BotManager(game.scene, MAP.botSpawns);
    game.respawn(MAP.playerSpawns[0]);
    game.hud.stats(0, 0, 0, 0);
  }

  hitTargets(): HitTarget[] {
    return this.bots.hitTargets();
  }

  onShot(shot: ShotFired, hit: RayHit | null): void {
    const s = this.score;
    s.shots++;
    if (hit?.target) {
      const head = hit.target.part === 'head';
      const damage = Math.round(shot.weapon.damage * (head ? shot.weapon.headMultiplier : 1));
      const res = this.bots.damage(hit.target.id, damage);
      if (res) {
        s.hits++;
        if (head) s.heads++;
        if (res.killed) s.kills++;
        const { hud, sfx } = this.game;
        hud.hitmarker(head, res.killed);
        sfx.hit(head);
        if (res.killed) sfx.kill();
        hud.log(
          `${head ? 'HEADSHOT ' : ''}${hit.target.id} −${damage}${res.killed ? ' · KILLED' : ` · ${res.health} hp`}`,
          head ? 'head' : '',
        );
      }
    }
    this.game.hud.stats(s.kills, s.shots, s.hits, s.heads);
  }

  tick(dt: number): void {
    this.bots.tick(dt);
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
