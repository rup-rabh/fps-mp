/**
 * Which room settings a room's host may change. Server-wide, set by the admin (/admin → Host permissions);
 * the list rides to clients as RoomSettings.locked so the ESC panel greys those controls out.
 */
import { sanitizeSettings, type RoomSettings } from '../src/presets';
import { DEFAULT_LOCKED, HOST_KEYS, lockedKeepsCurrent, type HostKey } from '../src/tuning';

export const hostPolicy = { locked: [...DEFAULT_LOCKED] as HostKey[] };

/** A host's settings patch: sanitised, with every locked setting kept at its current value. */
export function hostSettings(patch: unknown, cur: RoomSettings): RoomSettings {
  return lockedKeepsCurrent(sanitizeSettings(patch, cur), cur, hostPolicy.locked);
}

/** Admin: { key: true (host may change) | false (locked) } for any subset of HOST_KEYS. */
export function setHostAllow(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'allow must be an object';
  const allow = raw as Record<string, unknown>;
  for (const [k, v] of Object.entries(allow)) {
    if (!(HOST_KEYS as readonly string[]).includes(k)) return `unknown setting ${k}`;
    if (typeof v !== 'boolean') return `${k} must be true or false`;
  }
  hostPolicy.locked = HOST_KEYS.filter((k) => (k in allow ? allow[k] === false : hostPolicy.locked.includes(k)));
  return null;
}

export const hostAllowMap = (): Record<HostKey, boolean> =>
  Object.fromEntries(HOST_KEYS.map((k) => [k, !hostPolicy.locked.includes(k)])) as Record<HostKey, boolean>;
