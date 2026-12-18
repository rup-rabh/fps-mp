/**
 * Hitscan weapons: definitions, fire/reload/switch state machine (ticked at
 * 60 Hz), view punch (recoil) and a procedural box viewmodel rendered in its
 * own scene so it never clips into walls.
 */
import * as THREE from 'three';
import type { Vec3 } from './mapData';
import { WEAPONS, type WeaponDef, type WeaponId } from './weaponDefs';

export { WEAPONS, type WeaponDef, type WeaponId };
import { PLAYER_CFG } from './playerController';


export interface FireContext {
  trigger: boolean;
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
}

export interface WeaponEvents {
  onFire(shot: ShotFired): void;
  onReload(def: WeaponDef): void;
  onDryFire(): void;
  onSwitch(def: WeaponDef): void;
}

const BASE_POS: Record<WeaponId, THREE.Vector3> = {
  rifle: new THREE.Vector3(0.17, -0.16, -0.62),
  pistol: new THREE.Vector3(0.13, -0.12, -0.4),
};

export class WeaponSystem {
  current: WeaponId = 'rifle';
  punchPitch = 0;
  punchYaw = 0;
  readonly vmScene = new THREE.Scene();
  readonly vmCamera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);

  private last: WeaponId = 'pistol';
  private ammo: Record<WeaponId, { mag: number; reserve: number }> = {
    rifle: { mag: WEAPONS.rifle.magSize, reserve: WEAPONS.rifle.reserve },
    pistol: { mag: WEAPONS.pistol.magSize, reserve: WEAPONS.pistol.reserve },
  };
  private cooldown = 0;
  private reloadTimer = 0;
  private deployTimer = 0;
  private triggerLatch = false;
  private models: Record<WeaponId, THREE.Group>;
  private flashTimer = 0;
  private kick = 0;
  private bobT = 0;

  constructor(private readonly ev: WeaponEvents, aspect: number) {
    this.vmCamera.aspect = aspect;
    this.vmCamera.updateProjectionMatrix();
    this.vmScene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 2, 1);
    this.vmScene.add(sun);
    this.models = { rifle: buildModel('rifle'), pistol: buildModel('pistol') };
    this.vmScene.add(this.models.rifle, this.models.pistol);
    this.models.pistol.visible = false;
    this.deployTimer = WEAPONS.rifle.deployTime;
  }

  get def(): WeaponDef { return WEAPONS[this.current]; }
  get mag(): number { return this.ammo[this.current].mag; }
  get reserve(): number { return this.ammo[this.current].reserve; }
  /** 0..1 reload progress, or null when not reloading. */
  get reloadProgress(): number | null {
    return this.reloadTimer > 0 ? 1 - this.reloadTimer / this.def.reloadTime : null;
  }

  resize(aspect: number): void {
    this.vmCamera.aspect = aspect;
    this.vmCamera.updateProjectionMatrix();
  }

  switchTo(id: WeaponId): void {
    if (id === this.current) return;
    this.last = this.current;
    this.current = id;
    this.reloadTimer = 0; // switching cancels reload
    this.deployTimer = this.def.deployTime;
    this.cooldown = 0;
    this.models.rifle.visible = id === 'rifle';
    this.models.pistol.visible = id === 'pistol';
    this.ev.onSwitch(this.def);
  }

  toggleLast(): void { this.switchTo(this.last); }

  /** Fresh loadout on (re)spawn: full mags, rifle out, no recoil. */
  reset(): void {
    for (const id of Object.keys(this.ammo) as WeaponId[]) {
      this.ammo[id] = { mag: WEAPONS[id].magSize, reserve: WEAPONS[id].reserve };
    }
    if (this.current !== 'rifle') this.switchTo('rifle');
    this.reloadTimer = this.cooldown = this.punchPitch = this.punchYaw = 0;
    this.deployTimer = this.def.deployTime;
  }

  reload(): void {
    const a = this.ammo[this.current];
    if (this.reloadTimer > 0 || a.mag >= this.def.magSize || a.reserve <= 0) return;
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

    if (!ctx.trigger) this.triggerLatch = false;
    this.cooldown -= dt;
    const wantsFire = ctx.trigger && (def.automatic || !this.triggerLatch);
    if (wantsFire && this.cooldown <= 1e-6 && this.deployTimer <= 0 && this.reloadTimer <= 0) {
      if (this.mag <= 0) {
        this.triggerLatch = true;
        this.ev.onDryFire();
        this.reload();
      } else {
        this.fire(ctx);
        // Carry sub-tick remainder only from >= 0, so tick 0 → 6 → 12 for a 0.1 s interval.
        this.cooldown = Math.max(this.cooldown, 0) + def.fireInterval;
      }
    }
    if (this.cooldown < 0) this.cooldown = 0;
  }

  private finishReload(): void {
    const a = this.ammo[this.current];
    const take = Math.min(this.def.magSize - a.mag, a.reserve);
    a.mag += take;
    a.reserve -= take;
    this.reloadTimer = 0;
  }

  private fire(ctx: FireContext): void {
    const def = this.def;
    this.ammo[this.current].mag--;
    this.triggerLatch = true;

    // Inaccuracy: first shot standing still is near-perfect; running/jumping is punished.
    const runFrac = Math.min(Math.max((ctx.speed - PLAYER_CFG.walkSpeed * 0.5) / (PLAYER_CFG.runSpeed - PLAYER_CFG.walkSpeed * 0.5), 0), 1);
    let spread = def.spread + def.moveSpread * runFrac + (ctx.onGround ? 0 : def.airSpread);
    if (ctx.crouched) spread *= 0.6;
    const r = spread * Math.sqrt(Math.random());
    const a = Math.random() * Math.PI * 2;

    // Aim = view + current punch (crosshair stays truthful), then add punch for the next shot.
    const yaw = ctx.yaw + this.punchYaw + Math.cos(a) * r;
    const pitch = ctx.pitch + this.punchPitch + Math.sin(a) * r;
    const cp = Math.cos(pitch);
    const dir: Vec3 = [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];

    this.punchPitch += def.recoilPitch;
    this.punchYaw += (Math.random() * 2 - 1) * def.recoilYaw;
    this.kick = 1;
    this.flashTimer = 0.045;
    this.ev.onFire({ weapon: def, origin: [ctx.eye[0], ctx.eye[1], ctx.eye[2]], dir });
  }

  /** Per-frame viewmodel animation (kick, bob, reload dip, muzzle flash). */
  animate(dt: number, speed: number, onGround: boolean): void {
    const def = this.def;
    this.kick *= Math.exp(-dt * 16);
    this.flashTimer -= dt;
    const moveAmt = onGround ? Math.min(speed / PLAYER_CFG.runSpeed, 1) : 0;
    this.bobT += dt * (4 + 6 * moveAmt) * (moveAmt > 0.05 ? 1 : 0.25);

    let dip = 0;
    if (this.reloadTimer > 0) dip = Math.sin((1 - this.reloadTimer / def.reloadTime) * Math.PI);
    if (this.deployTimer > 0) dip = Math.max(dip, this.deployTimer / def.deployTime);

    const g = this.models[this.current];
    const base = BASE_POS[this.current];
    const breathe = 0.002 + 0.012 * moveAmt;
    g.position.set(
      base.x + Math.sin(this.bobT) * breathe,
      base.y - Math.abs(Math.cos(this.bobT)) * breathe - dip * 0.22,
      base.z + this.kick * 0.05,
    );
    g.rotation.set(this.kick * 0.1 - dip * 0.5, 0, dip * 0.35);

    const flash = g.userData.flash as THREE.Object3D;
    flash.visible = this.flashTimer > 0;
    if (flash.visible) flash.rotation.z = Math.random() * Math.PI;
  }
}

let mats: { dark: THREE.Material; mid: THREE.Material; tan: THREE.Material; flash: THREE.Material } | null = null;

function buildModel(id: WeaponId): THREE.Group {
  mats ??= {
    dark: new THREE.MeshLambertMaterial({ color: 0x26282c }),
    mid: new THREE.MeshLambertMaterial({ color: 0x55585e }),
    tan: new THREE.MeshLambertMaterial({ color: 0x8a6a45 }),
    flash: new THREE.MeshBasicMaterial({
      color: 0xffcc66, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    }),
  };
  const m = mats;
  const g = new THREE.Group();
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, rx = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.x = rx;
    g.add(mesh);
  };
  let muzzleZ: number;
  if (id === 'rifle') {
    add(0.07, 0.09, 0.42, 0, 0, 0, m.dark); // receiver
    add(0.03, 0.03, 0.3, 0, 0.015, -0.36, m.mid); // barrel
    add(0.055, 0.055, 0.18, 0, 0.005, -0.27, m.tan); // handguard
    add(0.045, 0.16, 0.07, 0, -0.11, -0.05, m.mid, 0.25); // magazine
    add(0.04, 0.11, 0.05, 0, -0.09, 0.12, m.dark, -0.3); // grip
    add(0.06, 0.08, 0.18, 0, -0.01, 0.29, m.tan); // stock
    add(0.015, 0.035, 0.04, 0, 0.06, -0.06, m.mid); // sight
    muzzleZ = -0.52;
  } else {
    add(0.045, 0.06, 0.2, 0, 0, 0, m.mid); // slide
    add(0.04, 0.12, 0.06, 0, -0.08, 0.06, m.dark, -0.25); // grip
    add(0.012, 0.015, 0.012, 0, 0.037, -0.09, m.dark); // front sight
    muzzleZ = -0.11;
  }
  const flash = new THREE.Group();
  const plane = new THREE.PlaneGeometry(0.16, 0.16);
  const p1 = new THREE.Mesh(plane, m.flash);
  const p2 = new THREE.Mesh(plane, m.flash);
  p2.rotation.y = Math.PI / 2;
  const p3 = new THREE.Mesh(plane, m.flash);
  p3.rotation.x = Math.PI / 2;
  flash.add(p1, p2, p3);
  flash.position.set(0, 0.015, muzzleZ);
  flash.visible = false;
  g.add(flash);
  g.userData.flash = flash;
  g.position.copy(BASE_POS[id]);
  return g;
}
