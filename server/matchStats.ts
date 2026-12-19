/**
 * Per-match Defusal stats for the match-end MVP banner: kills and deaths in live rounds,
 * and bomb plants. MVP = most kills, then plants, then fewest deaths; "top K/D" = best
 * kills ÷ max(1, deaths) among players with at least one kill.
 */
import type { MatchSummary } from '../src/protocol';

interface Line { kills: number; deaths: number; plants: number }

export class MatchStats {
  private lines = new Map<string, Line>();

  reset(): void { this.lines.clear(); }

  private line(id: string): Line {
    let l = this.lines.get(id);
    if (!l) this.lines.set(id, (l = { kills: 0, deaths: 0, plants: 0 }));
    return l;
  }

  kill(killer: string, victim: string): void {
    this.line(killer).kills++;
    this.line(victim).deaths++;
  }

  death(id: string): void { this.line(id).deaths++; }
  plant(id: string): void { this.line(id).plants++; }

  /** Summary over the players still in the room (`names`: id → name). null with nobody to name. */
  summary(names: ReadonlyMap<string, string>): MatchSummary | null {
    let mvp: [string, Line] | null = null, best: [string, Line, number] | null = null;
    for (const [id, l] of this.lines) {
      if (!names.has(id)) continue;
      if (!mvp || l.kills > mvp[1].kills || (l.kills === mvp[1].kills && (l.plants > mvp[1].plants
        || (l.plants === mvp[1].plants && l.deaths < mvp[1].deaths)))) mvp = [id, l];
      const kd = l.kills / Math.max(1, l.deaths);
      if (l.kills > 0 && (!best || kd > best[2])) best = [id, l, kd];
    }
    if (!mvp) return null;
    const b = best ?? mvp;
    return { mvp: names.get(mvp[0])!, kills: mvp[1].kills, plants: mvp[1].plants, best: names.get(b[0])!, k: b[1].kills, d: b[1].deaths };
  }
}
