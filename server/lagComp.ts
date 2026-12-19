/**
 * Server-side lag compensation. Every player keeps a short ring of timestamped
 * positions (server receive time of their moves); a shot rewinds its target to
 * `now − clamp(rtt/2 + interp, 0, 200 ms)` and tests the hitboxes there. The cap
 * means a high-ping shooter can't hit someone who has been behind cover for longer.
 * The same ring resamples every player at one common time for snapshots.
 */
import type { Vec3 } from '../src/mapData';

export const LAG_KEEP_MS = 350;
export const MAX_REWIND_MS = 200;

export interface LagSample { t: number; p: Vec3; c: boolean }

export class LagRing {
  private s: LagSample[] = [];

  /** Append a position at server time `t` (a same-time sample replaces the previous one). */
  record(t: number, p: Vec3, c: boolean): void {
    const last = this.s.at(-1);
    if (last && t <= last.t) this.s.pop();
    this.s.push({ t, p: [p[0], p[1], p[2]], c });
    // Keep LAG_KEEP_MS of history plus one older sample to interpolate from.
    while (this.s.length > 2 && this.s[1].t < t - LAG_KEEP_MS) this.s.shift();
  }

  /** Spawn / teleport: forget the old path entirely. */
  reset(t: number, p: Vec3, c = false): void {
    this.s = [];
    this.record(t, p, c);
  }

  get size(): number { return this.s.length; }

  /** Interpolated pose at time `t` (clamped to the oldest / newest sample), null when empty. */
  at(t: number): { p: Vec3; c: boolean } | null {
    const s = this.s;
    if (!s.length) return null;
    if (t <= s[0].t) return { p: [...s[0].p], c: s[0].c };
    for (let i = 1; i < s.length; i++) {
      const b = s[i];
      if (t > b.t) continue;
      const a = s[i - 1];
      const k = (t - a.t) / (b.t - a.t || 1);
      return { p: [a.p[0] + (b.p[0] - a.p[0]) * k, a.p[1] + (b.p[1] - a.p[1]) * k, a.p[2] + (b.p[2] - a.p[2]) * k], c: k < 0.5 ? a.c : b.c };
    }
    const z = s[s.length - 1];
    return { p: [...z.p], c: z.c };
  }
}

/** When the shooter saw the world: their half-RTT plus their interpolation delay, capped at 200 ms. */
export function rewindTime(now: number, rttMs: number, interpMs: number): number {
  return now - Math.max(0, Math.min(MAX_REWIND_MS, rttMs / 2 + interpMs));
}
