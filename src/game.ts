/**
 * Mode-agnostic game core: local player (100% client-predicted), weapons,
 * fixed 60 Hz simulation with render interpolation, and the render loop.
 * Offline practice and online rooms plug in as a `GameMode`.
 */
import * as THREE from 'three';
import type { MapData, SpawnPoint, Vec3 } from './mapData';
import { ARENA } from './maps';
import { Effects } from './effects';
import { BlindOverlay, Grenades } from './grenades';
import { flashBlind, viewForward } from './flashbang';
import { Impacts, buildWorld, type BuiltWorld } from './world';
import { NO_INPUT, PlayerController } from './playerController';
import { WeaponSystem, type ShotFired } from './weapons';
import { castRay, onClipSide, type HitTarget, type RayHit } from './hitscan';
import { Sfx } from './audio';
import { Hud, type Settings } from './hud';
import { Input } from './input';
import { StepTracker } from './footsteps';
import { DEFAULT_SETTINGS, PRESET_BADGE, moveTuning, type RoomSettings } from './presets';

export const TICK = 1 / 60;
const MAX_STEPS = 5;
const FRAME_MS = 1000 / 60;
const YAW_PER_COUNT = (0.022 * Math.PI) / 180; // CS m_yaw / m_pitch
export const BASE_FOV = 74;
const MUZZLE_OFFSET = new THREE.Vector3(0.18, -0.13, -0.75); // camera space, ≈ viewmodel barrel tip

export interface GameMode {
  /** Offline practice pauses on ESC; online rooms never do. */
  readonly pausesOnMenu: boolean;
  /** Local player alive and allowed to move / shoot. */
  readonly canAct: boolean;
  hitTargets(): HitTarget[];
  /** Called for every local shot / knife swing after the client-side ray cast. */
  onShot(shot: ShotFired, hit: RayHit | null): void;
  /** Offline: grenades go off by themselves; online: the server says when. */
  readonly autoDetonate: boolean;
  /** Owner id for local grenades ('' offline). */
  readonly localId: string;
  onThrow(origin: Vec3, dir: Vec3): void;
  tick(dt: number): void;
  frame(dt: number, alpha: number): void;
  statusText(): string;
  dispose(): void;
  /** Defusal FREEZE / planting: no movement or firing (looking around still works). */
  readonly frozen?: boolean;
  /** Spectator camera override (dead in Defusal); null = own view. */
  camera?(): { pos: Vec3; yaw: number; pitch: number } | null;
  /** Mode keys (e.g. B = buy menu); return true if consumed. */
  onKey?(code: string): boolean;
  /** True while a mode overlay (buy menu) owns the unlocked pointer: no ESC menu. */
  readonly menuSuppressed?: boolean;
}

export class Game {
  readonly camera: THREE.PerspectiveCamera;
  /** Active map: collision, hitscan, grenades and the rendered world all read it. */
  map: MapData = ARENA;
  private world: BuiltWorld | null = null;
  readonly player = new PlayerController(ARENA.boxes);
  readonly weapons: WeaponSystem;
  readonly input: Input;
  readonly sfx = new Sfx();
  readonly hud: Hud;
  readonly impacts: Impacts;
  readonly effects: Effects;
  readonly grenades: Grenades;
  readonly blind = new BlindOverlay();
  mode: GameMode | null = null;
  /** Room rules (preset, recoil, sounds, gravity, auto-reload): the server's online, the menu's offline. */
  rules: RoomSettings = { ...DEFAULT_SETTINGS };
  tickCount = 0;
  private readonly steps = new StepTracker(); // own footsteps, by distance travelled
  private acc = 0;
  private lastTime = performance.now();
  private nextFrame = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    readonly scene: THREE.Scene,
    private readonly settings: Settings,
  ) {
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, innerWidth / innerHeight, 0.05, 250);
    this.camera.rotation.order = 'YXZ';
    this.impacts = new Impacts(scene);
    this.effects = new Effects(scene);
    this.grenades = new Grenades(scene, (p) => this.detonate(p), (p) => this.sfx.bounceAt(p));
    this.input = new Input(renderer.domElement);
    this.sfx.setVolume(settings.volume);
    this.hud = new Hud(settings, (s) => this.sfx.setVolume(s.volume));
    this.weapons = new WeaponSystem(
      {
        onFire: (shot) => this.handleShot(shot),
        onThrow: (o, d) => this.handleThrow(o, d),
        onScope: () => this.sfx.switchWeapon(),
        onReload: (def) => this.sfx.reload(def.reloadTime),
        onDryFire: () => this.sfx.dryFire(),
        onSwitch: () => this.sfx.switchWeapon(),
      },
      innerWidth / innerHeight,
    );
    this.input.onPress = (code) => {
      if (!this.mode?.onKey?.(code) && this.mode?.canAct) this.weapons.onKey(code); // 1–5, wheel, Q, R
    };
    const fit = () => { // canvas exactly fills the viewport (HUD and crosshair are viewport-anchored)
      if (renderer.domElement.width === innerWidth && renderer.domElement.height === innerHeight) return;
      renderer.setSize(innerWidth, innerHeight);
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.weapons.vm.resize(this.camera.aspect);
    };
    addEventListener('resize', fit);
    new ResizeObserver(fit).observe(document.documentElement); // also catches zoom / emulation without 'resize'
    this.setMap(ARENA);
    this.setRules(this.rules);
    requestAnimationFrame((t) => this.frame(t));
  }

  /** Swap the active map: rebuild the static world + collision; the mode places the player afterwards. */
  setMap(map: MapData): void {
    if (map === this.map && this.world) return;
    this.map = map;
    this.world?.dispose();
    this.world = buildWorld(this.scene, map);
    this.player.setBoxes(map.boxes);
    this.sfx.setBoxes(map.boxes); // sound occlusion
    this.grenades.clear();
    this.blind.clear();
    this.player.spawn(map.playerSpawns[0]);
  }

  /** Apply room rules between ticks: movement preset + gravity, gunplay, HUD badge. */
  setRules(r: RoomSettings): void {
    this.rules = { ...r };
    this.player.tune = moveTuning(r);
    this.weapons.setRules(this.rules);
    this.hud.badge(PRESET_BADGE[r.preset]);
    this.sfx.world = r.sounds;
  }

  start(mode: GameMode): void {
    this.mode?.dispose();
    this.mode = mode;
    this.acc = 0;
  }

  stop(): void {
    this.mode?.dispose();
    this.mode = null;
    this.grenades.clear();
    this.blind.clear();
    this.sfx.stopRing();
  }

  /** Teleport + fresh loadout (offline start, online spawn/respawn). */
  respawn(s: SpawnPoint): void {
    this.player.spawn(s);
    this.weapons.reset();
    this.blind.clear();
    this.sfx.stopRing();
  }

  /** A flashbang went off at `pos`: burst, bang, and blind the local view if it can see it. */
  detonate(pos: Vec3): void {
    this.effects.flashBurst(pos);
    this.sfx.bangAt(pos);
    const p = this.player;
    const b = flashBlind(p.eyePosition(1), viewForward(p.yaw, p.pitch), pos, this.map.boxes);
    if (!b) return;
    this.blind.start(b);
    if (b.hold > 0) this.sfx.ring(b.hold + b.fade, b.hold / 1.8);
  }

  /** Tracer for someone else's shot, from their gun to where it landed. */
  remoteTracer(from: Vec3, to: Vec3): void {
    this.effects.tracer(from, to);
  }

  /** Requests pointer lock + unlocks audio. Must run inside a click handler. */
  lockPointer(): void {
    this.sfx.unlock();
    this.input.requestLock();
  }

  private handleShot(shot: ShotFired): void {
    if (!this.mode) return;
    const def = shot.weapon;
    const hit = castRay(shot.origin, shot.dir, def.range, this.map.boxes, this.mode.hitTargets());
    if (def.kind === 'melee') {
      this.sfx.swish(shot.heavy);
      if (hit?.target) this.sfx.knifeHit();
    } else {
      this.sfx.gunshot(def.id);
      if (hit && !hit.target && !onClipSide(hit, this.map.boxes)) this.impacts.add(hit.point, hit.normal);
      const o = shot.origin, d = shot.dir, t = hit ? hit.t : def.range;
      const m = MUZZLE_OFFSET.clone().applyMatrix4(this.camera.matrixWorld);
      this.effects.tracer([m.x, m.y, m.z], [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]);
    }
    this.mode.onShot(shot, hit);
  }

  private handleThrow(origin: Vec3, dir: Vec3): void {
    if (!this.mode) return;
    this.sfx.throwGrenade();
    this.grenades.spawn(this.mode.localId, origin, dir, this.mode.autoDetonate);
    this.mode.onThrow(origin, dir);
  }

  private fixedTick(mode: GameMode): void {
    this.tickCount++;
    const active = this.input.locked && mode.canAct && !mode.frozen;
    const p = this.player;
    p.speedScale = this.weapons.moveMult;
    const move = active ? this.input.move() : NO_INPUT;
    p.fixedUpdate(move, TICK);
    if (this.steps.update('', p.pos, TICK, p.onGround && !p.crouched && !move.walk)) this.sfx.footstep(); // Shift = silent
    this.weapons.tick(TICK, {
      trigger: active && !mode.menuSuppressed && this.input.mouseDown, // no shooting while the buy menu is up
      secondary: active && !mode.menuSuppressed && this.input.rightDown,
      eye: p.eyePosition(1),
      yaw: p.yaw,
      pitch: p.pitch,
      speed: p.horizontalSpeed,
      onGround: p.onGround,
      crouched: p.crouched,
    });
    this.grenades.tick(this.map);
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
      // Scoped: scale sensitivity with zoom so the crosshair "feels" the same speed.
      const zoomK = this.camera.fov === BASE_FOV ? 1 : Math.tan((this.camera.fov * Math.PI) / 360) / Math.tan((BASE_FOV * Math.PI) / 360);
      const k = this.settings.sensitivity * YAW_PER_COUNT * zoomK;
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

    const spec = mode?.camera?.() ?? null; // dead in Defusal: look through a teammate's eyes
    const eye = spec ? spec.pos : p.eyePosition(alpha);
    this.camera.position.set(eye[0], eye[1], eye[2]);
    this.sfx.listen(eye, spec ? spec.yaw : p.yaw); // spatial sounds are heard from the camera
    if (spec) this.camera.rotation.set(spec.pitch, spec.yaw, 0);
    else this.camera.rotation.set(p.pitch + this.weapons.punchPitch, p.yaw + this.weapons.punchYaw, 0);
    const scoped = !!mode?.canAct && this.weapons.zoom > 0;
    this.hud.scope(scoped);
    this.hud.ads(!!mode?.canAct && this.weapons.ads);
    const fov = mode?.canAct ? this.weapons.fovFor(BASE_FOV) : BASE_FOV;
    if (fov !== this.camera.fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();

    mode?.frame(dt, alpha);
    this.weapons.animate(dt, p.horizontalSpeed, p.onGround);
    this.effects.update(dt);
    this.blind.frame(dt);
    const w = this.weapons;
    this.hud.weapon(w.def.name, w.ammoLabel, w.reloadProgress);
    this.hud.slots(w.current, w.flashbangs, (id) => w.owns(id));
    this.hud.frame(dt, p.horizontalSpeed, mode?.statusText() ?? '');

    const r = this.renderer;
    r.clear();
    r.render(this.scene, this.camera);
    if (mode?.canAct && !scoped) { // scoped: hide the viewmodel
      r.clearDepth();
      r.render(this.weapons.vm.scene, this.weapons.vm.camera);
    }
  }
}
