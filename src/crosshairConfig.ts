/**
 * Crosshair customizer: colour, arm length, thickness, centre gap and a centre dot.
 * Stored in localStorage, applied at once through CSS variables on #crosshair (and on any
 * preview element), so it costs nothing per frame. Purely client-side.
 */
export interface CrosshairConfig { color: string; length: number; thickness: number; gap: number; dot: boolean }

export const CROSSHAIR_KEY = 'greybox-fps-crosshair';
export const DEFAULT_CROSSHAIR: Readonly<CrosshairConfig> = Object.freeze({ color: '#44ff44', length: 8, thickness: 2, gap: 4, dot: false });
export const LIMITS = { length: [2, 20], thickness: [1, 6], gap: [0, 14] } as const;

const clamp = (v: unknown, [lo, hi]: readonly [number, number], d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d;

/** Untrusted (stored / form) value → a valid config. */
export function sanitizeCrosshair(raw: unknown): CrosshairConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_CROSSHAIR;
  return {
    color: typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color.toLowerCase() : d.color,
    length: clamp(r.length, LIMITS.length, d.length),
    thickness: clamp(r.thickness, LIMITS.thickness, d.thickness),
    gap: clamp(r.gap, LIMITS.gap, d.gap),
    dot: typeof r.dot === 'boolean' ? r.dot : d.dot,
  };
}

export function loadCrosshair(): CrosshairConfig {
  try { return sanitizeCrosshair(JSON.parse(localStorage.getItem(CROSSHAIR_KEY) ?? 'null')); } catch { return { ...DEFAULT_CROSSHAIR }; }
}

export function saveCrosshair(c: CrosshairConfig): CrosshairConfig {
  const s = sanitizeCrosshair(c);
  try { localStorage.setItem(CROSSHAIR_KEY, JSON.stringify(s)); } catch { /* private mode: still applied */ }
  applyCrosshair(s);
  return s;
}

/** Set the CSS variables on the HUD crosshair (and optional preview elements). */
export function applyCrosshair(c: CrosshairConfig, ...extra: (HTMLElement | null)[]): void {
  for (const el of [document.getElementById('crosshair'), ...extra]) {
    if (!el) continue;
    el.style.setProperty('--xc', c.color);
    el.style.setProperty('--xl', `${c.length}px`);
    el.style.setProperty('--xt', `${c.thickness}px`);
    el.style.setProperty('--xg', `${c.gap}px`);
    el.classList.toggle('dot', c.dot);
  }
}
