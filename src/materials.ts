/**
 * Map materials: one procedural canvas texture + material per MatId (cached).
 * Textures are tiny (128–256 px) and use world-space UVs (world.ts), so patterns
 * line up across merged boxes. No image files, no normal maps, no lights here.
 */
import * as THREE from 'three';
import type { MatId } from './mapData';

type Pattern = 'dev' | 'tiles' | 'blinds' | 'acoustic' | 'plain' | 'stone' | 'planks' | 'fabric';

interface MatSpec {
  color: string;
  pattern: Pattern;
  line?: string; // grout / mortar / slat / grid colour
  faint?: string; // dev-texture sub-grid
  meters?: number; // world meters covered by one texture repeat
  unlit?: boolean; // MeshBasicMaterial (LED panels, ceiling)
  opacity?: number; // < 1 = transparent (frosted glass)
  glow?: number; // emissive share of the base colour (bright indoor surfaces)
}

const MATS: Record<MatId, MatSpec> = {
  // Arena: the original dev-texture greybox
  floor: { color: '#7a7a78', line: '#4f4f4d', faint: '#6e6e6c', pattern: 'dev', meters: 2 },
  wall: { color: '#b9b7af', line: '#85837c', faint: '#aeaca4', pattern: 'dev', meters: 2 },
  crate: { color: '#d0873c', line: '#8f5a24', faint: '#c27d36', pattern: 'dev', meters: 2 },
  cover: { color: '#5b7fa6', line: '#3a5677', faint: '#5376a0', pattern: 'dev', meters: 2 },
  // ODC Floor
  officeFloor: { color: '#d8d4ca', line: '#bdb8ac', pattern: 'tiles', meters: 1.2, glow: 0.15 },
  officeWall: { color: '#e6e4de', pattern: 'plain', meters: 2, glow: 0.15 },
  blinds: { color: '#dde6ee', line: '#b7c3cd', pattern: 'blinds', meters: 1, glow: 0.2 },
  accentWall: { color: '#d6a135', pattern: 'plain', meters: 2, glow: 0.1 },
  pillar: { color: '#f0f0f0', pattern: 'plain', meters: 2, glow: 0.15 },
  cubicle: { color: '#9aa5ad', line: '#8a959d', pattern: 'fabric', meters: 1, glow: 0.08 }, // grey-blue panel
  cubicleY: { color: '#d6a135', pattern: 'fabric', meters: 1, glow: 0.1 }, // mustard panel face
  frame: { color: '#f2f2ef', pattern: 'plain', meters: 1, glow: 0.25 }, // white aluminium caps / posts
  desk: { color: '#eceae4', line: '#cfccc4', pattern: 'plain', meters: 1, glow: 0.2 },
  monitor: { color: '#1f2429', pattern: 'plain', meters: 1 },
  chair: { color: '#1c1d20', pattern: 'fabric', meters: 1 },
  glass: { color: '#d8e6ea', line: '#c3d4da', pattern: 'blinds', meters: 0.5, opacity: 0.9, glow: 0.3 }, // frosted
  ceiling: { color: '#dcdedf', line: '#b9bcbe', pattern: 'acoustic', meters: 1.2, unlit: true },
  ceilingBand: { color: '#aeb2b5', line: '#9a9ea1', pattern: 'acoustic', meters: 1.2, unlit: true },
  led: { color: '#ffffff', pattern: 'plain', meters: 1, unlit: true },
  door: { color: '#4a3424', line: '#2f2117', pattern: 'planks', meters: 1.2 },
  pompom: { color: '#f07a1a', pattern: 'fabric', meters: 0.3, glow: 0.3 },
  clip: { color: '#000000', pattern: 'plain' }, // never drawn (world.ts skips it)
  // Sandstone
  sand: { color: '#d8c59e', line: '#cdb98f', pattern: 'plain', meters: 3 },
  sandstone: { color: '#c9b184', line: '#a88f62', pattern: 'stone', meters: 2 },
  stoneStep: { color: '#bfa677', line: '#9c8458', pattern: 'stone', meters: 1 },
  wood: { color: '#7a5a3a', line: '#523a24', pattern: 'planks', meters: 1.2 },
  roof: { color: '#b39a6c', line: '#94805a', pattern: 'stone', meters: 2 },
  // Courtyard
  stucco: { color: '#e2d5be', line: '#cdbfa5', pattern: 'plain', meters: 2 },
  terracotta: { color: '#b85d43', line: '#93452f', pattern: 'tiles', meters: 1 },
  cobble: { color: '#cfc6b4', line: '#b3a993', pattern: 'stone', meters: 1.2 },
  crateDark: { color: '#6e5038', line: '#4a3424', pattern: 'planks', meters: 1.2 },
  // Alleyway
  plaster: { color: '#d4a86a', line: '#b98d52', pattern: 'plain', meters: 2 },
  street: { color: '#b9b0a2', line: '#9a9184', pattern: 'stone', meters: 1.5 },
  slateRoof: { color: '#5a6b7c', line: '#46545f', pattern: 'planks', meters: 0.8 },
  crateOlive: { color: '#667052', line: '#4b533b', pattern: 'planks', meters: 1.2 },
  // Foundry
  concrete: { color: '#8c9296', line: '#787e82', pattern: 'stone', meters: 2 },
  rustSteel: { color: '#b85c38', line: '#8f4426', pattern: 'planks', meters: 0.6 },
  slateWalk: { color: '#5c646b', line: '#4b5258', pattern: 'tiles', meters: 1 },
  hazard: { color: '#d4a72c', line: '#1d1d1d', pattern: 'planks', meters: 0.4 },
};

/** Deterministic noise so textures are identical on every load. */
function rand(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

function draw(spec: MatSpec, seed: number): HTMLCanvasElement {
  const n = spec.pattern === 'dev' ? 256 : 128;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  const line = spec.line ?? spec.color;
  const r = rand(seed);
  g.fillStyle = spec.color;
  g.fillRect(0, 0, n, n);
  const rect = (x: number, y: number, w: number, h: number, col = line) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
  switch (spec.pattern) {
    case 'dev': // 25 cm sub-grid + 1 m major grid (texture = 2 m)
      for (let i = 0; i < n; i += 32) { rect(i, 0, 1, n, spec.faint); rect(0, i, n, 1, spec.faint); }
      for (let i = 0; i < n; i += 128) { rect(i, 0, 3, n); rect(0, i, n, 3); }
      break;
    case 'tiles': // 2 × 2 floor tiles with grout
      for (let i = 0; i < n; i += 64) { rect(i, 0, 2, n); rect(0, i, n, 2); }
      break;
    case 'blinds': // vertical blind slats
      for (let i = 0; i < n; i += 8) rect(i, 0, 2, n);
      break;
    case 'acoustic': // drop-ceiling grid
      for (let i = 0; i < n; i += 64) { rect(i, 0, 3, n); rect(0, i, n, 3); }
      for (let k = 0; k < 400; k++) rect(r() * n, r() * n, 1, 1, line);
      break;
    case 'stone': // running-bond sandstone blocks
      for (let row = 0; row < 4; row++) {
        rect(0, row * 32, n, 2);
        for (let x = (row % 2) * 32; x < n; x += 64) rect(x, row * 32, 2, 32);
      }
      for (let k = 0; k < 600; k++) rect(r() * n, r() * n, 2, 2, r() > 0.5 ? line : spec.color);
      break;
    case 'planks':
      for (let x = 0; x < n; x += 21) rect(x, 0, 2, n);
      break;
    case 'fabric':
    case 'plain':
      for (let k = 0; k < (spec.pattern === 'fabric' ? 1500 : 300); k++) {
        g.globalAlpha = 0.18;
        rect(r() * n, r() * n, 1, 1, r() > 0.5 ? '#ffffff' : '#000000');
      }
      g.globalAlpha = 1;
      break;
  }
  return c;
}

const cache = new Map<MatId, { mat: THREE.Material; meters: number }>();

/** Shared material for a tag (created once per page; maps reuse them). */
export function materialFor(id: MatId): { mat: THREE.Material; meters: number } {
  const hit = cache.get(id);
  if (hit) return hit;
  const spec = MATS[id];
  const tex = new THREE.CanvasTexture(draw(spec, 1 + [...id].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7) % 9973));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const transparent = (spec.opacity ?? 1) < 1;
  const common = { map: tex, transparent, opacity: spec.opacity ?? 1 };
  const mat = spec.unlit
    ? new THREE.MeshBasicMaterial(common)
    : new THREE.MeshLambertMaterial({
      ...common,
      emissive: new THREE.Color(spec.color).multiplyScalar(spec.glow ?? 0),
      emissiveMap: spec.glow ? tex : null,
    });
  const out = { mat, meters: spec.meters ?? 2 };
  cache.set(id, out);
  return out;
}
