/**
 * Host-controlled visual tiers (part of RoomSettings, so everyone in a room sees the same:
 * fog and smoke-free clutter stay fair). Pure data, shared by client and server.
 *
 *   minimal  flat greybox viewmodels, no decals, no shells, no fog, no inspect
 *   light    detailed procedural guns, F inspect, pooled bullet decals (default)
 *   heavy    light + pooled brass shells + distance fog on outdoor maps
 *   custom   the host's own flags
 */
export type VisualTier = 'minimal' | 'light' | 'heavy' | 'custom';
export interface VisualFlags { decals: boolean; shells: boolean; detailedGuns: boolean; inspect: boolean; fog: boolean }

export const VISUAL_TIERS: readonly VisualTier[] = ['minimal', 'light', 'heavy', 'custom'];
export const FLAG_KEYS: readonly (keyof VisualFlags)[] = ['decals', 'shells', 'detailedGuns', 'inspect', 'fog'];

export const TIER_FLAGS: Record<Exclude<VisualTier, 'custom'>, Readonly<VisualFlags>> = {
  minimal: { decals: false, shells: false, detailedGuns: false, inspect: false, fog: false },
  light: { decals: true, shells: false, detailedGuns: true, inspect: true, fog: false },
  heavy: { decals: true, shells: true, detailedGuns: true, inspect: true, fog: true },
};

/** Flags in force for a tier (custom: the stored flags). */
export function flagsFor(tier: VisualTier, custom: VisualFlags): VisualFlags {
  return tier === 'custom' ? { ...custom } : { ...TIER_FLAGS[tier] };
}

/** Untrusted patch → valid flags (missing / bad keys keep `base`). */
export function sanitizeFlags(raw: unknown, base: VisualFlags): VisualFlags {
  const out = { ...base };
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  for (const k of FLAG_KEYS) if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  return out;
}

export const sameFlags = (a: VisualFlags, b: VisualFlags): boolean => FLAG_KEYS.every((k) => a[k] === b[k]);
