/**
 * Remote players: team-colored blocky characters (same proportions as the
 * bots/hitboxes) with a floating name tag. Positions come from 20 Hz server
 * snapshots and are rendered INTERP_DELAY_MS in the past, lerping between
 * the two bracketing snapshots so movement glides instead of jittering.
 */
import * as THREE from 'three';
import type { Vec3 } from './mapData';
import type { HitTarget } from './hitscan';
import type { StepTracker } from './footsteps';
import { HITBOX, hitboxesFor } from './hitboxes';
import type { MatchMode, RosterEntry, RoundState, SnapPlayer, Team } from './protocol';
import type { RadarInfo } from './radar';
import type { WeaponId } from './weaponDefs';
import { TEAM_PRIMARY, accentHex } from './teamColors';

const TELEPORT_DIST = 4; // larger jumps between snapshots are snapped, not lerped
const EXTRAP_MS = 50; // max coasting past the newest sample when a packet is late

const bodyGeo = new THREE.BoxGeometry(HITBOX.half * 2, 1, HITBOX.half * 2).translate(0, 0.5, 0);
const headGeo = new THREE.BoxGeometry(HITBOX.head, HITBOX.head, HITBOX.head).translate(0, HITBOX.head / 2, 0);
// Secondary colour: a band round the shoulders + a stripe over the helmet (children: they crouch-scale with them).
const bandGeo = new THREE.BoxGeometry(HITBOX.half * 2 + 0.03, 0.14, HITBOX.half * 2 + 0.03).translate(0, 0.8, 0);
const stripeGeo = new THREE.BoxGeometry(0.1, 0.04, HITBOX.head + 0.02).translate(0, HITBOX.head + 0.01, 0);
const visorGeo = new THREE.BoxGeometry(0.28, 0.08, 0.02).translate(0, 0.22, -HITBOX.head / 2 - 0.005);
const gunGeo = new THREE.BoxGeometry(0.07, 0.09, 0.55).translate(0, 0, -0.2);
const darkMat = new THREE.MeshLambertMaterial({ color: 0x1d1d1f });
const headMat = new THREE.MeshLambertMaterial({ color: 0xe0b080 });
const flashGeo = new THREE.BoxGeometry(0.14, 0.14, 0.08);
const flashMat = new THREE.MeshBasicMaterial({ color: 0xffd27a }); // unlit, no PointLight
const GUN_LEN: Record<WeaponId, number> = { rifle: 1, pistol: 0.45, knife: 0.35, flash: 0.2, awp: 1.45, deagle: 0.55, smoke: 0.2, he: 0.2 };
const MUZZLE_FLASH_S = 0.04;

interface Sample { t: number; p: Vec3; y: number; x: number; c: number; a: number }

class Remote {
  readonly group = new THREE.Group();
  readonly body: THREE.Mesh;
  readonly head = new THREE.Group();
  readonly gun: THREE.Mesh;
  readonly bodyMat = new THREE.MeshLambertMaterial();
  readonly accentMat = new THREE.MeshLambertMaterial();
  readonly tag: THREE.Sprite;
  buffer: Sample[] = [];
  prev: Sample | null = null; // newest sample already consumed (for extrapolation velocity)
  shown: Vec3 = [0, -100, 0];
  crouch = 0;
  alive = false;
  fall = 0;
  team: Team = 'red';
  weapon: WeaponId = 'rifle';
  yaw = 0;
  pitch = 0;
  readonly flash: THREE.Mesh;
  flashT = 0;
  shotAt = -Infinity; // performance.now() of their last gunshot (radar reveal)
  private tagKey = '';

  constructor(readonly id: string) {
    this.body = new THREE.Mesh(bodyGeo, this.bodyMat);
    this.body.add(new THREE.Mesh(bandGeo, this.accentMat));
    this.head.add(new THREE.Mesh(headGeo, headMat), new THREE.Mesh(visorGeo, darkMat), new THREE.Mesh(stripeGeo, this.accentMat));
    this.gun = new THREE.Mesh(gunGeo, darkMat);
    this.gun.position.set(0.22, 1.15, -0.1);
    this.flash = new THREE.Mesh(flashGeo, flashMat);
    this.flash.position.z = -0.5;
    this.flash.visible = false;
    this.gun.add(this.flash);
    this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
    this.tag.scale.set(1.6, 0.4, 1);
    this.group.add(this.body, this.head, this.gun, this.tag);
    this.group.visible = false;
  }

  setLook(name: string, color: number, accent: number): void {
    this.bodyMat.color.setHex(color);
    this.accentMat.color.setHex(accent);
    const key = `${name}${color}/${accent}`;
    if (key === this.tagKey) return;
    this.tagKey = key;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const g = c.getContext('2d')!;
    g.font = 'bold 30px ui-monospace, Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(0,0,0,0.85)';
    g.strokeText(name, 128, 32);
    g.fillStyle = '#' + new THREE.Color(accent).lerp(new THREE.Color(0xffffff), 0.2).getHexString(); // name in their accent
    g.fillText(name, 128, 32);
    g.fillStyle = '#' + new THREE.Color(color).getHexString(); // team colour underline
    g.fillRect(64, 54, 128, 6);
    const mat = this.tag.material;
    mat.map?.dispose();
    mat.map = new THREE.CanvasTexture(c);
    mat.map.colorSpace = THREE.SRGBColorSpace;
    mat.needsUpdate = true;
  }

  dispose(): void {
    this.bodyMat.dispose();
    this.accentMat.dispose();
    this.tag.material.map?.dispose();
    this.tag.material.dispose();
  }
}

/** What a spectator camera needs: the interpolated (rendered) pose of a remote player. */
export interface RemoteView { p: Vec3; yaw: number; pitch: number; crouch: number; alive: boolean }

export class RemotePlayers {
  private readonly remotes = new Map<string, Remote>();
  private hidden: string | null = null; // spectated player: their body would block the camera

  constructor(private readonly scene: THREE.Scene) {}

  /** Create / remove / recolor players from the room roster. */
  setRoster(roster: RosterEntry[], mode: MatchMode, localId: string): void {
    const ids = new Set(roster.map((r) => r.id));
    for (const [id, r] of this.remotes) {
      if (ids.has(id)) continue;
      this.scene.remove(r.group);
      r.dispose();
      this.remotes.delete(id);
    }
    for (const e of roster) {
      if (e.id === localId) continue;
      let r = this.remotes.get(e.id);
      if (!r) {
        r = new Remote(e.id);
        this.remotes.set(e.id, r);
        this.scene.add(r.group);
      }
      r.team = e.team;
      r.setLook(e.name, mode !== 'ffa' ? TEAM_PRIMARY[e.team] : TEAM_PRIMARY.ffa, accentHex(e.accent));
    }
  }

  /**
   * Buffer each player's sample at the server time its state ARRIVED (`s.t`), not the
   * snapshot time: input and snapshot clocks are not aligned, so consecutive snapshots can repeat a
   * position, and timestamping by snapshot would make movement stair-step.
   */
  pushSnapshot(time: number, players: SnapPlayer[], localId: string): void {
    for (const s of players) {
      if (s.id === localId) continue;
      const r = this.remotes.get(s.id);
      if (!r) continue;
      const last = r.buffer[r.buffer.length - 1];
      let t = s.t ?? time;
      if (last && t <= last.t) {
        if (s.a === last.a) continue; // nothing new for this player
        t = Math.max(time, last.t + 1); // died / respawned without a new state packet
      }
      if (s.w in GUN_LEN) r.weapon = s.w;
      r.buffer.push({ t, p: s.p, y: s.y, x: s.x, c: s.c, a: s.a });
      if (r.buffer.length > 30) r.prev = r.buffer.shift() ?? null;
    }
  }

  /** Render every remote at `renderTime` (server clock, already delayed). */
  update(renderTime: number, dt: number): void {
    for (const r of this.remotes.values()) {
      const buf = r.buffer;
      if (!buf.length) continue;
      while (buf.length >= 2 && buf[1].t <= renderTime) r.prev = buf.shift() ?? null;
      const a = buf[0];
      const b = buf[1] ?? a;
      const span = b.t - a.t;
      let k = span > 0 ? (renderTime - a.t) / span : 1;
      k = Math.min(Math.max(k, 0), 1);
      if (Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]) > TELEPORT_DIST) k = k < 0.5 ? 0 : 1;
      const p: Vec3 = [a.p[0] + (b.p[0] - a.p[0]) * k, a.p[1] + (b.p[1] - a.p[1]) * k, a.p[2] + (b.p[2] - a.p[2]) * k];
      if (buf.length === 1) this.extrapolate(r, a, renderTime, p); // late packet: coast briefly
      const yaw = lerpAngle(a.y, b.y, k);
      const pitch = a.x + (b.x - a.x) * k;
      const alive = (k < 0.5 ? a.a : b.a) === 1;
      if (alive && !r.alive) r.fall = 0; // respawned
      r.alive = alive;
      r.shown = p;
      r.yaw = yaw;
      r.pitch = pitch;
      r.crouch += ((k < 0.5 ? a.c : b.c) - r.crouch) * Math.min(1, dt * 14);
      this.pose(r, yaw, pitch, dt);
    }
  }

  /** Continue the last known velocity for at most EXTRAP_MS so a late packet doesn't freeze the player. */
  private extrapolate(r: Remote, a: Sample, renderTime: number, out: Vec3): void {
    const prev = r.prev;
    if (!prev || a.a !== 1 || prev.a !== 1 || a.t <= prev.t) return;
    const ahead = Math.min(renderTime - a.t, EXTRAP_MS);
    if (ahead <= 0) return;
    const span = a.t - prev.t;
    const vx = (a.p[0] - prev.p[0]) / span, vz = (a.p[2] - prev.p[2]) / span;
    if (Math.hypot(vx, vz) * 1000 > 12) return; // > 12 m/s is a teleport, not movement
    out[0] += vx * ahead;
    out[2] += vz * ahead;
  }

  private pose(r: Remote, yaw: number, pitch: number, dt: number): void {
    const bh = HITBOX.standBody + (HITBOX.crouchBody - HITBOX.standBody) * r.crouch;
    r.group.visible = r.id !== this.hidden;
    r.group.position.set(r.shown[0], r.shown[1], r.shown[2]);
    r.body.scale.y = bh;
    r.head.position.y = bh + HITBOX.gap;
    r.group.rotation.y = yaw;
    r.gun.position.y = bh - 0.25;
    r.gun.rotation.x = pitch;
    r.gun.scale.z = GUN_LEN[r.weapon];
    r.flashT -= dt;
    r.flash.visible = r.flashT > 0 && r.alive;
    r.fall += ((r.alive ? 0 : 1) - r.fall) * Math.min(1, dt * 10);
    r.group.rotation.z = r.fall * (Math.PI / 2); // dead: tip over sideways (Euler XYZ → local roll, then yaw)
    r.tag.visible = r.alive;
    r.tag.position.y = bh + HITBOX.gap + HITBOX.head + 0.32;
  }

  /** Hitboxes at the positions currently on screen (what you see is what you hit). */
  hitTargets(mode: MatchMode, localTeam: Team | null): HitTarget[] {
    const out: HitTarget[] = [];
    for (const r of this.remotes.values()) {
      if (!r.alive || !r.group.visible) continue;
      if (mode !== 'ffa' && r.team === localTeam) continue;
      out.push(...hitboxesFor(r.id, r.shown, r.crouch > 0.5));
    }
    return out;
  }

  view(id: string): RemoteView | null {
    const r = this.remotes.get(id);
    if (!r || !r.buffer.length) return null;
    return { p: r.shown, yaw: r.yaw, pitch: r.pitch, crouch: r.crouch, alive: r.alive };
  }

  /** Hide one player's model (first-person spectating), or none. */
  hide(id: string | null): void {
    this.hidden = id;
  }

  /** World position of a remote player's gun tip (as rendered), for tracers. */
  muzzle(id: string): Vec3 | null {
    const r = this.remotes.get(id);
    if (!r || !r.group.visible) return null;
    const v = r.flash.getWorldPosition(new THREE.Vector3());
    return [v.x, v.y, v.z];
  }

  /** 40 ms unlit muzzle flash on a remote player's gun. */
  fired(id: string): void {
    const r = this.remotes.get(id);
    if (r) r.shotAt = performance.now();
    if (r && r.weapon !== 'knife' && r.weapon !== 'flash') r.flashT = MUZZLE_FLASH_S;
  }

  /** What the radar may consider (it applies the line-of-sight / gunshot rules itself). */
  radar(mode: MatchMode, team: Team | null, localId: string, me: Vec3, r: RoundState | null): RadarInfo {
    const blips = [...this.remotes.values()].filter((o) => o.alive && o.buffer.length)
      .map((o) => ({ id: o.id, p: o.shown, mate: mode !== 'ffa' && o.team === team, shotAt: o.shotAt }));
    const b = r?.bomb;
    const carrier = b?.s === 'carried' && b.id ? (b.id === localId ? me : this.position(b.id)) : null;
    const bomb = b?.s === 'planted' || b?.s === 'dropped' ? (b.p ? { p: b.p, s: b.s } : null) : carrier ? { p: carrier, s: 'carried' as const } : null;
    const side = mode === 'defusal' && team ? (team === 'red' ? 'T' : 'CT') : null;
    return { blips, bomb, side, team: mode === 'ffa' ? null : team };
  }

  position(id: string): Vec3 | null {
    return this.remotes.get(id)?.shown ?? null;
  }

  /** Footsteps of running, standing remotes from their interpolated positions (zero network traffic). */
  footsteps(dt: number, steps: StepTracker, play: (feet: Vec3) => void): void {
    for (const r of this.remotes.values()) {
      if (!r.alive) steps.forget(r.id);
      else if (steps.update(r.id, r.shown, dt, r.crouch < 0.5)) play([r.shown[0], r.shown[1] + 0.1, r.shown[2]]);
    }
  }

  dispose(): void {
    for (const r of this.remotes.values()) {
      this.scene.remove(r.group);
      r.dispose();
    }
    this.remotes.clear();
  }
}

function lerpAngle(a: number, b: number, k: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}
