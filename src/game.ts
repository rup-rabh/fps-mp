/**
 * Mode-agnostic game core: local player (100% client-predicted), weapons,
 * fixed 60 Hz simulation with render interpolation, and the render loop.
 * Offline practice and online rooms plug in as a `GameMode`.
 */
import * as THREE from 'three';
import { MAP, type SpawnPoint } from './mapData';
import { Impacts } from './world';
import { NO_INPUT, PlayerController } from './playerController';
import { WeaponSystem, type ShotFired } from './weapons';
import { castRay, type HitTarget, type RayHit } from './hitscan';
import { Sfx } from './audio';
import { Hud, type Settings } from './hud';
import { Input } from './input';

export const TICK = 1 / 60;
const MAX_STEPS = 5;
const FRAME_MS = 1000 / 60;
const YAW_PER_COUNT = (0.022 * Math.PI) / 180; // CS m_yaw / m_pitch

export interface GameMode {
  /** Offline practice pauses on ESC; online rooms never do. */
  readonly pausesOnMenu: boolean;
  /** Local player alive and allowed to move / shoot. */
  readonly canAct: boolean;
  hitTargets(): HitTarget[];
  /** Called for every local shot after the client-side ray cast. */
  onShot(shot: ShotFired, hit: RayHit | null): void;
  tick(dt: number): void;
  frame(dt: number, alpha: number): void;
  statusText(): string;
  dispose(): void;
}

export class Game {
  readonly camera: THREE.PerspectiveCamera;
  readonly player = new PlayerController(MAP.boxes);
  readonly weapons: WeaponSystem;
  readonly input: Input;
  readonly sfx = new Sfx();
  readonly hud: Hud;
  readonly impacts: Impacts;
  mode: GameMode | null = null;
  tickCount = 0;
  private acc = 0;
  private lastTime = performance.now();
  private nextFrame = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    readonly scene: THREE.Scene,
    private readonly settings: Settings,
  ) {
    this.camera = new THREE.PerspectiveCamera(74, innerWidth / innerHeight, 0.05, 250);
    this.camera.rotation.order = 'YXZ';
    this.impacts = new Impacts(scene);
    this.input = new Input(renderer.domElement);
    this.sfx.setVolume(settings.volume);
    this.hud = new Hud(settings, (s) => this.sfx.setVolume(s.volume));
    this.weapons = new WeaponSystem(
      {
        onFire: (shot) => this.handleShot(shot),
        onReload: (def) => this.sfx.reload(def.reloadTime),
        onDryFire: () => this.sfx.dryFire(),
        onSwitch: () => this.sfx.switchWeapon(),
      },
      innerWidth / innerHeight,
    );
    this.input.onPress = (code) => {
      if (!this.mode?.canAct) return;
      if (code === 'Digit1') this.weapons.switchTo('rifle');
      else if (code === 'Digit2') this.weapons.switchTo('pistol');
      else if (code === 'KeyQ') this.weapons.toggleLast();
      else if (code === 'KeyR') this.weapons.reload();
    };
    addEventListener('resize', () => {
      renderer.setSize(innerWidth, innerHeight);
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.weapons.resize(this.camera.aspect);
    });
    this.player.spawn(MAP.playerSpawns[0]);
    requestAnimationFrame((t) => this.frame(t));
  }

  start(mode: GameMode): void {
    this.mode?.dispose();
    this.mode = mode;
    this.acc = 0;
  }

  stop(): void {
    this.mode?.dispose();
    this.mode = null;
  }

  /** Teleport + fresh loadout (offline start, online spawn/respawn). */
  respawn(s: SpawnPoint): void {
    this.player.spawn(s);
    this.weapons.reset();
  }

  /** Requests pointer lock + unlocks audio. Must run inside a click handler. */
  lockPointer(): void {
    this.sfx.unlock();
    this.input.requestLock();
  }

  private handleShot(shot: ShotFired): void {
    if (!this.mode) return;
    this.sfx.gunshot(shot.weapon.id);
    const hit = castRay(shot.origin, shot.dir, shot.weapon.range, MAP.boxes, this.mode.hitTargets());
    if (hit && !hit.target) this.impacts.add(hit.point, hit.normal);
    this.mode.onShot(shot, hit);
  }

  private fixedTick(mode: GameMode): void {
    this.tickCount++;
    const active = this.input.locked && mode.canAct;
    const p = this.player;
    p.fixedUpdate(active ? this.input.move() : NO_INPUT, TICK);
    this.weapons.tick(TICK, {
      trigger: active && this.input.mouseDown,
      eye: p.eyePosition(1),
      yaw: p.yaw,
      pitch: p.pitch,
      speed: p.horizontalSpeed,
      onGround: p.onGround,
      crouched: p.crouched,
    });
    mode.tick(TICK);
  }

  private frame(now: number): void {
    requestAnimationFrame((t) => this.frame(t));
    if (this.settings.fpsCap) {
      if (now < this.nextFrame - 4) return;
      this.nextFrame = Math.min(Math.max(this.nextFrame + FRAME_MS, now), now + FRAME_MS + 2);
    }
    const dt = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;
    const p = this.player;
    const mode = this.mode;

    // Raw mouse look every rendered frame, no smoothing.
    const [mx, my] = this.input.consumeMouse();
    if (this.input.locked && mode?.canAct) {
      const k = this.settings.sensitivity * YAW_PER_COUNT;
      p.yaw -= mx * k;
      p.pitch = Math.max(-1.55, Math.min(1.55, p.pitch - my * k));
    }

    // Online: the sim never stops (ESC only unlocks the pointer). Offline: pauses.
    if (mode && (this.input.locked || !mode.pausesOnMenu)) {
      this.acc += dt;
      let steps = 0;
      while (this.acc >= TICK && steps < MAX_STEPS) {
        this.fixedTick(mode);
        this.acc -= TICK;
        steps++;
      }
      if (steps === MAX_STEPS) this.acc = 0;
    }
    const alpha = this.acc / TICK;

    const eye = p.eyePosition(alpha);
    this.camera.position.set(eye[0], eye[1], eye[2]);
    this.camera.rotation.set(p.pitch + this.weapons.punchPitch, p.yaw + this.weapons.punchYaw, 0);
    this.camera.updateMatrixWorld();

    mode?.frame(dt, alpha);
    this.weapons.animate(dt, p.horizontalSpeed, p.onGround);
    this.hud.weapon(this.weapons.def.name, this.weapons.mag, this.weapons.reserve, this.weapons.reloadProgress);
    this.hud.frame(dt, p.horizontalSpeed, mode?.statusText() ?? '');

    const r = this.renderer;
    r.clear();
    r.render(this.scene, this.camera);
    if (mode?.canAct) {
      r.clearDepth();
      r.render(this.weapons.vmScene, this.weapons.vmCamera);
    }
  }
}
