/**
 * Dummy target bots with separate head / body AABB hitboxes.
 * Movement is ticked at 60 Hz (deterministic); visuals interpolate per frame.
 */
import * as THREE from 'three';
import type { BotSpawn, Vec3 } from './mapData';
import type { HitTarget } from './hitscan';
import { HITBOX, hitboxesFor } from './hitboxes';

export const BOT_DIMS = {
  bodyHalf: HITBOX.half,
  bodyHeight: HITBOX.standBody,
  headHalf: HITBOX.head / 2,
  headBottom: HITBOX.standBody + HITBOX.gap,
} as const;
const MAX_HEALTH = 100;
const RESPAWN_TIME = 2.5;
const D = BOT_DIMS;

const bodyGeo = new THREE.BoxGeometry(D.bodyHalf * 2, D.bodyHeight, D.bodyHalf * 2).translate(0, D.bodyHeight / 2, 0);
const headGeo = new THREE.BoxGeometry(D.headHalf * 2, D.headHalf * 2, D.headHalf * 2).translate(0, D.headBottom + D.headHalf, 0);
const visorGeo = new THREE.BoxGeometry(0.28, 0.08, 0.02).translate(0, D.headBottom + 0.22, -D.headHalf - 0.005);
const barGeo = new THREE.PlaneGeometry(0.6, 0.06).translate(0.3, 0, 0);
const barBgGeo = new THREE.PlaneGeometry(0.64, 0.1);
const visorMat = new THREE.MeshLambertMaterial({ color: 0x1a1a1a });
const barBgMat = new THREE.MeshBasicMaterial({ color: 0x111111 });

class Bot {
  readonly group = new THREE.Group();
  readonly barPivot = new THREE.Group();
  readonly bar: THREE.Mesh;
  readonly bodyMat = new THREE.MeshLambertMaterial({ color: 0xb5523b });
  readonly headMat = new THREE.MeshLambertMaterial({ color: 0xe0b080 });
  readonly barMat = new THREE.MeshBasicMaterial({ color: 0x40e060 });
  readonly pos: Vec3;
  readonly prev: Vec3;
  health = MAX_HEALTH;
  alive = true;
  deadTime = 0;
  flash = 0;
  fall = 0;
  t = Math.random() * 10;

  constructor(readonly id: string, readonly spawn: BotSpawn) {
    this.pos = [...spawn.pos];
    this.prev = [...spawn.pos];
    this.group.add(
      new THREE.Mesh(bodyGeo, this.bodyMat),
      new THREE.Mesh(headGeo, this.headMat),
      new THREE.Mesh(visorGeo, visorMat),
    );
    const bg = new THREE.Mesh(barBgGeo, barBgMat);
    bg.position.z = -0.002;
    this.bar = new THREE.Mesh(barGeo, this.barMat);
    this.bar.position.x = -0.3;
    this.barPivot.position.y = 2.05;
    this.barPivot.add(bg, this.bar);
    this.group.add(this.barPivot);
    this.group.position.set(...this.pos);
  }

  respawn(): void {
    this.alive = true;
    this.health = MAX_HEALTH;
    this.deadTime = 0;
    this.fall = 0;
    for (let i = 0; i < 3; i++) this.pos[i] = this.prev[i] = this.spawn.pos[i];
  }
}

export interface DamageResult {
  killed: boolean;
  health: number;
}

export class BotManager {
  readonly bots: Bot[];

  constructor(scene: THREE.Scene, spawns: readonly BotSpawn[]) {
    this.bots = spawns.map((s, i) => new Bot(`bot${i + 1}`, s));
    for (const b of this.bots) scene.add(b.group);
  }

  /** Fixed 60 Hz: strafing + respawn timers. */
  tick(dt: number): void {
    for (const b of this.bots) {
      for (let i = 0; i < 3; i++) b.prev[i] = b.pos[i];
      if (!b.alive) {
        b.deadTime += dt;
        if (b.deadTime >= RESPAWN_TIME) b.respawn();
        continue;
      }
      const s = b.spawn;
      if (s.strafeAxis && s.strafeRange > 0) {
        b.t += dt;
        const axis = s.strafeAxis === 'x' ? 0 : 2;
        const omega = s.strafeSpeed / s.strafeRange; // peak speed of sin motion = range * omega
        b.pos[axis] = s.pos[axis] + Math.sin(b.t * omega) * s.strafeRange;
      }
    }
  }

  /** Per-frame visuals: interpolation, hit flash, death tip-over, health bars. */
  render(camera: THREE.Camera, dt: number, alpha: number): void {
    for (const b of this.bots) {
      b.group.position.set(
        b.prev[0] + (b.pos[0] - b.prev[0]) * alpha,
        b.prev[1] + (b.pos[1] - b.prev[1]) * alpha,
        b.prev[2] + (b.pos[2] - b.prev[2]) * alpha,
      );
      b.flash = Math.max(0, b.flash - dt * 6);
      b.bodyMat.emissive.setScalar(b.flash * 0.7);
      b.headMat.emissive.setScalar(b.flash * 0.7);
      b.fall += ((b.alive ? 0 : 1) - b.fall) * Math.min(1, dt * 10);
      b.group.rotation.x = b.fall * (Math.PI / 2); // tip over backwards (+Z)
      b.barPivot.visible = b.alive;
      if (b.alive) {
        b.barPivot.quaternion.copy(camera.quaternion);
        const hp = b.health / MAX_HEALTH;
        b.bar.scale.x = Math.max(hp, 0.001);
        b.barMat.color.setHex(hp > 0.6 ? 0x40e060 : hp > 0.3 ? 0xe0c040 : 0xe04040);
      }
    }
  }

  /** Current hitboxes of living bots (fresh arrays; safe to send to a server). */
  hitTargets(): HitTarget[] {
    return this.bots.filter((b) => b.alive).flatMap((b) => hitboxesFor(b.id, b.pos, false));
  }

  dispose(scene: THREE.Scene): void {
    for (const b of this.bots) {
      scene.remove(b.group);
      b.bodyMat.dispose();
      b.headMat.dispose();
      b.barMat.dispose();
    }
  }

  damage(id: string, amount: number): DamageResult | null {
    const b = this.bots.find((x) => x.id === id);
    if (!b || !b.alive) return null;
    b.health = Math.max(0, b.health - amount);
    b.flash = 1;
    if (b.health <= 0) {
      b.alive = false;
      b.deadTime = 0;
    }
    return { killed: !b.alive, health: b.health };
  }
}
