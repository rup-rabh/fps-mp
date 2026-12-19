/**
 * Weapon state machine (ticked at 60 Hz): 5 key slots (rifle · Deagle / P-12 · knife ·
 * flash / smoke / HE · AWP), fire / melee / throw, reload + auto-reload, AWP scope,
 * Valorant rifle ADS, F inspect, Q last weapon. What you carry lives in inventory.ts;
 * recoil / spread math in recoil.ts (room rules from presets.ts). Viewmodels live in their
 * own scene so they never clip into walls (viewmodelRig.ts).
 */
import type { Vec3 } from './mapData';
import { WEAPONS, isGrenade, meleeInterval, type GrenadeId, type WeaponDef, type WeaponId } from './weaponDefs';
import { ADS, AUTO_RELOAD_DELAY, DEFAULT_SETTINGS, adsAllowed, type RoomSettings } from './presets';
import { Recoil, spreadFor } from './recoil';
import { ViewmodelRig } from './viewmodelRig';
import { Inventory, type InvLoadout } from './inventory';
import { flagsFor, type VisualFlags } from './visualTiers';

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
  onThrow(origin: Vec3, dir: Vec3, kind: GrenadeId): void;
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
  readonly inv = new Inventory();
  /** Visual-tier flags in force (detailed guns, inspect, …). */
  vis: VisualFlags = flagsFor(DEFAULT_SETTINGS.visualTier, DEFAULT_SETTINGS.visualFlags);

  private last: WeaponId = 'pistol';
  private cooldown = 0;
  private reloadTimer = 0;
  private autoReloadTimer = 0;
  private deployTimer = 0;
  private switchBackTimer = 0; // after throwing the last grenade
  private triggerLatch = false;
  private secondaryLatch = false;

  constructor(private readonly ev: WeaponEvents, aspect: number) {
    this.vm = new ViewmodelRig(aspect, this.current);
    this.deployTimer = WEAPONS.rifle.deployTime;
  }

  get def(): WeaponDef { return WEAPONS[this.current]; }
  get mag(): number { return this.inv.ammo[this.current].mag; }
  get reserve(): number { return this.inv.ammo[this.current].reserve; }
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

  owns(id: WeaponId): boolean { return this.inv.owns(id); }

  /** Apply a (Defusal) inventory; equips a newly bought gun. */
  setLoadout(l: InvLoadout | null): void {
    const gained = this.inv.apply(l);
    if (gained) this.switchTo(gained);
    else if (!this.owns(this.current)) this.switchTo(this.inv.best());
  }

  /** New room rules: ADS only exists for the Valorant rifle; visual tier picks the viewmodels. */
  setRules(r: RoomSettings): void {
    this.rules = r;
    this.vis = flagsFor(r.visualTier, r.visualFlags);
    this.vm.setDetailed(this.vis.detailedGuns, this.current);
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

  /** Weapon keys: 1–5 slots (2 and 4 cycle), wheel, Q last weapon, R reload, F inspect. */
  onKey(code: string): void {
    const slot = /^Digit([1-5])$/.exec(code);
    const to = slot ? this.inv.pick(Number(slot[1]) - 1, this.current)
      : code === 'WheelDown' || code === 'WheelUp' ? this.inv.wheel(this.current, code === 'WheelDown' ? 1 : -1) : null;
    if (to) this.switchTo(to);
    else if (code === 'KeyQ') this.toggleLast();
    else if (code === 'KeyR') this.reload();
    else if (code === 'KeyF' && this.vis.inspect && this.deployTimer <= 0 && this.reloadTimer <= 0 && this.zoom === 0) this.vm.inspect();
  }

  /** Fresh loadout on (re)spawn: full mags, grenades, best weapon out, no recoil / scope. */
  reset(): void {
    this.inv.refill();
    const best = this.inv.best();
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
    const a = this.inv.ammo[this.current];
    this.autoReloadTimer = 0;
    if (this.def.kind !== 'gun' || this.reloadTimer > 0 || a.mag >= this.def.magSize || a.reserve <= 0) return;
    this.setZoom(0);
    this.setAds(false);
    this.vm.cancelInspect();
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
      const next = isGrenade(this.current) ? this.inv.nextGrenade(this.current) : null;
      this.switchTo(next ?? (this.owns(this.last) && !isGrenade(this.last) ? this.last : this.inv.best()));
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
        this.vm.cancelInspect();
        this.cooldown = meleeInterval(heavy);
        this.vm.startSwing(heavy ? 0.35 : 0.25, heavy);
        this.ev.onFire({ weapon: def, origin: [...ctx.eye], dir: aim(ctx.yaw, ctx.pitch), heavy });
      }
    } else if (ctx.trigger && !this.triggerLatch && ready && this.mag > 0) {
      this.triggerLatch = true;
      this.inv.ammo[this.current].mag--;
      this.cooldown = def.fireInterval;
      this.vm.cancelInspect();
      this.vm.startSwing(0.3, true);
      this.ev.onThrow([...ctx.eye], aim(ctx.yaw, ctx.pitch), this.current as GrenadeId);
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
    const a = this.inv.ammo[this.current];
    const take = Math.min(this.def.magSize - a.mag, a.reserve);
    a.mag += take;
    a.reserve -= take;
    this.reloadTimer = 0;
  }

  private fireGun(ctx: FireContext): void {
    const def = this.def;
    const a = this.inv.ammo[this.current];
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
