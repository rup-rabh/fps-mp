/**
 * Guns on the floor (Defusal drops): the detailed viewmodel geometry (viewmodelBuilder.ts,
 * one merged vertex-coloured mesh per gun type, shared), lying on its side, no lights.
 * A fresh toss flies a short arc from the thrower's hands to where the server says it lands.
 * Nearby (≤ 1.8 m) a small prompt says what E does: `[E] Swap for AWP`.
 */
import * as THREE from 'three';
import type { Vec3 } from './mapData';
import type { DropInfo, DropWeapon } from './protocol';
import { buildDetailed } from './viewmodelBuilder';

export const DROP_NAMES: Record<DropWeapon, string> = { rifle: 'AR-7 Rifle', awp: 'AWP', deagle: 'D-50 Deagle' };
export const SWAP_RANGE = 1.8;
const ARC_MS = 550;

interface Shown { d: DropInfo; obj: THREE.Object3D; seed: number }

export class DropsVisuals {
  /** Closest floor gun within E range (null = none). */
  near: DropInfo | null = null;
  private readonly shown = new Map<number, Shown>();
  private readonly mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  private readonly geos = new Map<DropWeapon, THREE.BufferGeometry>();
  private readonly prompt = document.getElementById('dropPrompt');
  private promptText = '';

  constructor(private readonly scene: THREE.Scene) {}

  /** Round state arrived: add new drops, remove taken ones. */
  sync(list: readonly DropInfo[]): void {
    const ids = new Set(list.map((d) => d.id));
    for (const [id, s] of this.shown) if (!ids.has(id)) { this.scene.remove(s.obj); this.shown.delete(id); }
    for (const d of list) {
      if (this.shown.has(d.id)) continue;
      const obj = new THREE.Group();
      const mesh = new THREE.Mesh(this.geo(d.w), this.mat);
      mesh.rotation.z = Math.PI / 2; // lying on its side
      obj.add(mesh);
      obj.rotation.y = (d.id * 2.399) % (Math.PI * 2);
      this.scene.add(obj);
      this.shown.set(d.id, { d, obj, seed: d.id });
    }
  }

  /** Per frame: arcs, and the prompt for the closest gun. `holds`: what you already have in that slot. */
  frame(me: Vec3, serverNow: number, active: boolean, holds: (w: DropWeapon) => boolean): void {
    let best: DropInfo | null = null, bd = SWAP_RANGE;
    for (const { d, obj } of this.shown.values()) {
      const k = d.o && d.at !== undefined ? (serverNow - d.at) / ARC_MS : 1;
      if (k < 1 && d.o) {
        const t = Math.max(0, k);
        obj.position.set(d.o[0] + (d.p[0] - d.o[0]) * t, d.o[1] + (d.p[1] - d.o[1]) * t + Math.sin(t * Math.PI) * 0.6, d.o[2] + (d.p[2] - d.o[2]) * t);
        obj.rotation.x = t * Math.PI * 2;
      } else {
        obj.position.set(d.p[0], d.p[1] + 0.04, d.p[2]);
        obj.rotation.x = 0;
      }
      const dist = Math.abs(me[1] - d.p[1]) > 1.5 ? Infinity : Math.hypot(me[0] - d.p[0], me[2] - d.p[2]);
      if (dist <= bd) { bd = dist; best = d; }
    }
    this.near = active ? best : null;
    const text = this.near ? `[E] ${holds(this.near.w) ? 'Swap for' : 'Pick up'} ${DROP_NAMES[this.near.w]}` : '';
    if (text !== this.promptText && this.prompt) {
      this.promptText = text;
      this.prompt.textContent = text;
      this.prompt.style.display = text ? 'block' : 'none';
    }
  }

  get count(): number { return this.shown.size; }

  dispose(): void {
    for (const s of this.shown.values()) this.scene.remove(s.obj);
    this.shown.clear();
    for (const g of this.geos.values()) g.dispose();
    this.geos.clear();
    this.near = null;
    if (this.prompt) this.prompt.style.display = 'none';
  }

  private geo(w: DropWeapon): THREE.BufferGeometry {
    let g = this.geos.get(w);
    if (!g) this.geos.set(w, (g = buildDetailed(w, this.mat).mesh.geometry));
    return g;
  }
}
