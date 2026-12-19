/**
 * Weapon state machine (ticked at 60 Hz): 5 slots (rifle, pistol, knife,
 * flashbang, AWP), fire / melee / throw, reload + auto-reload, AWP scope,
 * Valorant rifle ADS. Recoil / spread math lives in recoil.ts (room rules from
 * presets.ts). Viewmodels live in their own scene so they never clip into walls.
 */
import type { Vec3 } from './mapData';
import { SLOTS, WEAPONS, meleeInterval, type WeaponDef, type WeaponId } from './weaponDefs';
import { ADS, AUTO_RELOAD_DELAY, DEFAULT_SETTINGS, adsAllowed, type RoomSettings } from './presets';
import { Recoil, spreadFor } from './recoil';
import { ViewmodelRig } from './viewmodelRig';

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

export class WeaponSystem {
  current: WeaponId = 'rifle';
  /** Room rules (preset, recoil, auto-reload); set by Game.applyRules. */
  rules: RoomSettings = { ...DEFAULT_SETTINGS };
  readonly recoil = new Recoil();
  /** Valorant rifle right-click zoom. */
  ads = false;
  /** Scope level: 0 = unscoped, n = WEAPONS[current].zoomFov[n-1]. */
  zoom = 0;
  readonly vm: ViewmodelRig;

  private last: WeaponId = 'pistol';
  /** Defusal inventory; null = every weapon (FFA / TDM / warmup / offline). */
  private loadout: { primary: WeaponId | null; flashes: number } | null = null;
  private ammo = {} as Record<WeaponId, { mag: number; reserve: number }>;
  private cooldown = 0;
  private reloadTimer = 0;
  private autoReloadTimer = 0;
  private deployTimer = 0;
  private switchBackTimer = 0; // after throwing the last grenade
  private triggerLatch = false;
  private secondaryLatch = false;

  constructor(private readonly ev: WeaponEvents, aspect: number) {
    this.vm = new ViewmodelRig(aspect, this.current);
    this.refill();
    this.deployTimer = WEAPONS.rifle.deployTime;
  }

  get def(): WeaponDef { return WEAPONS[this.current]; }
  get mag(): number { return this.ammo[this.current].mag; }
  get reserve(): number { return this.ammo[this.current].reserve; }
  get flashbangs(): number { return this.ammo.flash.mag; }
  get punchPitch(): number { return this.recoil.pitch; }
  get punchYaw(): number { return this.recoil.yaw; }
  /** Move-speed multiplier for the weapon in hand (and scope / ADS state). */
  get moveMult(): number { return this.zoom > 0 ? this.def.scopedMoveMult : this.def.moveMult * (this.ads ? ADS.moveMult : 1); }
  /** Camera FOV for a base FOV: AWP scope levels, a light ADS zoom, or the base. */
  fovFor(base: number): number {
    if (this.zoom > 0) return this.def.zoomFov[this.zoom - 1] ?? base;
    if (!this.ads) return base;
    return (2 * Math.atan(Math.tan((base * Math.PI) / 360) / ADS.zoom) * 180) / Math.PI;
  }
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

  /** New room rules: ADS only exists for the Valorant rifle. */
  setRules(r: RoomSettings): void {
    this.rules = r;
    if (!adsAllowed(r, this.current)) this.setAds(false);
    if (!r.autoReload) this.autoReloadTimer = 0;
  }

  switchTo(id: WeaponId): void {
    if (id === this.current || !this.owns(id)) return;
    this.setZoom(0);
    this.setAds(false);
    this.last = this.current;
    this.current = id;
    this.reloadTimer = this.autoReloadTimer = this.switchBackTimer = 0; // switching cancels reload
    this.recoil.reset();
    this.deployTimer = this.def.deployTime;
    this.cooldown = 0;
    this.vm.show(id);
    this.ev.onSwitch(this.def);
  }

  toggleLast(): void { this.switchTo(this.last); }

  /** Weapon keys: 1–5 slots, wheel cycles, Q last weapon, R reload. */
  onKey(code: string): void {
    const slot = /^Digit([1-5])$/.exec(code);
    if (slot) this.switchTo(SLOTS[Number(slot[1]) - 1]);
    else if (code === 'WheelDown') this.cycle(1);
    else if (code === 'WheelUp') this.cycle(-1);
    else if (code === 'KeyQ') this.toggleLast();
    else if (code === 'KeyR') this.reload();
  }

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
    this.setAds(false);
    this.recoil.reset();
    this.reloadTimer = this.autoReloadTimer = this.cooldown = this.switchBackTimer = 0;
    this.vm.show(this.current);
    this.deployTimer = this.def.deployTime;
  }

  reload(): void {
    const a = this.ammo[this.current];
    this.autoReloadTimer = 0;
    if (this.def.kind !== 'gun' || this.reloadTimer > 0 || a.mag >= this.def.magSize || a.reserve <= 0) return;
    this.setZoom(0);
    this.setAds(false);
    this.reloadTimer = this.def.reloadTime;
    this.ev.onReload(this.def);
  }

  /** Fixed 60 Hz update: timers, firing, recoil recovery. */
  tick(dt: number, ctx: FireContext): void {
    const def = this.def;
    this.recoil.tick(dt, def, this.rules);
    if (this.deployTimer > 0) this.deployTimer -= dt;
    if (this.autoReloadTimer > 0 && (this.autoReloadTimer -= dt) <= 0) this.reload();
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
      else if (secPressed && adsAllowed(this.rules, def.id) && this.reloadTimer <= 0) this.setAds(!this.ads);
      const wantsFire = ctx.trigger && (def.automatic || !this.triggerLatch);
      if (ctx.trigger && !this.triggerLatch && this.mag <= 0 && this.reloadTimer <= 0) {
        this.triggerLatch = true; // a fresh click on empty reloads at once (a dry click only with nothing left to load)
        if (this.reserve > 0) this.reload();
        else if (ready) this.ev.onDryFire();
      } else if (wantsFire && ready && this.mag > 0) {
        this.fireGun(ctx);
        // Carry sub-tick remainder only from >= 0, so tick 0 → 6 → 12 for a 0.1 s interval.
        this.cooldown = Math.max(this.cooldown, 0) + def.fireInterval / (this.ads ? ADS.fireRate : 1);
      }
    } else if (def.kind === 'melee') {
      if (ready && (ctx.trigger || ctx.secondary)) {
        const heavy = !ctx.trigger; // left wins if both are held
        this.cooldown = meleeInterval(heavy);
        this.vm.startSwing(heavy ? 0.35 : 0.25, heavy);
        this.ev.onFire({ weapon: def, origin: [...ctx.eye], dir: aim(ctx.yaw, ctx.pitch), heavy });
      }
    } else if (ctx.trigger && !this.triggerLatch && ready && this.mag > 0) {
      this.triggerLatch = true;
      this.ammo.flash.mag--;
      this.cooldown = def.fireInterval;
      this.vm.startSwing(0.3, true);
      this.ev.onThrow([...ctx.eye], aim(ctx.yaw, ctx.pitch));
      if (this.mag <= 0) this.switchBackTimer = 0.35;
      else this.deployTimer = def.deployTime + 0.3;
    }
    if (this.cooldown < 0) this.cooldown = 0;
  }

  /** Per-frame viewmodel animation (kick, bob, reload dip, swing, muzzle flash). */
  animate(dt: number, speed: number, onGround: boolean): void {
    const deploy = this.deployTimer > 0 ? this.deployTimer / this.def.deployTime : 0;
    this.vm.animate(dt, this.current, speed, onGround, this.reloadProgress, deploy);
  }

  private refill(): void {
    for (const id of SLOTS) this.ammo[id] = { mag: WEAPONS[id].magSize, reserve: WEAPONS[id].reserve };
  }

  private setZoom(level: number): void {
    if (level === this.zoom) return;
    this.zoom = level;
    this.ev.onScope(level);
  }

  private setAds(on: boolean): void {
    if (on === this.ads) return;
    this.ads = on;
    this.ev.onScope(on ? 1 : 0);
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
    const a = this.ammo[this.current];
    a.mag--;
    this.triggerLatch = true;
    if (a.mag === 0 && a.reserve > 0 && this.rules.autoReload) this.autoReloadTimer = AUTO_RELOAD_DELAY;
    const st = { speed: ctx.speed, onGround: ctx.onGround, crouched: ctx.crouched, scoped: this.zoom > 0, ads: this.ads };
    const r = spreadFor(def, this.rules, st, this.recoil.shots) * Math.sqrt(Math.random());
    const ang = Math.random() * Math.PI * 2;
    // Aim = view + current punch (crosshair stays truthful), then add punch for the next shot.
    const dir = aim(ctx.yaw + this.recoil.yaw + Math.cos(ang) * r, ctx.pitch + this.recoil.pitch + Math.sin(ang) * r);
    this.recoil.fire(def, this.rules, this.ads);
    this.vm.fired();
    this.ev.onFire({ weapon: def, origin: [ctx.eye[0], ctx.eye[1], ctx.eye[2]], dir, heavy: false });
    if (def.zoomFov.length) this.setZoom(0); // bolt action: firing unscopes
  }
}

function aim(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}
