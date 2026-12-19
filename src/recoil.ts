/**
 * Recoil + inaccuracy, pure math (no Three.js), so it is unit-testable and the
 * same numbers would hold on a server.
 *
 * View punch accumulates per bullet from a per-preset pattern and only recovers
 * once you stop firing; the bullet index resets after `resetAfter` seconds idle.
 * Aim = view + punch (the crosshair stays truthful) + a random spread cone.
 */
import type { WeaponDef } from './weaponDefs';
import { ADS, GUN, S_CURVE_PERIOD, type RoomSettings } from './presets';

export interface AimState {
  speed: number; // horizontal m/s
  onGround: boolean;
  crouched: boolean;
  scoped: boolean; // AWP scope
  ads: boolean; // Valorant rifle zoom
}

/** Stable 0..1 hash of two integers (seeded Valorant sway). */
export function hash01(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Kick (pitch up, yaw) added by bullet `i` (0-based) of a spray. Deterministic for a given seed. */
export function sprayKick(def: WeaponDef, s: RoomSettings, i: number, seed: number): [number, number] {
  if (!s.recoil) return [0, 0];
  const [p, y] = baseKick(def, s, i, seed);
  const r = s.recoilRandom ?? 0; // seeded jitter on top of the pattern: same on every replay of this spray
  if (r <= 0) return [p, y];
  return [p * (1 + r * 0.6 * (hash01(seed * 31 + 7, i) * 2 - 1)), y + def.recoilPitch * r * 0.9 * (hash01(seed * 17 + 3, i) * 2 - 1)];
}

function baseKick(def: WeaponDef, s: RoomSettings, i: number, seed: number): [number, number] {
  const base = def.recoilPitch;
  if (def.oneKick || def.zoomFov.length) return [base, def.recoilYaw * (hash01(seed, i) * 2 - 1)]; // bolt action / Deagle: one big kick
  const g = GUN[s.preset];
  if (i < g.climbShots) return [base * g.climb[i], 0];
  const k = i - g.climbShots;
  const sway = s.preset === 'csgo'
    ? Math.cos((2 * Math.PI * k) / S_CURVE_PERIOD) // integrates to a repeatable S-curve
    : hash01(seed, k) * 2 - 1; // seeded wander: different every spray, never learnable
  return [base * g.sprayPitch, base * g.sprayYaw * sway];
}

/** Spread cone radius (radians) for the next bullet. */
export function spreadFor(def: WeaponDef, s: RoomSettings, st: AimState, shotIndex: number): number {
  const g = GUN[s.preset];
  let spread = st.scoped ? def.scopedSpread : def.spread;
  if (shotIndex === 0) spread *= g.firstShot;
  if (s.recoil) {
    // Still (< 1.2 m/s) is accurate; snipers are punished by any real movement, the rest ramp to full by ~5 m/s.
    const span = def.zoomFov.length ? 1 : 4;
    const moving = Math.min(Math.max((st.speed - 1.2) / span, 0), 1);
    spread += (def.moveSpread * moving + (st.onGround ? 0 : def.airSpread)) * (s.moveSpread ?? 1);
    spread += g.bloom * Math.max(0, shotIndex - g.climbShots);
    spread += (def.spamSpread ?? 0) * Math.min(shotIndex, 4); // Deagle: spamming throws shots wide
  }
  if (st.crouched) spread *= g.crouch;
  if (st.ads) spread *= ADS.recoilMult;
  return spread;
}

export class Recoil {
  pitch = 0;
  yaw = 0;
  /** Bullets fired in the current spray. */
  shots = 0;
  private since = Infinity; // seconds since the last bullet
  private seed = 0;

  reset(): void {
    this.pitch = this.yaw = this.shots = 0;
    this.since = Infinity;
  }

  /** 60 Hz: recover once the trigger has been let go, and start a fresh spray after a pause. */
  tick(dt: number, def: WeaponDef, s: RoomSettings): void {
    this.since += dt;
    const g = GUN[s.preset];
    const firing = !def.oneKick && !def.zoomFov.length && this.since <= def.fireInterval / ADS.fireRate + 0.03;
    if (!firing) {
      const k = Math.exp(-def.recoilRecovery * g.recovery * dt);
      this.pitch *= k;
      this.yaw *= k;
    }
    if (this.since >= (def.resetAfter ?? g.resetAfter)) this.shots = 0;
  }

  /** A bullet left the barrel: add its kick. */
  fire(def: WeaponDef, s: RoomSettings, ads: boolean): void {
    if (this.shots === 0) this.seed++;
    const [p, y] = sprayKick(def, s, this.shots, this.seed);
    const m = ads ? ADS.recoilMult : 1;
    this.pitch += p * m;
    this.yaw += y * m;
    this.shots++;
    this.since = 0;
  }
}
