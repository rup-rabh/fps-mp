/** Weapon stats — pure data + tiny pure helpers, shared by client and server. */
import type { Vec3 } from './mapData';

export type WeaponId = 'rifle' | 'pistol' | 'knife' | 'flash' | 'awp' | 'deagle' | 'smoke' | 'he';
export type WeaponKind = 'gun' | 'melee' | 'grenade';
export type GrenadeId = 'flash' | 'smoke' | 'he';

/** Every weapon, in wire order (the binary protocol sends an index into this: 3 bits). */
export const SLOTS: readonly WeaponId[] = ['rifle', 'pistol', 'knife', 'flash', 'awp', 'deagle', 'smoke', 'he'];
/** Keys 1–5: 1 rifle · 2 sidearm (Deagle / P-12) · 3 knife · 4 utility (flash → smoke → HE) · 5 AWP. */
export const SLOT_KEYS: readonly (readonly WeaponId[])[] = [['rifle'], ['deagle', 'pistol'], ['knife'], ['flash', 'smoke', 'he'], ['awp']];
/** Scroll-wheel order. */
export const WHEEL_ORDER: readonly WeaponId[] = SLOT_KEYS.flat();
export const GRENADES: readonly GrenadeId[] = ['flash', 'smoke', 'he'];
export const isGrenade = (id: string): id is GrenadeId => id === 'flash' || id === 'smoke' || id === 'he';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  kind: WeaponKind;
  magSize: number; // grenades: count per life; melee: 0 (no ammo)
  reserve: number; // Infinity for the test range
  fireInterval: number; // seconds between shots (knife: slash)
  automatic: boolean;
  damage: number; // body damage; head = damage * headMultiplier
  headMultiplier: number;
  range: number;
  reloadTime: number;
  deployTime: number;
  spread: number; // radians, standing still (hipfire)
  scopedSpread: number; // radians, standing still while scoped
  moveSpread: number; // added at full run speed
  airSpread: number; // added while airborne
  recoilPitch: number; // view punch per shot (radians)
  recoilYaw: number; // random horizontal punch per shot
  recoilRecovery: number; // punch decay rate (1/s)
  moveMult: number; // × run speed while this weapon is out
  scopedMoveMult: number; // × run speed while scoped
  zoomFov: readonly number[]; // right-click scope levels (vertical FOV, degrees); [] = no scope
  oneKick?: boolean; // one big kick per shot, recovering at once (bolt actions, heavy pistols)
  resetAfter?: number; // s idle before accuracy resets (overrides the preset's)
  spamSpread?: number; // rad of extra spread per quick follow-up shot (max 4)
  falloffStart?: number; // m: full damage up to here …
  falloffPerM?: number; // … then −this fraction per meter (min 50 %)
}

const BASE = {
  reserve: Infinity, automatic: false, headMultiplier: 2, reloadTime: 0, scopedSpread: 0,
  moveSpread: 0, airSpread: 0, recoilPitch: 0, recoilYaw: 0, recoilRecovery: 10, zoomFov: [] as number[],
};

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  rifle: {
    ...BASE, id: 'rifle', name: 'AR-7 RIFLE', kind: 'gun', magSize: 30, fireInterval: 0.1, automatic: true,
    damage: 34, range: 200, reloadTime: 2.4, deployTime: 0.45,
    spread: 0.0015, moveSpread: 0.035, airSpread: 0.08, recoilPitch: 0.012, recoilYaw: 0.004, recoilRecovery: 9,
    moveMult: 0.88, scopedMoveMult: 0.88,
  },
  pistol: {
    ...BASE, id: 'pistol', name: 'P-12 PISTOL', kind: 'gun', magSize: 12, fireInterval: 0.15,
    damage: 26, range: 120, reloadTime: 2.0, deployTime: 0.3,
    spread: 0.002, moveSpread: 0.015, airSpread: 0.06, recoilPitch: 0.02, recoilYaw: 0.002, recoilRecovery: 12,
    moveMult: 0.96, scopedMoveMult: 0.96,
  },
  knife: {
    ...BASE, id: 'knife', name: 'KNIFE', kind: 'melee', magSize: 0, fireInterval: 0.4, headMultiplier: 1,
    damage: 40, range: 2.1, deployTime: 0.25, spread: 0, moveMult: 1, scopedMoveMult: 1,
  },
  flash: {
    ...BASE, id: 'flash', name: 'FLASHBANG', kind: 'grenade', magSize: 2, reserve: 0, fireInterval: 0.9,
    headMultiplier: 1, damage: 0, range: 0, deployTime: 0.4, spread: 0, moveMult: 0.96, scopedMoveMult: 0.96,
  },
  deagle: {
    ...BASE, id: 'deagle', name: 'D-50 DEAGLE', kind: 'gun', magSize: 7, reserve: 35, fireInterval: 0.225,
    damage: 52, headMultiplier: 2.2, range: 160, reloadTime: 2.2, deployTime: 0.4,
    spread: 0.0018, moveSpread: 0.05, airSpread: 0.12, recoilPitch: 0.075, recoilYaw: 0.012, recoilRecovery: 3.2,
    moveMult: 0.92, scopedMoveMult: 0.92,
    oneKick: true, resetAfter: 0.55, spamSpread: 0.022, falloffStart: 32, falloffPerM: 0.02,
  },
  smoke: {
    ...BASE, id: 'smoke', name: 'SMOKE GRENADE', kind: 'grenade', magSize: 1, reserve: 0, fireInterval: 0.9,
    headMultiplier: 1, damage: 0, range: 0, deployTime: 0.4, spread: 0, moveMult: 0.96, scopedMoveMult: 0.96,
  },
  he: {
    ...BASE, id: 'he', name: 'HE GRENADE', kind: 'grenade', magSize: 1, reserve: 0, fireInterval: 0.9,
    headMultiplier: 1, damage: 98, range: 0, deployTime: 0.4, spread: 0, moveMult: 0.96, scopedMoveMult: 0.96,
  },
  awp: {
    ...BASE, id: 'awp', name: 'AWP SNIPER', kind: 'gun', magSize: 5, fireInterval: 1.45,
    damage: 115, range: 300, reloadTime: 3.5, deployTime: 0.8,
    spread: 0.06, scopedSpread: 0, moveSpread: 0.16, airSpread: 0.25,
    recoilPitch: 0.05, recoilYaw: 0.01, recoilRecovery: 5,
    moveMult: 0.8, scopedMoveMult: 0.4, zoomFov: [40, 15], // 1x (≈2× mag) → 2x (≈5× mag) → off
  },
};

/** Knife: left = fast slash, right = heavy stab (instant kill from behind). */
export const KNIFE = {
  range: 2.1,
  slashDamage: 40,
  slashInterval: 0.4,
  stabDamage: 65,
  backstabDamage: 180,
  stabInterval: 1.0,
  /** Backstab if the attacker is within ±45° (a 90° arc) of straight behind the victim. */
  backArcHalf: Math.PI / 4,
} as const;

/** Is `attacker` inside the victim's back arc? Yaw 0 looks toward -Z. Horizontal only. */
export function isBackstab(attacker: Vec3, victim: Vec3, victimYaw: number): boolean {
  const dx = attacker[0] - victim[0], dz = attacker[2] - victim[2];
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return false;
  const fx = -Math.sin(victimYaw), fz = -Math.cos(victimYaw); // victim's forward
  return (dx * fx + dz * fz) / len <= -Math.cos(KNIFE.backArcHalf);
}

export function meleeDamage(heavy: boolean, backstab: boolean): number {
  if (!heavy) return KNIFE.slashDamage;
  return backstab ? KNIFE.backstabDamage : KNIFE.stabDamage;
}

export function meleeInterval(heavy: boolean): number {
  return heavy ? KNIFE.stabInterval : KNIFE.slashInterval;
}

/** Damage for a gun / knife hit at `dist` m (server and offline bots use the same numbers). */
export function hitDamage(def: WeaponDef, head: boolean, heavy = false, backstab = false, dist = 0): number {
  if (def.kind === 'melee') return meleeDamage(heavy, backstab);
  const fall = def.falloffStart !== undefined && dist > def.falloffStart
    ? Math.max(0.5, 1 - (def.falloffPerM ?? 0) * (dist - def.falloffStart)) : 1;
  return Math.round(def.damage * (head ? def.headMultiplier : 1) * fall);
}
