/**
 * Room rules + gunplay / movement presets. Pure data and helpers shared by the
 * browser client and the Node server (no DOM, no Three.js).
 *
 *   csgo      6.4 m/s, moderate friction (a little momentum), instant counter-strafe, crisp air control,
 *             deterministic learnable spray (climb 1–6, then a repeating horizontal S-curve).
 *   valorant  5.7 m/s, stops almost dead, weak air control, bullet tagging (45 % speed for 0.25 s when hit),
 *             tight first shot, fast reset between short bursts, seeded sway after bullet 4, rifle ADS.
 */
import { TIER_FLAGS, VISUAL_TIERS, sameFlags, sanitizeFlags, type VisualFlags, type VisualTier } from './visualTiers';
import { DEFAULT_LOCKED, TUNING_DEFAULTS, sameTuning, sanitizeTuning, type DamageScale, type HostKey } from './tuning';

export type GunplayPreset = 'csgo' | 'valorant';
export type GravityMode = 'normal' | 'low';
export type RoundsToWin = 5 | 7 | 13;
export const ROUNDS_TO_WIN: readonly RoundsToWin[] = [5, 7, 13];

export interface RoomSettings {
  preset: GunplayPreset;
  recoil: boolean; // false: no spray kick, no moving / airborne inaccuracy (arcade)
  sounds: boolean; // spatial world audio (other players, grenades, bomb); own gun + UI always play
  gravity: GravityMode;
  autoReload: boolean;
  roundsToWin: RoundsToWin; // Bomb Defusal match length: first to N (halftime after N − 1 rounds)
  visualTier: VisualTier; // host-picked look, same for everyone (visualTiers.ts)
  visualFlags: VisualFlags; // used when visualTier is 'custom'
  smokeRadius: number; // smoke cloud radius, m (2.0 – 6.0 → 4 – 12 m across); host / admin
  // tuning.ts: balance numbers + bunny hop; `locked` = what the host may not change (set by the server)
  damage: DamageScale;
  recoilRandom: number;
  moveSpeed: number;
  moveSpread: number;
  bhop: boolean;
  locked: HostKey[];
}

export const PRESETS: readonly GunplayPreset[] = ['csgo', 'valorant'];
export const PRESET_BADGE: Record<GunplayPreset, string> = { csgo: 'CS:GO', valorant: 'VALO' };
export const DEFAULT_SETTINGS: Readonly<RoomSettings> = Object.freeze({
  preset: 'csgo', recoil: true, sounds: true, gravity: 'normal', autoReload: true, roundsToWin: 7,
  visualTier: 'light', visualFlags: Object.freeze({ ...TIER_FLAGS.light }) as VisualFlags, smokeRadius: 3.6,
  ...TUNING_DEFAULTS, locked: [...DEFAULT_LOCKED],
}) as Readonly<RoomSettings>;

/** Merge an untrusted (partial) patch into `base`; unknown keys and bad values are ignored. */
export function sanitizeSettings(raw: unknown, base: RoomSettings = DEFAULT_SETTINGS): RoomSettings {
  const out: RoomSettings = { ...base, visualFlags: { ...base.visualFlags }, damage: { ...base.damage }, locked: [...base.locked] };
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (PRESETS.includes(r.preset as GunplayPreset)) out.preset = r.preset as GunplayPreset;
  if (r.gravity === 'normal' || r.gravity === 'low') out.gravity = r.gravity;
  if (ROUNDS_TO_WIN.includes(r.roundsToWin as RoundsToWin)) out.roundsToWin = r.roundsToWin as RoundsToWin;
  for (const k of ['recoil', 'sounds', 'autoReload'] as const) if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  if (VISUAL_TIERS.includes(r.visualTier as VisualTier)) out.visualTier = r.visualTier as VisualTier;
  out.visualFlags = sanitizeFlags(r.visualFlags, out.visualFlags);
  const sr = r.smokeRadius; // out of range (or not a number): ignored, the old value stays
  if (typeof sr === 'number' && sr >= 2 && sr <= 6) out.smokeRadius = Math.round(sr * 10) / 10;
  sanitizeTuning(r, out);
  return out;
}

export const sameSettings = (a: RoomSettings, b: RoomSettings): boolean =>
  a.preset === b.preset && a.recoil === b.recoil && a.sounds === b.sounds && a.gravity === b.gravity && a.autoReload === b.autoReload
  && a.roundsToWin === b.roundsToWin && a.visualTier === b.visualTier && sameFlags(a.visualFlags, b.visualFlags)
  && a.smokeRadius === b.smokeRadius && sameTuning(a, b);

// ---------- movement ----------

export interface MoveTuning {
  runSpeed: number;
  walkSpeed: number;
  crouchSpeed: number;
  groundAccel: number;
  airAccel: number;
  friction: number;
  stopSpeed: number; // below this, friction is a constant deceleration. Keep groundAccel ≥ friction and
  // groundAccel × crouchSpeed ≥ friction × stopSpeed, or slow moves (walk, crouch) never reach their speed.
  gravityScale: number;
  bhop: boolean; // false: landing from a jump bleeds speed (LAND_SLOW)
}

/** Shift-walk: ~0.55× run speed and silent (kept just under the 3.5 m/s footstep threshold, even with the knife). */
export const WALK_MULT = 0.54;

const MOVE: Record<GunplayPreset, MoveTuning> = {
  csgo: { runSpeed: 6.4, walkSpeed: 6.4 * WALK_MULT, crouchSpeed: 2.2, groundAccel: 10, airAccel: 2, friction: 6, stopSpeed: 2.5, gravityScale: 1, bhop: true },
  valorant: { runSpeed: 5.7, walkSpeed: 5.7 * WALK_MULT, crouchSpeed: 2.0, groundAccel: 16, airAccel: 0.9, friction: 14, stopSpeed: 2.2, gravityScale: 1, bhop: true },
};

export const LOW_GRAVITY = 0.55;

export function moveTuning(s: RoomSettings): MoveTuning {
  const m = MOVE[s.preset], k = s.moveSpeed ?? 1;
  return {
    ...m, runSpeed: m.runSpeed * k, walkSpeed: m.walkSpeed * k, crouchSpeed: m.crouchSpeed * k,
    gravityScale: s.gravity === 'low' ? LOW_GRAVITY : 1, bhop: s.bhop ?? true,
  };
}

/** Valorant tagging: getting hit caps your speed for a moment. The server decides (`hit.tag`). */
export const TAGGING = { speedMult: 0.45, duration: 0.25 } as const;
export const tagsOnHit = (s: RoomSettings): boolean => s.preset === 'valorant';

// ---------- gunplay ----------

export interface GunTuning {
  climbShots: number; // bullets that mostly climb
  climb: readonly number[]; // × weapon recoilPitch, per climbing bullet
  sprayPitch: number; // × recoilPitch per bullet after the climb
  sprayYaw: number; // × recoilPitch: horizontal amplitude after the climb
  resetAfter: number; // s without firing before the spray starts over at bullet 1
  recovery: number; // × weapon recoilRecovery once you stop firing
  firstShot: number; // × spread on bullet 1
  bloom: number; // rad of extra spread per bullet past the climb
  crouch: number; // × spread while crouched
}

export const GUN: Record<GunplayPreset, GunTuning> = {
  csgo: {
    climbShots: 6, climb: [0.8, 1.0, 1.3, 1.5, 1.5, 1.4], sprayPitch: 0.25, sprayYaw: 1.0,
    resetAfter: 0.4, recovery: 1, firstShot: 1, bloom: 0, crouch: 0.8,
  },
  valorant: {
    climbShots: 4, climb: [0.7, 1.0, 1.2, 1.2], sprayPitch: 0.15, sprayYaw: 1.2,
    resetAfter: 0.22, recovery: 1.8, firstShot: 0.4, bloom: 0.0025, crouch: 0.8,
  },
};

/** Period (bullets) of the CS:GO horizontal S-curve after the climb. */
export const S_CURVE_PERIOD = 12;

/** Valorant rifle right-click: a light 1.25× zoom. */
export const ADS = { zoom: 1.25, fireRate: 0.85, moveMult: 0.72, recoilMult: 0.75 } as const;
export const adsAllowed = (s: RoomSettings, weapon: string): boolean => s.preset === 'valorant' && weapon === 'rifle';

/** Delay between the last bullet leaving and the automatic reload starting. */
export const AUTO_RELOAD_DELAY = 0.25;
