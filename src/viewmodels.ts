/**
 * First-person viewmodels: flat greybox models (Minimal visual tier) or the detailed
 * merged ones from viewmodelBuilder.ts, plus an unlit cross-shaped muzzle flash
 * (MeshBasicMaterial, no lights). Posed per frame, including the F inspect.
 */
import * as THREE from 'three';
import type { WeaponId } from './weaponDefs';
import { buildDetailed } from './viewmodelBuilder';

export const BASE_POS: Record<WeaponId, THREE.Vector3> = {
  rifle: new THREE.Vector3(0.17, -0.16, -0.62),
  pistol: new THREE.Vector3(0.13, -0.12, -0.4),
  knife: new THREE.Vector3(0.16, -0.15, -0.38),
  flash: new THREE.Vector3(0.15, -0.14, -0.36),
  awp: new THREE.Vector3(0.16, -0.17, -0.6),
  deagle: new THREE.Vector3(0.13, -0.13, -0.42),
  smoke: new THREE.Vector3(0.15, -0.14, -0.36),
  he: new THREE.Vector3(0.15, -0.14, -0.36),
};

export const INSPECT_S = 2.2;

/** Animation inputs for one frame. */
export interface PoseState {
  bobT: number;
  moveAmt: number;
  kick: number; // 1 → 0 after a shot
  dip: number; // 0..1 reload / deploy lowering
  swing: number; // 1 → 0 knife / throw animation progress (1 = just started)
  heavy: boolean; // stab vs slash, throw = heavy
  flash: boolean; // muzzle flash visible
  inspect: number; // 0 = none, else 0 → 1 progress of the F inspect
}

let mats: Record<'dark' | 'mid' | 'tan' | 'steel' | 'green' | 'flash' | 'vcol', THREE.Material> | null = null;

/** `detailed`: merged vertex-coloured model (1 draw call); else the flat greybox. */
export function buildViewmodel(id: WeaponId, detailed = true): THREE.Group {
  mats ??= {
    vcol: new THREE.MeshLambertMaterial({ vertexColors: true }),
    dark: new THREE.MeshLambertMaterial({ color: 0x26282c }),
    mid: new THREE.MeshLambertMaterial({ color: 0x55585e }),
    tan: new THREE.MeshLambertMaterial({ color: 0x8a6a45 }),
    steel: new THREE.MeshLambertMaterial({ color: 0xb8c0c8 }),
    green: new THREE.MeshLambertMaterial({ color: 0x4d5a3a }),
    flash: new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95, depthWrite: false }),
  };
  const m = mats;
  const g = new THREE.Group();
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, rx = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.x = rx;
    g.add(mesh);
  };
  let muzzleZ = 0;
  if (detailed) {
    const d = buildDetailed(id, m.vcol);
    g.add(d.mesh);
    muzzleZ = d.muzzleZ;
  } else if (id === 'rifle') {
    add(0.07, 0.09, 0.42, 0, 0, 0, m.dark); // receiver
    add(0.03, 0.03, 0.3, 0, 0.015, -0.36, m.mid); // barrel
    add(0.055, 0.055, 0.18, 0, 0.005, -0.27, m.tan); // handguard
    add(0.045, 0.16, 0.07, 0, -0.11, -0.05, m.mid, 0.25); // magazine
    add(0.04, 0.11, 0.05, 0, -0.09, 0.12, m.dark, -0.3); // grip
    add(0.06, 0.08, 0.18, 0, -0.01, 0.29, m.tan); // stock
    add(0.015, 0.035, 0.04, 0, 0.06, -0.06, m.mid); // sight
    muzzleZ = -0.52;
  } else if (id === 'pistol' || id === 'deagle') {
    const k = id === 'deagle' ? 1.25 : 1;
    add(0.045 * k, 0.06 * k, 0.2 * k, 0, 0, 0, id === 'deagle' ? m.steel : m.mid); // slide
    add(0.04, 0.12, 0.06, 0, -0.08, 0.06, m.dark, -0.25); // grip
    add(0.012, 0.015, 0.012, 0, 0.037, -0.09, m.dark); // front sight
    muzzleZ = -0.11 * k;
  } else if (id === 'awp') {
    add(0.075, 0.09, 0.5, 0, 0, 0.02, m.green); // body
    add(0.032, 0.032, 0.5, 0, 0.012, -0.47, m.dark); // long barrel
    add(0.05, 0.05, 0.26, 0, 0.1, -0.02, m.dark); // scope tube
    add(0.065, 0.065, 0.04, 0, 0.1, -0.16, m.dark); // scope bell
    add(0.04, 0.12, 0.06, 0, -0.1, 0.1, m.dark, -0.3); // grip
    add(0.065, 0.1, 0.2, 0, -0.02, 0.33, m.green); // stock
    add(0.012, 0.012, 0.06, 0.05, 0.03, 0.05, m.mid); // bolt handle
    muzzleZ = -0.73;
  } else if (id === 'knife') {
    add(0.035, 0.035, 0.13, 0, 0, 0.05, m.dark); // handle
    add(0.07, 0.02, 0.02, 0, 0, -0.02, m.mid); // guard
    add(0.012, 0.04, 0.2, 0, 0.008, -0.13, m.steel); // blade
  } else {
    add(0.055, 0.1, 0.055, 0, 0, 0, id === 'he' ? m.green : id === 'smoke' ? m.mid : m.steel); // grenade can
    add(0.04, 0.02, 0.04, 0, 0.06, 0, m.mid); // fuse head
    add(0.012, 0.012, 0.07, 0.03, 0.06, 0.01, m.steel); // spoon
  }
  if (muzzleZ) {
    // Tiny unlit cross of 3 thin boxes: reads as a flash, costs 3 draw calls for 40 ms.
    const flash = new THREE.Group();
    flash.add(
      new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.025, 0.025), m.flash),
      new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.16, 0.025), m.flash),
      new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.12), m.flash),
    );
    flash.position.set(0, 0.015, muzzleZ);
    flash.visible = false;
    g.add(flash);
    g.userData.flash = flash;
  }
  g.position.copy(BASE_POS[id]);
  return g;
}

export function poseViewmodel(g: THREE.Group, id: WeaponId, s: PoseState): void {
  const base = BASE_POS[id];
  const breathe = 0.002 + 0.012 * s.moveAmt;
  let x = base.x + Math.sin(s.bobT) * breathe;
  let y = base.y - Math.abs(Math.cos(s.bobT)) * breathe - s.dip * 0.22;
  let z = base.z + s.kick * (id === 'awp' ? 0.1 : 0.05);
  let rx = s.kick * (id === 'awp' ? 0.2 : 0.1) - s.dip * 0.5;
  let ry = 0;
  let rz = s.dip * 0.35;
  if (s.inspect > 0) {
    const p = s.inspect, ease = Math.sin(Math.min(1, p) * Math.PI); // 0 → 1 → 0
    if (id === 'knife' || id === 'deagle' || id === 'pistol') { // flip it over in the hand
      const spin = p < 0.3 ? 0 : Math.min(1, (p - 0.3) / 0.45);
      rz += (1 - Math.cos(spin * Math.PI)) * Math.PI; // one smooth full turn
      ry = ease * 0.7; x -= ease * 0.06; y += ease * 0.03;
    } else { // long guns: tilt to one side, then the other
      const side = Math.sin(p * Math.PI * 2);
      ry = ease * 0.55; rz += side * 0.7; x -= ease * 0.08; y += ease * 0.04; rx -= ease * 0.15;
    }
  }
  if (s.swing > 0) {
    const p = 1 - s.swing; // 0 → 1
    const arc = Math.sin(p * Math.PI);
    if (id === 'knife' && !s.heavy) { // slash: right-to-left sweep
      x -= arc * 0.16; ry = 0.9 * arc - 0.3; rz += 0.6 * arc; z -= arc * 0.06;
    } else if (id === 'knife') { // stab: forward thrust
      z -= arc * 0.24; y += arc * 0.04; rx -= arc * 0.25;
    } else { // throw: arm forward and up
      z -= arc * 0.3; y += arc * 0.12; rx += arc * 0.9;
    }
  }
  g.position.set(x, y, z);
  g.rotation.set(rx, ry, rz);
  const flash = g.userData.flash as THREE.Object3D | undefined;
  if (flash) {
    flash.visible = s.flash;
    if (s.flash) flash.rotation.z = Math.random() * Math.PI;
  }
}
