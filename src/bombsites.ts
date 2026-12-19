/**
 * Bombsite markings for Bomb Defusal: flat unlit floor border stripes and a
 * floating billboard letter per site. One merged stripe mesh + 2 sprites;
 * no lights. Hidden outside DEFUSAL.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapData, Zone } from './mapData';

const STRIPE_W = 0.35;
const STRIPE_LIFT = 0.012; // just above the floor; polygonOffset avoids z-fighting
const floorOf = (z: Zone) => z.min[1] + 0.5; // zones start 0.5 m below their floor

function borderStripes(z: Zone): THREE.BufferGeometry[] {
  const [x0, , z0] = z.min, [x1, , z1] = z.max;
  const w = x1 - x0, d = z1 - z0;
  const STRIPE_Y = floorOf(z) + STRIPE_LIFT; // raised sites (Sandstone A) sit on their platform
  const flat = (sx: number, sz: number, cx: number, cz: number) =>
    new THREE.PlaneGeometry(sx, sz).rotateX(-Math.PI / 2).translate(cx, STRIPE_Y, cz);
  const geos = [
    flat(w, STRIPE_W, x0 + w / 2, z0 + STRIPE_W / 2),
    flat(w, STRIPE_W, x0 + w / 2, z1 - STRIPE_W / 2),
    flat(STRIPE_W, d - 2 * STRIPE_W, x0 + STRIPE_W / 2, z0 + d / 2),
    flat(STRIPE_W, d - 2 * STRIPE_W, x1 - STRIPE_W / 2, z0 + d / 2),
  ];
  // Diagonal hazard dashes along the inner edge of the near (−Z) stripe.
  for (let x = x0 + 1; x < x1 - 0.5; x += 1.4) {
    geos.push(new THREE.PlaneGeometry(0.5, 0.16).rotateX(-Math.PI / 2).rotateY(0.6).translate(x, STRIPE_Y, z0 + 0.75));
  }
  return geos;
}

function letterSprite(letter: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(20,20,20,0.55)';
  g.beginPath();
  g.arc(64, 64, 58, 0, Math.PI * 2);
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = '#ffd24a';
  g.stroke();
  g.font = 'bold 80px ui-monospace, Consolas, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#ffd24a';
  g.fillText(letter, 64, 70);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  s.scale.set(1.4, 1.4, 1);
  return s;
}

export function buildBombsites(scene: THREE.Scene, map: MapData): THREE.Group {
  const group = new THREE.Group();
  const sites = [['A', map.bombSites.A], ['B', map.bombSites.B]] as const;
  const geos = sites.flatMap(([, z]) => borderStripes(z));
  const merged = mergeGeometries(geos, false)!;
  for (const g of geos) g.dispose();
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffc83a, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const stripes = new THREE.Mesh(merged, mat);
  stripes.matrixAutoUpdate = false;
  group.add(stripes);
  for (const [letter, z] of sites) {
    const s = letterSprite(letter);
    s.userData.baseY = floorOf(z) + (map.hasCeiling ? 2.9 : 3.6); // stay under an indoor ceiling
    s.position.set((z.min[0] + z.max[0]) / 2, s.userData.baseY, (z.min[2] + z.max[2]) / 2);
    group.add(s);
  }
  group.visible = false;
  scene.add(group);
  return group;
}

/** Gentle bob for the floating letters (called per frame while visible). */
export function animateBombsites(group: THREE.Group, t: number): void {
  if (!group.visible) return;
  for (const c of group.children) if (c instanceof THREE.Sprite) c.position.y = c.userData.baseY + Math.sin(t * 1.6) * 0.12;
}
