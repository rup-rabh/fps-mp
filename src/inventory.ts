/**
 * What the local player carries: ammo per weapon, grenade counts and (in Defusal) the
 * bought loadout. Pure (no Three.js): weapons.ts drives it, the HUD reads it.
 *
 * Keys: 1 rifle · 2 sidearm (Deagle / P-12; press again to swap when you own both) ·
 * 3 knife · 4 utility (press again: flash → smoke → HE, owned ones only) · 5 AWP.
 * Free play (FFA / TDM / warmup / offline): every gun, and 2 flashes + 1 smoke + 1 HE per life.
 */
import { GRENADES, SLOTS, SLOT_KEYS, WEAPONS, WHEEL_ORDER, isGrenade, type GrenadeId, type WeaponId } from './weaponDefs';

export interface InvLoadout {
  primary: WeaponId | null;
  secondary: 'pistol' | 'deagle';
  flashes: number;
  smokes: number;
  hes: number;
}

const COUNT_KEY: Record<GrenadeId, 'flashes' | 'smokes' | 'hes'> = { flash: 'flashes', smoke: 'smokes', he: 'hes' };

export class Inventory {
  readonly ammo = {} as Record<WeaponId, { mag: number; reserve: number }>;
  /** Defusal inventory; null = free play (everything). */
  loadout: InvLoadout | null = null;

  constructor() { this.refill(); }

  count(g: GrenadeId): number { return this.ammo[g].mag; }

  owns(id: WeaponId): boolean {
    if (isGrenade(id)) return this.ammo[id].mag > 0;
    const l = this.loadout;
    if (!l || id === 'knife') return true;
    if (id === 'pistol' || id === 'deagle') return l.secondary === id;
    return l.primary === id;
  }

  /** Full mags and this life's grenades. */
  refill(): void {
    for (const id of SLOTS) this.ammo[id] = { mag: WEAPONS[id].magSize, reserve: WEAPONS[id].reserve };
    if (this.loadout) for (const g of GRENADES) this.ammo[g].mag = this.loadout[COUNT_KEY[g]];
  }

  /** New (Defusal) loadout. Returns a newly bought gun to equip, if any. */
  apply(l: InvLoadout | null): WeaponId | null {
    const prev = this.loadout;
    this.loadout = l;
    for (const g of GRENADES) this.ammo[g].mag = l ? l[COUNT_KEY[g]] : Math.max(this.ammo[g].mag, 0);
    let gained: WeaponId | null = null;
    if (l?.primary && l.primary !== prev?.primary) gained = l.primary;
    else if (l && l.secondary === 'deagle' && prev?.secondary !== 'deagle') gained = 'deagle';
    if (gained) this.ammo[gained] = { mag: WEAPONS[gained].magSize, reserve: WEAPONS[gained].reserve };
    return gained;
  }

  /** Best weapon to hold after a spawn. */
  best(): WeaponId {
    if (!this.loadout) return 'rifle';
    return this.loadout.primary ?? this.loadout.secondary;
  }

  /** Key 1–5: the slot's next owned weapon after `current` (cycles inside slots 2 and 4). */
  pick(slot: number, current: WeaponId): WeaponId | null {
    const group = SLOT_KEYS[slot] ?? [];
    const owned = group.filter((id) => this.owns(id));
    if (!owned.length) return null;
    const i = owned.indexOf(current);
    return i < 0 ? owned[0] : owned[(i + 1) % owned.length];
  }

  /** Scroll wheel: next / previous owned weapon. */
  wheel(current: WeaponId, step: 1 | -1): WeaponId | null {
    let i = WHEEL_ORDER.indexOf(current);
    for (let n = 0; n < WHEEL_ORDER.length; n++) {
      i = (i + step + WHEEL_ORDER.length) % WHEEL_ORDER.length;
      if (this.owns(WHEEL_ORDER[i])) return WHEEL_ORDER[i];
    }
    return null;
  }

  /** After throwing: the next grenade you still hold, else null. */
  nextGrenade(after: GrenadeId): GrenadeId | null {
    const i = GRENADES.indexOf(after);
    for (let n = 1; n <= GRENADES.length; n++) {
      const g = GRENADES[(i + n) % GRENADES.length];
      if (this.ammo[g].mag > 0) return g;
    }
    return null;
  }
}
