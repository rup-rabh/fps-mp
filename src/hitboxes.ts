/**
 * Character hitbox layout (bots and players) — pure math, shared by client
 * rendering, client hitscan and server hit validation.
 */
import type { Vec3 } from './mapData';
import type { HitTarget } from './hitscan';

export const HITBOX = {
  half: 0.3, // body half-width on x/z
  standBody: 1.4,
  crouchBody: 0.85,
  head: 0.36, // head cube size
  gap: 0.02, // neck gap between body top and head bottom
} as const;

export function bodyHeight(crouched: boolean): number {
  return crouched ? HITBOX.crouchBody : HITBOX.standBody;
}

/** Head + body AABBs for a character standing at `pos` (feet). `inflate` grows both (server lag tolerance). */
export function hitboxesFor(id: string, pos: Vec3, crouched: boolean, inflate = 0): HitTarget[] {
  const [x, y, z] = pos;
  const bh = bodyHeight(crouched);
  const b = HITBOX.half + inflate;
  const h = HITBOX.head / 2 + inflate;
  const headBottom = y + bh + HITBOX.gap;
  return [
    { id, part: 'head', min: [x - h, headBottom - inflate, z - h], max: [x + h, headBottom + HITBOX.head + inflate, z + h] },
    { id, part: 'body', min: [x - b, y, z - b], max: [x + b, y + bh + inflate * 0.5, z + b] },
  ];
}
