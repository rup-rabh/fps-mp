/** Weapon stats — pure data, shared by client and server (damage, fire rate validation). */

export type WeaponId = 'rifle' | 'pistol';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  magSize: number;
  reserve: number; // Infinity for the test range
  fireInterval: number; // seconds between shots
  automatic: boolean;
  damage: number; // body damage; head = damage * headMultiplier
  headMultiplier: number;
  range: number;
  reloadTime: number;
  deployTime: number;
  spread: number; // radians, standing still
  moveSpread: number; // added at full run speed
  airSpread: number; // added while airborne
  recoilPitch: number; // view punch per shot (radians)
  recoilYaw: number; // random horizontal punch per shot
  recoilRecovery: number; // punch decay rate (1/s)
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  rifle: {
    id: 'rifle', name: 'AR-7 RIFLE', magSize: 30, reserve: Infinity, fireInterval: 0.1, automatic: true,
    damage: 34, headMultiplier: 2, range: 200, reloadTime: 2.4, deployTime: 0.45,
    spread: 0.0015, moveSpread: 0.035, airSpread: 0.08, recoilPitch: 0.012, recoilYaw: 0.004, recoilRecovery: 9,
  },
  pistol: {
    id: 'pistol', name: 'P-12 PISTOL', magSize: 12, reserve: Infinity, fireInterval: 0.15, automatic: false,
    damage: 26, headMultiplier: 2, range: 120, reloadTime: 2.0, deployTime: 0.3,
    spread: 0.002, moveSpread: 0.015, airSpread: 0.06, recoilPitch: 0.02, recoilYaw: 0.002, recoilRecovery: 12,
  },
};
