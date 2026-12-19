/**
 * Client side of grenades — everything Game used to do inline for the flashbang, plus
 * smoke and HE:
 *   projectiles (grenades.ts), flash blind (BlindOverlay), smoke clouds (one merged
 *   low-poly matte mesh each: no lights, no particles; grows on pop, fades the last 2 s),
 *   grey screen veil inside a smoke, HE flat flash ring + screen shake.
 * Online the server times every detonation (`handle()` takes its messages); offline the
 * thrown grenade goes off by itself and HE damage is applied by the mode (`onBlast`).
 */
import * as THREE from 'three';
import type { MapData, Vec3 } from './mapData';
import { BlindOverlay, Grenades } from './grenades';
import { flashBlind, viewForward } from './flashbang';
import { HE, SMOKE, insideSmoke, type SmokeCloud } from './utilityRules';
import { isVec3, type ServerMsg } from './protocol';
import type { GrenadeId } from './weaponDefs';
import type { Sfx } from './audio';
import type { Effects } from './effects';
import type { PlayerController } from './playerController';
import type { RoomSettings } from './presets';

/** What the visuals need from Game (kept narrow: no import cycle). */
export interface UtilityHost {
  readonly sfx: Sfx;
  readonly effects: Effects;
  readonly player: PlayerController;
  readonly map: MapData;
  readonly rules: RoomSettings; // smokeRadius for offline smokes
  /** Offline HE: the mode applies the damage (bots). */
  blast?(p: Vec3, owner: string): void;
}

const PUFFS: [number, number, number, number][] = [ // x, y, z, radius (× SMOKE.radius)
  [0, 0.15, 0, 0.62], [0.42, 0.05, 0.12, 0.5], [-0.38, 0.1, 0.22, 0.52],
  [0.1, 0.1, -0.44, 0.5], [-0.12, 0.48, -0.08, 0.5], [0.2, 0.42, 0.3, 0.44],
];

let smokeGeo: THREE.BufferGeometry | null = null;
function cloudGeometry(): THREE.BufferGeometry {
  if (smokeGeo) return smokeGeo;
  const parts = PUFFS.map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r * SMOKE.radius, 1).translate(x * SMOKE.radius, y * SMOKE.radius, z * SMOKE.radius));
  const n = parts.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array as Float32Array, o);
    nor.set(g.attributes.normal.array as Float32Array, o);
    o += g.attributes.position.count * 3;
    g.dispose();
  }
  smokeGeo = new THREE.BufferGeometry();
  smokeGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  smokeGeo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  smokeGeo.computeBoundingSphere();
  return smokeGeo;
}

const ringGeo = new THREE.RingGeometry(0.85, 1, 40).rotateX(-Math.PI / 2);

export class UtilityFx {
  readonly blind = new BlindOverlay();
  /** Live clouds, in performance.now() ms (the radar uses the same clock). */
  readonly smokes: SmokeCloud[] = [];
  private readonly nades: Grenades;
  private readonly meshes = new Map<SmokeCloud, THREE.Mesh>();
  private readonly ring: THREE.Mesh;
  private ringT = 1;
  private shakeAmt = 0;
  private veilShown = -1;
  private readonly veil = document.getElementById('smokeVeil') as HTMLElement | null;

  constructor(private readonly scene: THREE.Scene, private readonly host: UtilityHost) {
    this.nades = new Grenades(scene, (p, owner, kind) => this.local(p, owner, kind), (p) => host.sfx.bounceAt(p));
    this.ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.ring.visible = false;
    scene.add(this.ring);
  }

  get flying(): number { return this.nades.count; }

  spawn(owner: string, origin: Vec3, dir: Vec3, kind: GrenadeId, auto: boolean): void {
    this.nades.spawn(owner, origin, dir, auto, kind);
  }

  tick(world: MapData): void { this.nades.tick(world); }

  /** Offline (auto) grenade fuse ran out. */
  private local(p: Vec3, owner: string, kind: GrenadeId): void {
    if (kind === 'flash') this.flash(p);
    else if (kind === 'smoke') this.smoke(owner, p, performance.now() + SMOKE.durationMs, this.host.rules.smokeRadius);
    else { this.he(p); this.host.blast?.(p, owner); }
  }

  /** Server messages about grenades (online). Returns true if consumed. `serverNow`: server clock (ms). */
  handle(m: ServerMsg, localId: string, serverNow: number): boolean {
    switch (m.t) {
      case 'throw':
        if (m.id !== localId && isVec3(m.o) && isVec3(m.d)) this.spawn(m.id, m.o, m.d, m.g ?? 'flash', false);
        return true;
      case 'flash':
        if (!isVec3(m.p)) return true;
        this.nades.detonated(m.id, 'flash');
        this.flash(m.p);
        return true;
      case 'smoke':
        this.nades.detonated(m.id, 'smoke');
        this.smoke(m.id, [m.x, m.y, m.z], performance.now() + (m.expiresAt - serverNow), m.r);
        return true;
      case 'he':
        if (!isVec3(m.p)) return true;
        this.nades.detonated(m.id, 'he');
        this.he(m.p);
        return true;
      default:
        return false;
    }
  }

  /** A flashbang went off: burst, bang, and blind the local view if it can see it. */
  flash(pos: Vec3): void {
    const { effects, sfx, player: p, map } = this.host;
    effects.flashBurst(pos);
    sfx.bangAt(pos);
    const b = flashBlind(p.eyePosition(1), viewForward(p.yaw, p.pitch), pos, map.boxes);
    if (!b) return;
    this.blind.start(b);
    if (b.hold > 0) this.host.sfx.ring(b.hold + b.fade, b.hold / 1.8);
  }

  smoke(id: string, p: Vec3, expiresAt: number, r: number = SMOKE.radius): void {
    const now = performance.now();
    if (expiresAt <= now) return;
    const s: SmokeCloud = { id, p: [p[0], p[1], p[2]], at: now, expiresAt, r };
    const mesh = new THREE.Mesh(cloudGeometry(), new THREE.MeshLambertMaterial({ color: 0x9a9ea3, transparent: true, opacity: 1 }));
    mesh.position.set(p[0], p[1] + 0.9, p[2]);
    mesh.scale.setScalar(0.2);
    mesh.renderOrder = 2;
    this.scene.add(mesh);
    this.smokes.push(s);
    this.meshes.set(s, mesh);
    this.host.sfx.smokeAt(p);
  }

  he(p: Vec3): void {
    this.host.sfx.heAt(p);
    this.host.effects.flashBurst(p);
    this.ring.position.set(p[0], p[1] + 0.05, p[2]);
    this.ringT = 0;
    this.ring.visible = true;
    const e = this.host.player.eyePosition(1);
    const d = Math.hypot(e[0] - p[0], e[1] - p[1], e[2] - p[2]);
    this.shakeAmt = Math.max(this.shakeAmt, Math.max(0, 1 - d / (HE.radius * 3)));
  }

  /** Per render frame: smoke grow / fade, ring, veil. Returns the camera shake (radians) to add. */
  frame(dt: number, eye: Vec3): [number, number] {
    const now = performance.now();
    for (let i = this.smokes.length - 1; i >= 0; i--) {
      const s = this.smokes[i], mesh = this.meshes.get(s)!;
      if (now >= s.expiresAt) { this.drop(i); continue; }
      const grow = Math.min(1, (now - s.at) / SMOKE.growMs);
      mesh.scale.setScalar((0.2 + 0.8 * (1 - (1 - grow) * (1 - grow))) * (s.r ?? SMOKE.radius) / SMOKE.radius); // mesh is built at 3.6 m
      (mesh.material as THREE.MeshLambertMaterial).opacity = Math.min(1, (s.expiresAt - now) / SMOKE.fadeMs);
    }
    if (this.ringT < 1) {
      this.ringT = Math.min(1, this.ringT + dt / 0.35);
      this.ring.scale.setScalar(0.5 + this.ringT * HE.radius);
      (this.ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - this.ringT);
      this.ring.visible = this.ringT < 1;
    }
    const veil = Math.round(insideSmoke(eye, this.smokes, now) * 50) / 50;
    if (this.veil && veil !== this.veilShown) { this.veilShown = veil; this.veil.style.opacity = String(veil); }
    this.blind.frame(dt);
    if (this.shakeAmt <= 0.001) return [0, 0];
    this.shakeAmt *= Math.exp(-dt * 7);
    const k = this.shakeAmt * 0.035;
    return [(Math.random() - 0.5) * k, (Math.random() - 0.5) * k];
  }

  private drop(i: number): void {
    const s = this.smokes[i], mesh = this.meshes.get(s);
    if (mesh) { this.scene.remove(mesh); (mesh.material as THREE.Material).dispose(); }
    this.meshes.delete(s);
    this.smokes.splice(i, 1);
  }

  /** New map / leaving: nothing in flight, no clouds, no blind. */
  clear(): void {
    this.nades.clear();
    while (this.smokes.length) this.drop(this.smokes.length - 1);
    this.blind.clear();
    this.shakeAmt = 0;
    this.ringT = 1;
    this.ring.visible = false;
    if (this.veil) { this.veil.style.opacity = '0'; this.veilShown = 0; }
  }
}
