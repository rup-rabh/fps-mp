/**
 * Player colours. Primary = the team colour (body): T / red, CT / blue, FFA amber.
 * Secondary = a per-player accent from a fixed palette (shoulder band, helmet stripe, name tag),
 * picked at random by the server so no two teammates (no two players in FFA) share one.
 */
export const TEAM_PRIMARY = { red: 0xc0392b, blue: 0x2f6fd6, ffa: 0xd08a2a } as const;

export const ACCENTS: readonly number[] = [
  0xffd24a, 0x35d6c4, 0x9be35a, 0xe05ad6, 0xf4f4f4, 0x8a6bff, 0xff7a3c, 0xb8c0cc, 0xff5a7a, 0x6ac4ff,
];
export const ACCENT_NAMES = ['Yellow', 'Teal', 'Lime', 'Magenta', 'White', 'Violet', 'Orange', 'Silver', 'Pink', 'Sky'] as const;

/** A random accent index not in `taken` (all taken: any random one). */
export function pickAccent(taken: ReadonlySet<number>, rnd: () => number = Math.random): number {
  const free = ACCENTS.map((_, i) => i).filter((i) => !taken.has(i));
  const pool = free.length ? free : ACCENTS.map((_, i) => i);
  return pool[Math.floor(rnd() * pool.length)];
}

export const accentHex = (i: number | undefined): number => ACCENTS[(i ?? 0) % ACCENTS.length];
