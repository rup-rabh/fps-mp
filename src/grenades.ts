/**
 * Client grenades (flash / smoke / HE): projectile visuals (pure-math bounce from
 * flashbang.ts, ticked at 60 Hz) and the CSS white-out overlay for being blinded.
 * Offline, grenades detonate themselves after the fuse. Online the server
 * times the detonation and the room is told where it went off.
 */
import * as THREE from 'three';
import type { MapData, Vec3 } from './mapData';
import { FLASH, blindOpacity, stepGrenade, throwGrenade, type Blind, type GrenadeState } from './flashbang';
import { FUSE } from './utilityRules';
import type { GrenadeId } from './weaponDefs';

const geo = new THREE.BoxGeometry(0.1, 0.16, 0.1);
const MATS: Record<GrenadeId, THREE.Material> = { // same colour code as the viewmodels
  flash: new THREE.MeshLambertMaterial({ color: 0x3f6fb8 }),
  smoke: new THREE.MeshLambertMaterial({ color: 0x8c9094 }),
  he: new THREE.MeshLambertMaterial({ color: 0x5d6b3a }),
};

interface Live { owner: string; kind: GrenadeId; g: GrenadeState; mesh: THREE.Mesh; auto: boolean; steps: number }

export class Grenades {
  private live: Live[] = [];

  constructor(
    private readonly scene: THREE.Scene,
    private readonly onDetonate: (pos: Vec3, owner: string, kind: GrenadeId) => void,
    private readonly onBounce: (pos: Vec3) => void,
  ) {}

  get count(): number { return this.live.length; }

  /** `auto`: detonate locally after the fuse (offline). Otherwise wait for `detonated()`. */
  spawn(owner: string, origin: Vec3, dir: Vec3, auto: boolean, kind: GrenadeId = 'flash'): void {
    const mesh = new THREE.Mesh(geo, MATS[kind]);
    const g = throwGrenade(origin, dir);
    mesh.position.set(...g.p);
    this.scene.add(mesh);
    this.live.push({ owner, kind, g, mesh, auto, steps: 0 });
  }

  /** Fixed 60 Hz. */
  tick(world: MapData): void {
    for (const l of [...this.live]) {
      const fuse = FUSE[l.kind];
      if (l.g.t < fuse - 1e-6) { // (resting on the floor until the server's event: stop stepping)
        if (stepGrenade(l.g, world)) this.onBounce(l.g.p);
        l.steps++;
      } else l.g.t += FLASH.step;
      l.mesh.position.set(...l.g.p);
      l.mesh.rotation.x += l.g.v[2] * 0.02;
      l.mesh.rotation.z -= l.g.v[0] * 0.02;
      const settled = l.kind === 'smoke' && l.steps > 21 && Math.hypot(l.g.v[0], l.g.v[1], l.g.v[2]) < 0.05;
      if ((l.g.t >= fuse - 1e-6 || settled) && l.auto) {
        this.remove(l);
        this.onDetonate([...l.g.p], l.owner, l.kind);
      } else if (l.g.t > fuse + 1.5) {
        this.remove(l); // server event never came (e.g. thrower left)
      }
    }
  }

  /** Online: the server says `owner`'s oldest grenade of this kind went off. */
  detonated(owner: string, kind: GrenadeId = 'flash'): void {
    const l = this.live.find((x) => x.owner === owner && x.kind === kind && !x.auto);
    if (l) this.remove(l);
  }

  clear(): void {
    for (const l of [...this.live]) this.remove(l);
  }

  private remove(l: Live): void {
    this.scene.remove(l.mesh);
    this.live = this.live.filter((x) => x !== l);
  }
}

/** Full-screen white CSS overlay driven by a Blind curve. */
export class BlindOverlay {
  private readonly el = document.getElementById('flashOverlay') as HTMLElement;
  private blind: Blind | null = null;
  private t = 0;
  private shown = -1;

  get opacity(): number { return this.blind ? blindOpacity(this.blind, this.t) : 0; }
  get active(): boolean { return this.blind !== null; }

  start(b: Blind): void {
    // A weaker flash never shortens a stronger one that is still running.
    if (this.blind && this.opacity >= b.peak && blindOpacity(this.blind, this.t + b.hold) > 0) return;
    this.blind = b;
    this.t = 0;
  }

  clear(): void { this.blind = null; this.apply(0); }

  frame(dt: number): void {
    if (!this.blind) return;
    this.t += dt;
    const o = this.opacity;
    if (o <= 0 && this.t > this.blind.hold) this.blind = null;
    this.apply(o);
  }

  private apply(o: number): void {
    const q = Math.round(o * 100) / 100;
    if (q === this.shown) return;
    this.shown = q;
    this.el.style.opacity = String(q);
  }
}
