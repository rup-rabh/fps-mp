/**
 * Gameplay tuning that rides in RoomSettings (same numbers on client and server):
 *   damage        per-weapon damage multiplier (applied by the server, and offline)
 *   recoilRandom  0..1: random jitter on top of the spray pattern (no two sprays identical)
 *   moveSpeed     run / walk / crouch speed multiplier
 *   moveSpread    multiplier on moving + airborne inaccuracy (higher = run-and-gun is punished more)
 *   bhop          false: landing from a jump bleeds speed, so hopping can't keep (or build) momentum
 * Plus `locked`: settings the host may NOT change (the server admin decides; see server/hostPolicy.ts).
 */
import type { RoomSettings } from './presets';

export const DAMAGE_WEAPONS = ['rifle', 'deagle', 'pistol', 'awp', 'knife', 'he'] as const;
export type DamageWeapon = typeof DAMAGE_WEAPONS[number];
export type DamageScale = Record<DamageWeapon, number>;

export const TUNING_LIMITS = { damage: [0.25, 3], recoilRandom: [0, 1], moveSpeed: [0.7, 1.3], moveSpread: [0.5, 3] } as const;
export const TUNING_DEFAULTS = Object.freeze({
  damage: Object.freeze(Object.fromEntries(DAMAGE_WEAPONS.map((w) => [w, 1])) as DamageScale),
  recoilRandom: 0.35, // slightly random sprays by default
  moveSpeed: 1,
  moveSpread: 1.35, // moving / jumping shots are 35 % less accurate than the base tables
  bhop: false,
});
/** Landing from a jump with bunny hop off: horizontal speed × this. */
export const LAND_SLOW = 0.5;

/** Settings the host can be allowed / forbidden to change (admin). Visuals = tier + flags. */
export const HOST_KEYS = [
  'preset', 'recoil', 'sounds', 'gravity', 'autoReload', 'roundsToWin', 'visuals', 'smokeRadius',
  'bhop', 'recoilRandom', 'moveSpeed', 'moveSpread', 'damage',
] as const;
export type HostKey = typeof HOST_KEYS[number];
export const HOST_KEY_NAMES: Record<HostKey, string> = {
  preset: 'Gunplay preset', recoil: 'Recoil on/off', sounds: 'World sounds', gravity: 'Gravity', autoReload: 'Auto-reload',
  roundsToWin: 'Match length', visuals: 'Visual tier', smokeRadius: 'Smoke size', bhop: 'Bunny hop',
  recoilRandom: 'Recoil randomness', moveSpeed: 'Movement speed', moveSpread: 'Movement inaccuracy', damage: 'Weapon damage',
};
/** By default the host controls the match rules and bunny hop; the balance numbers stay with the admin. */
export const DEFAULT_LOCKED: readonly HostKey[] = ['recoilRandom', 'moveSpeed', 'moveSpread', 'damage'];

const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === 'number' && v >= lo && v <= hi;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Copy valid tuning values from an untrusted patch into `out` (bad / out-of-range values are ignored). */
export function sanitizeTuning(r: Record<string, unknown>, out: RoomSettings): void {
  if (r.damage && typeof r.damage === 'object') {
    const d = r.damage as Record<string, unknown>;
    out.damage = { ...out.damage };
    for (const w of DAMAGE_WEAPONS) if (inRange(d[w], TUNING_LIMITS.damage)) out.damage[w] = r2(d[w] as number);
  }
  for (const k of ['recoilRandom', 'moveSpeed', 'moveSpread'] as const) if (inRange(r[k], TUNING_LIMITS[k])) out[k] = r2(r[k] as number);
  if (typeof r.bhop === 'boolean') out.bhop = r.bhop;
  if (Array.isArray(r.locked)) out.locked = HOST_KEYS.filter((k) => (r.locked as unknown[]).includes(k));
}

/** Strict check for the admin API: an error message, or null if every given value is valid. */
export function tuningError(r: Record<string, unknown>): string | null {
  if (r.damage !== undefined) {
    if (!r.damage || typeof r.damage !== 'object') return 'damage must be an object';
    for (const [w, v] of Object.entries(r.damage as Record<string, unknown>)) {
      if (!(DAMAGE_WEAPONS as readonly string[]).includes(w)) return `unknown weapon ${w}`;
      if (!inRange(v, TUNING_LIMITS.damage)) return `damage.${w} must be ${TUNING_LIMITS.damage.join('–')}`;
    }
  }
  for (const k of ['recoilRandom', 'moveSpeed', 'moveSpread'] as const) {
    if (r[k] !== undefined && !inRange(r[k], TUNING_LIMITS[k])) return `${k} must be ${TUNING_LIMITS[k].join('–')}`;
  }
  if (r.bhop !== undefined && typeof r.bhop !== 'boolean') return 'bhop must be true or false';
  return null;
}

export const sameTuning = (a: RoomSettings, b: RoomSettings): boolean =>
  a.recoilRandom === b.recoilRandom && a.moveSpeed === b.moveSpeed && a.moveSpread === b.moveSpread && a.bhop === b.bhop
  && DAMAGE_WEAPONS.every((w) => a.damage[w] === b.damage[w]) && a.locked.join() === b.locked.join();

/** Damage after the room's per-weapon multiplier (grenades other than HE and unknown ids: unchanged). */
export function scaleDamage(s: RoomSettings, weapon: string, dmg: number): number {
  const k = (s.damage as Record<string, number | undefined>)[weapon] ?? 1;
  return k === 1 ? dmg : Math.max(1, Math.round(dmg * k));
}

/** Host patch → the keys the host is not allowed to touch keep their current values. */
export function lockedKeepsCurrent(next: RoomSettings, cur: RoomSettings, locked: readonly HostKey[]): RoomSettings {
  const out = { ...next };
  for (const k of locked) {
    if (k === 'visuals') { out.visualTier = cur.visualTier; out.visualFlags = cur.visualFlags; }
    else (out as Record<string, unknown>)[k] = cur[k];
  }
  out.locked = [...locked];
  return out;
}
