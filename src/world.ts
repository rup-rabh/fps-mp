/**
 * Builds the static scene for a map: every box (solid + decor) is merged per
 * material into ONE mesh, so a map costs one draw call per material (~5–14).
 * World-space planar UVs keep texture patterns continuous across boxes.
 * Lighting is static hemisphere + directional (no shadows, no point/spot lights).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapBox, MapData, MatId, Vec3 } from './mapData';
import { materialFor } from './materials';

/** Box geometry in world space with planar world-space UVs per face. */
function boxGeometry(b: MapBox, meters: number): THREE.BufferGeometry {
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
    uv.setXY(i, u / meters, v / meters);
  }
  return geo;
}

export interface BuiltWorld {
  readonly group: THREE.Group;
  readonly drawCalls: number;
  dispose(): void;
}

/** Build (and add to the scene) everything static for `map`. dispose() removes it again. */
export function buildWorld(scene: THREE.Scene, map: MapData): BuiltWorld {
  const group = new THREE.Group();
  scene.background = new THREE.Color(map.skyColor);
  scene.fog = map.hasCeiling ? new THREE.Fog(map.skyColor, 45, 110) : new THREE.Fog(map.skyColor, 70, 160);

  // Key + fill so every face direction reads distinctly. Indoors: soft, even office light.
  const indoor = map.hasCeiling;
  group.add(indoor ? new THREE.HemisphereLight(0xffffff, 0xcfcac0, 2.1) : new THREE.HemisphereLight(0xdfe8f5, 0x5a5650, 1.6));
  const sun = new THREE.DirectionalLight(!indoor && map.id !== 'arena' ? 0xffe6bf : 0xfff2dd, indoor ? 0.6 : 1.7);
  sun.position.set(0.45, 1, -0.6);
  const fill = new THREE.DirectionalLight(0xd8e4ff, indoor ? 0.5 : 0.6);
  fill.position.set(-0.6, 0.4, 0.8);
  group.add(sun, fill);

  const byMat = new Map<MatId, MapBox[]>();
  for (const b of [...map.boxes, ...map.decor]) {
    if (b.mat === 'clip') continue; // invisible collision volume
    const list = byMat.get(b.mat) ?? [];
    list.push(b);
    byMat.set(b.mat, list);
  }
  const geos: THREE.BufferGeometry[] = [];
  for (const [id, boxes] of byMat) {
    const { mat, meters } = materialFor(id);
    const parts = boxes.map((b) => boxGeometry(b, meters));
    const merged = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    if (!merged) continue;
    geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.matrixAutoUpdate = false;
    if ((mat as THREE.Material).transparent) mesh.renderOrder = 1; // glass after opaque geometry
    group.add(mesh);
  }
  scene.add(group);
  return {
    group,
    drawCalls: geos.length,
    dispose() {
      scene.remove(group);
      for (const g of geos) g.dispose(); // materials/textures are shared across maps (cached)
    },
  };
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
