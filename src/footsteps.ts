/**
 * Zero-bandwidth footsteps: count horizontal distance travelled per mover
 * (local player per tick, remote players from their interpolated positions,
 * bots per tick) and fire one step every STRIDE metres while running on the ground.
 */
import type { Vec3 } from './mapData';

export const STEP = {
  stride: 2.2, // m between steps
  runSpeed: 3.5, // m/s: slower (Shift-walk, crouch, scoped) is silent
  maxClimb: 2, // m/s vertical: faster means airborne (jumping / falling), no steps
  teleport: 3, // m in one update: respawn / snap, start over
} as const;

interface Track { p: Vec3; acc: number }

export class StepTracker {
  private readonly tracks = new Map<string, Track>();

  /**
   * Feed a new position. Returns true when this update completes a stride.
   * `grounded` = the caller knows the mover is on the ground (local player); remotes infer it.
   */
  update(id: string, p: Vec3, dt: number, grounded = true): boolean {
    const t = this.tracks.get(id);
    if (!t || dt <= 0) {
      this.tracks.set(id, { p: [p[0], p[1], p[2]], acc: t?.acc ?? 0 });
      return false;
    }
    const d = Math.hypot(p[0] - t.p[0], p[2] - t.p[2]);
    const climb = Math.abs(p[1] - t.p[1]) / dt;
    t.p[0] = p[0]; t.p[1] = p[1]; t.p[2] = p[2];
    if (d > STEP.teleport) { t.acc = 0; return false; }
    if (!grounded || climb > STEP.maxClimb || d / dt <= STEP.runSpeed) return false;
    t.acc += d;
    if (t.acc < STEP.stride) return false;
    t.acc -= STEP.stride;
    return true;
  }

  forget(id: string): void {
    this.tracks.delete(id);
  }

  clear(): void {
    this.tracks.clear();
  }
}
