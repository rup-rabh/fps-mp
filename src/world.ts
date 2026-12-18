/**
 * Builds the static scene from mapData: dev-texture greybox look using
 * procedural canvas grid textures with world-space UVs (grid lines line up
 * across boxes). All boxes of a kind are merged → ~4 draw calls for the map.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BoxKind, MapBox, MapData, Vec3 } from './mapData';

const TEX_METERS = 2; // one texture tile covers 2 m × 2 m

const PALETTE: Record<BoxKind, [base: string, line: string, faint: string]> = {
  floor: ['#7a7a78', '#4f4f4d', '#6e6e6c'],
  wall: ['#b9b7af', '#85837c', '#aeaca4'],
  crate: ['#d0873c', '#8f5a24', '#c27d36'],
  cover: ['#5b7fa6', '#3a5677', '#5376a0'],
};

function gridTexture([base, line, faint]: [string, string, string]): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, s, s);
  g.fillStyle = faint; // 25 cm sub-grid
  for (let i = 0; i < s; i += 32) { g.fillRect(i, 0, 1, s); g.fillRect(0, i, s, 1); }
  g.fillStyle = line; // 1 m major grid
  for (let i = 0; i < s; i += 128) { g.fillRect(i, 0, 3, s); g.fillRect(0, i, s, 3); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Box geometry in world space with planar world-space UVs per face. */
function boxGeometry(b: MapBox): THREE.BufferGeometry {
  const size = [0, 1, 2].map((i) => b.max[i] - b.min[i]);
  const center = [0, 1, 2].map((i) => (b.max[i] + b.min[i]) / 2);
  const geo = new THREE.BoxGeometry(size[0], size[1], size[2]);
  geo.translate(center[0], center[1], center[2]);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i));
    const [u, v] = nx > 0.5 ? [z, y] : ny > 0.5 ? [x, z] : [x, y];
    uv.setXY(i, u / TEX_METERS, v / TEX_METERS);
  }
  return geo;
}

export function buildWorld(scene: THREE.Scene, map: MapData): void {
  scene.background = new THREE.Color(map.skyColor);
  scene.fog = new THREE.Fog(map.skyColor, 70, 160);

  // Key + fill so every face direction reads distinctly (no shadows: castShadow stays false).
  scene.add(new THREE.HemisphereLight(0xdfe8f5, 0x5a5650, 1.6));
  const sun = new THREE.DirectionalLight(0xfff2dd, 1.7);
  sun.position.set(0.45, 1, -0.6);
  const fill = new THREE.DirectionalLight(0xd8e4ff, 0.6);
  fill.position.set(-0.6, 0.4, 0.8);
  scene.add(sun, fill);

  const byKind = new Map<BoxKind, THREE.BufferGeometry[]>();
  for (const b of map.boxes) {
    const list = byKind.get(b.kind) ?? [];
    list.push(boxGeometry(b));
    byKind.set(b.kind, list);
  }
  for (const [kind, geos] of byKind) {
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    const mat = new THREE.MeshLambertMaterial({ map: gridTexture(PALETTE[kind]) });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
  }
}

/** Bullet-hole decals: one InstancedMesh ring buffer = one draw call. */
export class Impacts {
  private readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private next = 0;

  constructor(scene: THREE.Scene, private readonly count = 64) {
    const geo = new THREE.PlaneGeometry(0.09, 0.09);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x1c1c1c, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.frustumCulled = false;
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < count; i++) this.mesh.setMatrixAt(i, this.dummy.matrix);
    scene.add(this.mesh);
  }

  add(p: Vec3, n: Vec3): void {
    const d = this.dummy;
    d.scale.setScalar(1);
    d.position.set(p[0] + n[0] * 0.003, p[1] + n[1] * 0.003, p[2] + n[2] * 0.003);
    d.lookAt(p[0] + n[0], p[1] + n[1], p[2] + n[2]);
    d.rotateZ(Math.random() * Math.PI);
    d.updateMatrix();
    this.mesh.setMatrixAt(this.next, d.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.next = (this.next + 1) % this.count;
  }
}
