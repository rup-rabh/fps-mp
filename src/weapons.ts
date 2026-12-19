/**
 * Weapon state machine (ticked at 60 Hz): 5 slots (rifle, pistol, knife,
 * flashbang, AWP), fire / melee / throw, reload, scope zoom, view punch.
 * Viewmodels live in their own scene so they never clip into walls.
 */
import * as THREE from 'three';
import type { Vec3 } from './mapData';
import { SLOTS, WEAPONS, meleeInterval, type WeaponDef, type WeaponId } from './weaponDefs';
import { PLAYER_CFG } from './playerController';
import { buildViewmodel, poseViewmodel } from './viewmodels';

export { WEAPONS, type WeaponDef, type WeaponId };

export interface FireContext {
  trigger: boolean; // left mouse held
  secondary: boolean; // right mouse held
  eye: Vec3;
  yaw: number;
  pitch: number;
  speed: number;
  onGround: boolean;
  crouched: boolean;
}

export interface ShotFired {
  weapon: WeaponDef;
  origin: Vec3;
  dir: Vec3;
  heavy: boolean; // knife stab
}

export interface WeaponEvents {
  onFire(shot: ShotFired): void;
  onThrow(origin: Vec3, dir: Vec3): void;
  onReload(def: WeaponDef): void;
  onDryFire(): void;
  onSwitch(def: WeaponDef): void;
  onScope(level: number): void;
}

const MUZZLE_FLASH_S = 0.04;

export class WeaponSystem {
  current: WeaponId = 'rifle';
  punchPitch = 0;
  punchYaw = 0;
  /** Scope level: 0 = unscoped, n = WEAPONS[current].zoomFov[n-1]. */
  zoom = 0;
  readonly vmScene = new THREE.Scene();
  readonly vmCamera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);

  private last: WeaponId = 'pistol';
  /** Defusal inventory; null = every weapon (FFA / TDM / warmup / offline). */
  private loadout: { primary: WeaponId | null; flashes: number } | null = null;
  private ammo = {} as Record<WeaponId, { mag: number; reserve: number }>;
  private cooldown = 0;
  private reloadTimer = 0;
  private deployTimer = 0;
  private switchBackTimer = 0; // after throwing the last grenade
  private triggerLatch = false;
  private secondaryLatch = false;
  private readonly models = {} as Record<WeaponId, THREE.Group>;
  private flashTimer = 0;
  private kick = 0;
  private bobT = 0;
  private swing = 0;
  private swingDur = 1;
  private swingHeavy = false;

  constructor(private readonly ev: WeaponEvents, aspect: number) {
    this.resize(aspect);
    this.vmScene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 2, 1);
    this.vmScene.add(sun);
    for (const id of SLOTS) {
      this.models[id] = buildViewmodel(id);
      this.models[id].visible = id === this.current;
      this.vmScene.add(this.models[id]);
    }
    this.refill();
    this.deployTimer = WEAPONS.rifle.deployTime;
  }

  get def(): WeaponDef { return WEAPONS[this.current]; }
  get mag(): number { return this.ammo[this.current].mag; }
  get reserve(): number { return this.ammo[this.current].reserve; }
  get flashbangs(): number { return this.ammo.flash.mag; }
  /** Move-speed multiplier for the weapon in hand (and scope state). */
  get moveMult(): number { return this.zoom > 0 ? this.def.scopedMoveMult : this.def.moveMult; }
  /** Scoped camera FOV, or null when unscoped. */
  get fov(): number | null { return this.zoom > 0 ? this.def.zoomFov[this.zoom - 1] ?? null : null; }
  /** 0..1 reload progress, or null when not reloading. */
  get reloadProgress(): number | null {
    return this.reloadTimer > 0 ? 1 - this.reloadTimer / this.def.reloadTime : null;
  }
  /** HUD ammo text. */
  get ammoLabel(): { text: string; low: boolean } {
    const d = this.def;
    if (d.kind === 'melee') return { text: '—', low: false };
    if (d.kind === 'grenade') return { text: `× ${this.mag}`, low: this.mag === 0 };
    const res = Number.isFinite(this.reserve) ? String(this.reserve) : '∞';
    return { text: `${this.mag} <small>/ ${res}</small>`, low: this.mag <= Math.min(5, d.magSize / 5) };
  }

  resize(aspect: number): void {
    this.vmCamera.aspect = aspect;
    this.vmCamera.updateProjectionMatrix();
  }

  /** Knife + pistol always; a primary only if bought; flashbangs only while you have some. */
  owns(id: WeaponId): boolean {
    if (id === 'flash') return this.ammo.flash.mag > 0;
    return !this.loadout || id === 'knife' || id === 'pistol' || this.loadout.primary === id;
  }

  /** Apply a (Defusal) inventory; equips a newly bought primary. */
  setLoadout(l: { primary: WeaponId | null; flashes: number } | null): void {
    const gained = l?.primary && l.primary !== this.loadout?.primary ? l.primary : null;
    this.loadout = l;
    this.ammo.flash.mag = l ? l.flashes : Math.max(this.ammo.flash.mag, 0);
    if (gained) {
      this.ammo[gained] = { mag: WEAPONS[gained].magSize, reserve: WEAPONS[gained].reserve };
      this.switchTo(gained);
    } else if (!this.owns(this.current)) {
      this.switchTo(l?.primary ?? 'pistol');
    }
  }

  switchTo(id: WeaponId): void {
    if (id === this.current || !this.owns(id)) return;
    this.setZoom(0);
    this.last = this.current;
    this.current = id;
    this.reloadTimer = this.swing = this.switchBackTimer = 0; // switching cancels reload
    this.deployTimer = this.def.deployTime;
    this.cooldown = 0;
    for (const s of SLOTS) this.models[s].visible = s === id;
    this.ev.onSwitch(this.def);
  }

  toggleLast(): void { this.switchTo(this.last); }

  /** Scroll wheel: next / previous slot (skips an empty flashbang slot). */
  cycle(step: 1 | -1): void {
    let i = SLOTS.indexOf(this.current);
    for (let n = 0; n < SLOTS.length; n++) {
      i = (i + step + SLOTS.length) % SLOTS.length;
      if (this.owns(SLOTS[i])) return this.switchTo(SLOTS[i]);
    }
  }

  /** Fresh loadout on (re)spawn: full mags, flashbangs, best weapon out, no recoil / scope. */
  reset(): void {
    this.refill();
    if (this.loadout) this.ammo.flash.mag = this.loadout.flashes;
    const best = this.loadout ? this.loadout.primary ?? 'pistol' : 'rifle';
    if (!this.owns(this.current)) this.current = 'knife'; // so switchTo below always runs from a valid slot
    if (this.current !== best) this.switchTo(best);
    this.last = 'pistol';
    this.setZoom(0);
    this.reloadTimer = this.cooldown = this.punchPitch = this.punchYaw = this.swing = this.switchBackTimer = 0;
    this.deployTimer = this.def.deployTime;
  }

  reload(): void {
    const a = this.ammo[this.current];
    if (this.def.kind !== 'gun' || this.reloadTimer > 0 || a.mag >= this.def.magSize || a.reserve <= 0) return;
    this.setZoom(0);
    this.reloadTimer = this.def.reloadTime;
    this.ev.onReload(this.def);
  }

  /** Fixed 60 Hz update: timers, firing, recoil recovery. */
  tick(dt: number, ctx: FireContext): void {
    const def = this.def;
    const decay = Math.exp(-def.recoilRecovery * dt);
    this.punchPitch *= decay;
    this.punchYaw *= decay;
    if (this.deployTimer > 0) this.deployTimer -= dt;
    if (this.reloadTimer > 0) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) this.finishReload();
    }
    if (this.switchBackTimer > 0 && (this.switchBackTimer -= dt) <= 0) {
      this.switchTo(this.last === 'flash' ? 'rifle' : this.last);
      return;
    }
    if (!ctx.trigger) this.triggerLatch = false;
    const secPressed = ctx.secondary && !this.secondaryLatch;
    this.secondaryLatch = ctx.secondary;
    this.cooldown -= dt;
    const ready = this.cooldown <= 1e-6 && this.deployTimer <= 0 && this.reloadTimer <= 0 && this.switchBackTimer <= 0;

    if (def.kind === 'gun') {
      if (secPressed && def.zoomFov.length && this.reloadTimer <= 0) this.setZoom((this.zoom + 1) % (def.zoomFov.length + 1));
      const wantsFire = ctx.trigger && (def.automatic || !this.triggerLatch);
      if (wantsFire && ready) {
        if (this.mag <= 0) {
          this.triggerLatch = true;
          this.ev.onDryFire();
          this.reload();
        } else {
          this.fireGun(ctx);
          // Carry sub-tick remainder only from >= 0, so tick 0 → 6 → 12 for a 0.1 s interval.
          this.cooldown = Math.max(this.cooldown, 0) + def.fireInterval;
        }
      }
    } else if (def.kind === 'melee') {
      if (ready && (ctx.trigger || ctx.secondary)) {
        const heavy = !ctx.trigger; // left wins if both are held
        this.cooldown = meleeInterval(heavy);
        this.startSwing(heavy ? 0.35 : 0.25, heavy);
        this.ev.onFire({ weapon: def, origin: [...ctx.eye], dir: aim(ctx.yaw, ctx.pitch), heavy });
      }
    } else if (ctx.trigger && !this.triggerLatch && ready && this.mag > 0) {
      this.triggerLatch = true;
      this.ammo.flash.mag--;
      this.cooldown = def.fireInterval;
      this.startSwing(0.3, true);
      this.ev.onThrow([...ctx.eye], aim(ctx.yaw, ctx.pitch));
      if (this.mag <= 0) this.switchBackTimer = 0.35;
      else this.deployTimer = def.deployTime + 0.3;
    }
    if (this.cooldown < 0) this.cooldown = 0;
  }

  /** Per-frame viewmodel animation (kick, bob, reload dip, swing, muzzle flash). */
  animate(dt: number, speed: number, onGround: boolean): void {
    const def = this.def;
    this.kick *= Math.exp(-dt * 16);
    this.flashTimer -= dt;
    this.swing = Math.max(0, this.swing - dt / this.swingDur);
    const moveAmt = onGround ? Math.min(speed / PLAYER_CFG.runSpeed, 1) : 0;
    this.bobT += dt * (4 + 6 * moveAmt) * (moveAmt > 0.05 ? 1 : 0.25);
    let dip = 0;
    if (this.reloadTimer > 0) dip = Math.sin((1 - this.reloadTimer / def.reloadTime) * Math.PI);
    if (this.deployTimer > 0 && this.swing <= 0) dip = Math.max(dip, Math.min(1, this.deployTimer / def.deployTime));
    poseViewmodel(this.models[this.current], this.current, {
      bobT: this.bobT, moveAmt, kick: this.kick, dip, swing: this.swing, heavy: this.swingHeavy,
      flash: this.flashTimer > 0,
    });
  }

  private refill(): void {
    for (const id of SLOTS) this.ammo[id] = { mag: WEAPONS[id].magSize, reserve: WEAPONS[id].reserve };
  }

  private setZoom(level: number): void {
    if (level === this.zoom) return;
    this.zoom = level;
    this.ev.onScope(level);
  }

  private startSwing(dur: number, heavy: boolean): void {
    this.swing = 1;
    this.swingDur = dur;
    this.swingHeavy = heavy;
  }

  private finishReload(): void {
    const a = this.ammo[this.current];
    const take = Math.min(this.def.magSize - a.mag, a.reserve);
    a.mag += take;
    a.reserve -= take;
    this.reloadTimer = 0;
  }

  private fireGun(ctx: FireContext): void {
    const def = this.def;
    this.ammo[this.current].mag--;
    this.triggerLatch = true;
    // Inaccuracy: first shot standing still is near-perfect; running/jumping is punished.
    const runFrac = Math.min(Math.max((ctx.speed - PLAYER_CFG.walkSpeed * 0.5) / (PLAYER_CFG.runSpeed - PLAYER_CFG.walkSpeed * 0.5), 0), 1);
    const moving = def.zoomFov.length ? Math.min(ctx.speed / 1.2, 1) : runFrac; // snipers: any real movement hurts
    let spread = (this.zoom > 0 ? def.scopedSpread : def.spread) + def.moveSpread * moving + (ctx.onGround ? 0 : def.airSpread);
    if (ctx.crouched) spread *= 0.6;
    const r = spread * Math.sqrt(Math.random());
    const a = Math.random() * Math.PI * 2;
    // Aim = view + current punch (crosshair stays truthful), then add punch for the next shot.
    const dir = aim(ctx.yaw + this.punchYaw + Math.cos(a) * r, ctx.pitch + this.punchPitch + Math.sin(a) * r);
    this.punchPitch += def.recoilPitch;
    this.punchYaw += (Math.random() * 2 - 1) * def.recoilYaw;
    this.kick = 1;
    this.flashTimer = MUZZLE_FLASH_S;
    this.ev.onFire({ weapon: def, origin: [ctx.eye[0], ctx.eye[1], ctx.eye[2]], dir, heavy: false });
    if (def.zoomFov.length) this.setZoom(0); // bolt action: firing unscopes
  }
}

function aim(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}
