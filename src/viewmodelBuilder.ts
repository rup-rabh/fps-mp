/**
 * Detailed procedural viewmodels (Light / Heavy visual tiers): every weapon is built from
 * boxes and cylinders, vertex-coloured and merged into ONE geometry (1 draw call) plus the
 * shared muzzle flash (viewmodels.ts). No textures, no extra lights. All original designs:
 *
 *   AR-7    wood stock + handguard, dark stamped receiver, curved mag, front-sight post
 *   Deagle  chunky steel slide with vents, angled grip, bold square muzzle
 *   P-12    compact polymer pistol
 *   AWP     olive chassis, long fluted barrel, scope tube + bells, bolt knob
 *   Knife   clip-point blade, guard, wrapped grip
 *   Nades   colour-coded canisters: blue = flash, grey = smoke, olive = HE
 */
import * as THREE from 'three';
import type { WeaponId } from './weaponDefs';

type Part = [geo: THREE.BufferGeometry, color: number];

const C = {
  wood: 0x7a4a26, woodDark: 0x5a3519, steel: 0x9aa3ad, steelDark: 0x3d4248, black: 0x1d1f22,
  poly: 0x2b2d31, olive: 0x56603d, oliveDark: 0x3f4730, blade: 0xc9d1d8, brass: 0xb08d3c,
  flash: 0x3f6fb8, smoke: 0x8c9094, he: 0x5d6b3a, white: 0xe8e8e8,
} as const;

function box(parts: Part[], w: number, h: number, d: number, x: number, y: number, z: number, c: number, rx = 0, rz = 0): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, 0, rz)));
  g.translate(x, y, z);
  parts.push([g, c]);
}

/** Cylinder along Z (barrels, tubes) or Y (`upright`: canisters). */
function cyl(parts: Part[], r: number, len: number, x: number, y: number, z: number, c: number, upright = false, seg = 8): void {
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  if (!upright) g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  parts.push([g, c]);
}

/** Merge parts into one vertex-coloured, non-indexed geometry. */
function merge(parts: Part[]): THREE.BufferGeometry {
  const flat = parts.map(([g, c]) => [g.index ? g.toNonIndexed() : g, new THREE.Color(c)] as const);
  const n = flat.reduce((s, [g]) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const [g, c] of flat) {
    const k = g.attributes.position.count;
    pos.set(g.attributes.position.array as Float32Array, o * 3);
    nor.set(g.attributes.normal.array as Float32Array, o * 3);
    for (let i = 0; i < k; i++) { col[(o + i) * 3] = c.r; col[(o + i) * 3 + 1] = c.g; col[(o + i) * 3 + 2] = c.b; }
    o += k;
  }
  for (const [g] of flat) g.dispose();
  for (const [g] of parts) g.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

function rifle(p: Part[]): number {
  box(p, 0.068, 0.085, 0.36, 0, 0, 0.02, C.steelDark); // receiver
  box(p, 0.06, 0.02, 0.3, 0, 0.05, 0.0, C.black); // dust cover
  box(p, 0.058, 0.065, 0.2, 0, 0.002, -0.26, C.wood); // lower handguard
  box(p, 0.05, 0.03, 0.18, 0, 0.045, -0.26, C.woodDark); // upper handguard
  cyl(p, 0.013, 0.26, 0, 0.012, -0.46, C.black); // barrel
  cyl(p, 0.009, 0.2, 0, 0.05, -0.33, C.steelDark); // gas tube
  box(p, 0.01, 0.05, 0.012, 0, 0.045, -0.55, C.black); // front-sight post
  box(p, 0.03, 0.02, 0.02, 0, 0.022, -0.58, C.black); // muzzle brake
  box(p, 0.025, 0.02, 0.04, 0, 0.06, -0.06, C.black); // rear sight
  box(p, 0.044, 0.09, 0.065, 0, -0.085, -0.07, C.steelDark, 0.12); // curved mag, 1/2
  box(p, 0.044, 0.09, 0.065, 0, -0.165, -0.04, C.steelDark, 0.42); // curved mag, 2/2
  box(p, 0.04, 0.11, 0.05, 0, -0.09, 0.14, C.woodDark, -0.35); // pistol grip
  box(p, 0.02, 0.035, 0.05, 0, -0.055, 0.07, C.black); // trigger guard
  box(p, 0.055, 0.075, 0.24, 0, -0.025, 0.32, C.wood, 0.1); // stock
  box(p, 0.058, 0.09, 0.02, 0, -0.04, 0.44, C.black, 0.1); // butt plate
  box(p, 0.012, 0.012, 0.05, 0.04, 0.03, 0.06, C.steel); // charging handle
  return -0.6;
}

function deagle(p: Part[]): number {
  box(p, 0.052, 0.07, 0.25, 0, 0.005, -0.01, C.steel); // slide
  box(p, 0.054, 0.02, 0.2, 0, 0.045, -0.02, C.steelDark); // top rib
  for (let i = 0; i < 4; i++) box(p, 0.056, 0.03, 0.008, 0, 0.012, 0.06 + i * 0.016, C.steelDark); // slide vents
  box(p, 0.05, 0.035, 0.24, 0, -0.04, -0.01, C.steelDark); // frame
  box(p, 0.06, 0.06, 0.035, 0, 0.0, -0.14, C.steelDark); // bold square muzzle
  box(p, 0.046, 0.14, 0.065, 0, -0.12, 0.08, C.black, -0.32); // angled grip
  box(p, 0.02, 0.04, 0.05, 0, -0.07, 0.01, C.steelDark); // trigger guard
  box(p, 0.012, 0.02, 0.012, 0, 0.06, -0.11, C.black); // front sight
  box(p, 0.03, 0.02, 0.012, 0, 0.06, 0.1, C.black); // rear sight
  box(p, 0.03, 0.02, 0.03, 0, 0.035, 0.125, C.steelDark); // hammer
  return -0.16;
}

function pistol(p: Part[]): number {
  box(p, 0.04, 0.05, 0.18, 0, 0, 0, C.steelDark); // slide
  box(p, 0.038, 0.03, 0.15, 0, -0.035, 0.0, C.poly); // frame
  box(p, 0.038, 0.11, 0.055, 0, -0.1, 0.06, C.poly, -0.22); // grip
  box(p, 0.016, 0.03, 0.04, 0, -0.06, -0.01, C.poly); // trigger guard
  box(p, 0.01, 0.014, 0.01, 0, 0.032, -0.08, C.white); // sight dot
  cyl(p, 0.009, 0.02, 0, 0.005, -0.095, C.black); // muzzle
  return -0.11;
}

function awp(p: Part[]): number {
  box(p, 0.075, 0.085, 0.46, 0, 0, 0.02, C.olive); // chassis
  box(p, 0.06, 0.04, 0.22, 0, -0.06, -0.12, C.oliveDark); // forend
  cyl(p, 0.016, 0.5, 0, 0.014, -0.48, C.black); // long barrel
  cyl(p, 0.024, 0.06, 0, 0.014, -0.74, C.black); // muzzle brake
  cyl(p, 0.024, 0.26, 0, 0.1, -0.02, C.black, false, 10); // scope tube
  cyl(p, 0.034, 0.05, 0, 0.1, -0.17, C.black, false, 10); // objective bell
  cyl(p, 0.03, 0.04, 0, 0.1, 0.12, C.black, false, 10); // eyepiece
  box(p, 0.02, 0.04, 0.03, 0, 0.065, -0.07, C.steelDark); // front ring
  box(p, 0.02, 0.04, 0.03, 0, 0.065, 0.05, C.steelDark); // rear ring
  box(p, 0.04, 0.12, 0.06, 0, -0.1, 0.12, C.black, -0.3); // grip
  box(p, 0.045, 0.08, 0.06, 0, -0.08, -0.02, C.black); // box mag
  box(p, 0.065, 0.1, 0.22, 0, -0.02, 0.35, C.olive); // stock
  box(p, 0.07, 0.03, 0.12, 0, 0.05, 0.34, C.oliveDark); // cheek rest
  cyl(p, 0.007, 0.06, 0.045, 0.03, 0.08, C.steel); // bolt handle
  box(p, 0.02, 0.02, 0.02, 0.075, 0.03, 0.08, C.steel); // bolt knob
  return -0.78;
}

function knife(p: Part[]): void {
  box(p, 0.034, 0.038, 0.12, 0, 0, 0.06, C.poly); // grip
  for (let i = 0; i < 3; i++) box(p, 0.036, 0.04, 0.008, 0, 0, 0.02 + i * 0.035, C.black); // wraps
  box(p, 0.075, 0.018, 0.02, 0, 0, -0.01, C.steelDark); // guard
  box(p, 0.01, 0.042, 0.16, 0, 0.004, -0.1, C.blade); // blade
  box(p, 0.01, 0.026, 0.06, 0, 0.016, -0.2, C.blade, -0.35); // clip point
  box(p, 0.011, 0.008, 0.15, 0, 0.022, -0.1, C.steel); // spine
}

function grenade(p: Part[], body: number): void {
  cyl(p, 0.03, 0.1, 0, 0, 0, body, true, 10); // canister
  cyl(p, 0.031, 0.012, 0, 0.03, 0, C.black, true, 10); // band
  cyl(p, 0.016, 0.025, 0, 0.062, 0, C.steelDark, true, 8); // fuse head
  box(p, 0.012, 0.01, 0.075, 0.028, 0.06, 0.012, C.steel, 0, 0.3); // spoon
  cyl(p, 0.012, 0.004, -0.022, 0.07, 0, C.steel, true, 8); // pin ring
}

/** Detailed model of `id` (vertex-coloured, single merged mesh) + where its muzzle is (0 = none). */
export function buildDetailed(id: WeaponId, mat: THREE.Material): { mesh: THREE.Mesh; muzzleZ: number } {
  const p: Part[] = [];
  let muzzleZ = 0;
  if (id === 'rifle') muzzleZ = rifle(p);
  else if (id === 'deagle') muzzleZ = deagle(p);
  else if (id === 'pistol') muzzleZ = pistol(p);
  else if (id === 'awp') muzzleZ = awp(p);
  else if (id === 'knife') knife(p);
  else grenade(p, id === 'smoke' ? C.smoke : id === 'he' ? C.he : C.flash);
  return { mesh: new THREE.Mesh(merge(p), mat), muzzleZ };
}
