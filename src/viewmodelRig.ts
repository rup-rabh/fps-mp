/**
 * First-person viewmodel rig: its own scene + camera (never clips into walls),
 * one model per weapon slot, and the per-frame kick / bob / dip / swing / flash.
 */
import * as THREE from 'three';
import { SLOTS, type WeaponId } from './weaponDefs';
import { PLAYER_CFG } from './playerController';
import { buildViewmodel, poseViewmodel } from './viewmodels';

const MUZZLE_FLASH_S = 0.04;

export class ViewmodelRig {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);
  private readonly models = {} as Record<WeaponId, THREE.Group>;
  private flashTimer = 0;
  private kick = 0;
  private bobT = 0;
  private swing = 0;
  private swingDur = 1;
  private swingHeavy = false;

  constructor(aspect: number, current: WeaponId) {
    this.resize(aspect);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 2, 1);
    this.scene.add(sun);
    for (const id of SLOTS) {
      this.models[id] = buildViewmodel(id);
      this.scene.add(this.models[id]);
    }
    this.show(current);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  show(id: WeaponId): void {
    for (const s of SLOTS) this.models[s].visible = s === id;
    this.swing = 0;
  }

  /** A bullet left the barrel. */
  fired(): void {
    this.kick = 1;
    this.flashTimer = MUZZLE_FLASH_S;
  }

  startSwing(dur: number, heavy: boolean): void {
    this.swing = 1;
    this.swingDur = dur;
    this.swingHeavy = heavy;
  }

  /** Per frame. `reload` 0..1 progress or null; `deploy` 1 → 0 while drawing the weapon. */
  animate(dt: number, id: WeaponId, speed: number, onGround: boolean, reload: number | null, deploy: number): void {
    this.kick *= Math.exp(-dt * 16);
    this.flashTimer -= dt;
    this.swing = Math.max(0, this.swing - dt / this.swingDur);
    const moveAmt = onGround ? Math.min(speed / PLAYER_CFG.runSpeed, 1) : 0;
    this.bobT += dt * (4 + 6 * moveAmt) * (moveAmt > 0.05 ? 1 : 0.25);
    let dip = reload === null ? 0 : Math.sin(reload * Math.PI);
    if (deploy > 0 && this.swing <= 0) dip = Math.max(dip, Math.min(1, deploy));
    poseViewmodel(this.models[id], id, {
      bobT: this.bobT, moveAmt, kick: this.kick, dip, swing: this.swing, heavy: this.swingHeavy,
      flash: this.flashTimer > 0,
    });
  }
}
