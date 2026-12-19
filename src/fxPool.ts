/**
 * Visual-tier extras, all pooled (no per-shot allocation, fixed draw calls):
 *   decals  bullet marks on walls — one InstancedMesh, max 40 (oldest recycled)
 *   shells  brass ejected to the right — one InstancedMesh of 24, simple gravity (Heavy)
 *   fog     subtle distance haze on outdoor maps (Heavy); none otherwise
 *   dink    metallic tick on your headshots (Light and up)
 */
import * as THREE from 'three';
import type { MapData, Vec3 } from './mapData';
import { Impacts } from './world';
import type { VisualFlags } from './visualTiers';
import type { WeaponDef } from './weaponDefs';

const MAX_DECALS = 40;
const MAX_SHELLS = 24;
const SHELL_LIFE = 1.1; // s
const GRAVITY = 14;

interface Shell { p: THREE.Vector3; v: THREE.Vector3; spin: number; life: number; floor: number }

export class FxPool {
  flags: VisualFlags = { decals: true, shells: false, detailedGuns: true, inspect: true, fog: false };
  private readonly decals: Impacts;
  private readonly shellMesh: THREE.InstancedMesh;
  private readonly shells: Shell[] = [];
  private nextShell = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene) {
    this.decals = new Impacts(scene, MAX_DECALS);
    this.shellMesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.006, 0.006, 0.03, 6).rotateZ(Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: 0xc9a046 }),
      MAX_SHELLS,
    );
    this.shellMesh.frustumCulled = false;
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_SHELLS; i++) {
      this.shellMesh.setMatrixAt(i, this.dummy.matrix);
      this.shells.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), spin: 0, life: 0, floor: 0 });
    }
    this.dummy.scale.setScalar(1);
    scene.add(this.shellMesh);
  }

  /** New tier / new map: fog follows the map type (outdoor only) and the flag. */
  apply(flags: VisualFlags, map: MapData): void {
    this.flags = { ...flags };
    this.scene.fog = flags.fog && !map.hasCeiling ? new THREE.Fog(map.skyColor, 28, 120) : null;
    if (!flags.shells) this.clearShells();
  }

  /** Bullet hit a wall. */
  impact(p: Vec3, n: Vec3): void {
    if (this.flags.decals) this.decals.add(p, n);
  }

  /** A shell ejects from the gun at camera-space right of `eye` (Heavy). */
  shell(def: WeaponDef, camera: THREE.Camera, feetY: number): void {
    if (!this.flags.shells || def.kind !== 'gun') return;
    const s = this.shells[this.nextShell];
    this.nextShell = (this.nextShell + 1) % MAX_SHELLS;
    s.p.set(0.16, -0.1, -0.4).applyMatrix4(camera.matrixWorld);
    this.tmp.set(1.6 + Math.random() * 0.6, 1.4 + Math.random() * 0.5, 0.3).applyQuaternion(camera.quaternion);
    s.v.copy(this.tmp);
    s.spin = Math.random() * 6;
    s.life = SHELL_LIFE;
    s.floor = feetY + 0.01;
  }

  /** Your headshot landed (server-confirmed online): metallic dink on Light and up. */
  wantsDink(): boolean { return this.flags.detailedGuns; }

  update(dt: number): void {
    let dirty = false;
    for (let i = 0; i < MAX_SHELLS; i++) {
      const s = this.shells[i];
      if (s.life <= 0) continue;
      s.life -= dt;
      dirty = true;
      if (s.life <= 0) { this.hide(i); continue; }
      s.v.y -= GRAVITY * dt;
      s.p.addScaledVector(s.v, dt);
      if (s.p.y < s.floor) { s.p.y = s.floor; s.v.set(s.v.x * 0.3, Math.abs(s.v.y) * 0.25, s.v.z * 0.3); }
      s.spin += dt * 18;
      this.dummy.position.copy(s.p);
      this.dummy.rotation.set(0, s.spin, s.spin * 0.5);
      this.dummy.updateMatrix();
      this.shellMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (dirty) this.shellMesh.instanceMatrix.needsUpdate = true;
  }

  private hide(i: number): void {
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    this.shellMesh.setMatrixAt(i, this.dummy.matrix);
    this.dummy.scale.setScalar(1);
  }

  private clearShells(): void {
    for (let i = 0; i < MAX_SHELLS; i++) { this.shells[i].life = 0; this.hide(i); }
    this.shellMesh.instanceMatrix.needsUpdate = true;
  }
}
