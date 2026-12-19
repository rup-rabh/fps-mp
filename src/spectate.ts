/**
 * Dead-player spectating (Defusal): first-person view through an alive
 * teammate, using their interpolated (rendered) position + view angles, so
 * it is as smooth as watching them move. LMB / RMB cycles targets.
 */
import { PLAYER_CFG } from './playerController';
import type { Vec3 } from './mapData';
import type { RemotePlayers } from './remotePlayers';

export interface CamPose { pos: Vec3; yaw: number; pitch: number }

export class Spectator {
  target: string | null = null;
  private prevL = false;
  private prevR = false;

  constructor(private readonly remotes: RemotePlayers) {}

  /** Keep a valid target among `candidates` (alive teammates), cycling on mouse clicks. */
  update(candidates: string[], left: boolean, right: boolean): void {
    const step = (left && !this.prevL ? 1 : 0) - (right && !this.prevR ? 1 : 0);
    this.prevL = left;
    this.prevR = right;
    if (!candidates.length) {
      this.setTarget(null);
      return;
    }
    let i = this.target ? candidates.indexOf(this.target) : -1;
    if (i < 0) i = 0;
    else if (step) i = (i + step + candidates.length) % candidates.length;
    this.setTarget(candidates[i]);
  }

  stop(): void {
    this.setTarget(null);
  }

  camera(): CamPose | null {
    if (!this.target) return null;
    const v = this.remotes.view(this.target);
    if (!v || !v.alive) return null;
    const eye = PLAYER_CFG.standEye + (PLAYER_CFG.crouchEye - PLAYER_CFG.standEye) * v.crouch;
    return { pos: [v.p[0], v.p[1] + eye, v.p[2]], yaw: v.yaw, pitch: v.pitch };
  }

  private setTarget(id: string | null): void {
    if (id === this.target) return;
    this.target = id;
    this.remotes.hide(id);
  }
}
