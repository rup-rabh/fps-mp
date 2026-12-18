/**
 * Pooled, light-free visual effects (60 FPS safe on integrated GPUs):
 *  - Bullet tracers: a fixed pool of thin unlit beams, reused round-robin.
 *    Each one zips (tail chases head) and fades out in TRACER_LIFE seconds.
 *  - Flashbang burst: one reusable unlit white box that pops and fades.
 * No PointLights, no allocations per shot.
 */
import * as THREE from 'three';
import type { Vec3 } from './mapData';

export const TRACER_POOL = 20;
export const TRACER_LIFE = 0.12; // seconds
const TRACER_WIDTH = 0.022;

interface Tracer { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; life: number; from: THREE.Vector3; to: THREE.Vector3 }

export class Effects {
  private readonly tracers: Tracer[] = [];
  private next = 0;
  private readonly burst: THREE.Mesh;
  private readonly burstMat: THREE.MeshBasicMaterial;
  private burstLife = 0;
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene) {
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, 0.5); // spans z 0..1 → scale.z = length
    for (let i = 0; i < TRACER_POOL; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffe2a0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.tracers.push({ mesh, mat, life: 0, from: new THREE.Vector3(), to: new THREE.Vector3() });
    }
    this.burstMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false });
    this.burst = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.burstMat);
    this.burst.visible = false;
    scene.add(this.burst);
  }

  /** Number of tracers currently on screen (≤ TRACER_POOL). */
  get activeTracers(): number {
    return this.tracers.reduce((n, t) => n + (t.life > 0 ? 1 : 0), 0);
  }

  /** Number of distinct tracer meshes ever created (constant: proves pooling). */
  get tracerMeshes(): number { return this.tracers.length; }

  tracer(from: Vec3, to: Vec3): void {
    const t = this.tracers[this.next];
    this.next = (this.next + 1) % TRACER_POOL;
    t.from.set(from[0], from[1], from[2]);
    t.to.set(to[0], to[1], to[2]);
    if (t.from.distanceToSquared(t.to) < 0.25) return;
    t.life = TRACER_LIFE;
    this.pose(t, 0);
  }

  flashBurst(p: Vec3): void {
    this.burst.position.set(p[0], p[1], p[2]);
    this.burstLife = 0.25;
  }

  update(dt: number): void {
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      if (t.life <= 0) { t.mesh.visible = false; continue; }
      this.pose(t, 1 - t.life / TRACER_LIFE);
    }
    if (this.burstLife > 0) {
      this.burstLife -= dt;
      const k = Math.max(this.burstLife / 0.25, 0);
      this.burst.visible = k > 0;
      this.burst.scale.setScalar(0.3 + (1 - k) * 1.2);
      this.burstMat.opacity = k;
    }
  }

  dispose(): void {
    for (const t of this.tracers) { this.scene.remove(t.mesh); t.mat.dispose(); }
    this.scene.remove(this.burst);
    this.burstMat.dispose();
  }

  /** p = 0..1 through the tracer's life: the tail chases the head, opacity fades. */
  private pose(t: Tracer, p: number): void {
    const tail = this.tmp.copy(t.from).lerp(t.to, Math.min(p * 0.85, 0.85));
    const len = tail.distanceTo(t.to);
    t.mesh.visible = len > 0.05;
    t.mesh.position.copy(tail);
    t.mesh.lookAt(t.to);
    t.mesh.scale.set(TRACER_WIDTH, TRACER_WIDTH, len);
    t.mat.opacity = 0.9 * (1 - p);
  }
}
