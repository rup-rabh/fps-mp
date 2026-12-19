/**
 * Map callout zones: named 2D rectangles on the floor plan (X / Z, meters). The FIRST
 * zone containing a point wins, so small specific places come before the broad areas
 * around them. Pure data: the radar shows the local player's callout and the server
 * prefixes team chat with the sender's.
 *
 * The grid maps (Sandstone, Courtyard, Alleyway) are written in tiles of their ASCII
 * plans (column / row ranges, inclusive), converted the same way grid.ts places tiles.
 */
import type { MapId, Vec3 } from '../mapData';
import { FOUNDRY_CALLOUTS } from './foundry';

/** `maxY`: only below this height (a passage under a bridge shares its X / Z with the floor above). */
export interface Callout { name: string; minX: number; maxX: number; minZ: number; maxZ: number; maxY?: number }

const r = (name: string, minX: number, maxX: number, minZ: number, maxZ: number): Callout => ({ name, minX, maxX, minZ, maxZ });

/** Tile-space zones for a 2 m grid of cols × rows; `tSideTop` as in grid.ts (row 0 at −Z). */
function tiles(cols: number, rows: number, tSideTop: boolean, list: [string, number, number, number, number][]): Callout[] {
  const hx = cols, hz = rows; // (cols × 2 m) / 2
  return list.map(([name, c0, c1, r0, r1]) => {
    const z0 = tSideTop ? -hz + r0 * 2 : -hz + (rows - 1 - r1) * 2;
    const z1 = tSideTop ? -hz + (r1 + 1) * 2 : -hz + (rows - r0) * 2;
    return r(name, -hx + c0 * 2, -hx + (c1 + 1) * 2, z0, z1);
  });
}

const ARENA: Callout[] = [
  r('Site A', -24, -10, 12, 28), r('Site B', 10, 24, 12, 28),
  r('T Spawn', -24, 24, -40, -28), r('CT Spawn', -24, 24, 28, 40),
  r('A Lane', -24, -8, -28, 12), r('B Lane', 8, 24, -28, 12),
  r('Mid Doors', -10, 10, 12, 28), r('Mid', -8, 8, -28, 12),
];

/** ODC Floor: north = −Z (entry door, T), south = +Z (ODC Group 1 exit, CT). */
const ODC_FLOOR: Callout[] = [
  r('Conference Room', 9.6, 19.4, 1.4, 11), r('Blinds Bay', -22, -13.2, 1.4, 12),
  r('Yellow Wall', 19.4, 22, -18, 18), r('Entry Lobby', -22, 19.4, -18, -14),
  r('Exit Lobby', -22, 9.6, 9.4, 18), r('Main Passage', -22, 19.4, -2, 1.4),
  r('Center Aisle', -9.3, -4.9, -14, -2), r('West Cubicles', -22, -9.3, -14, -2),
  r('East Cubicles', -4.9, 19.4, -14, -2), r('South Pods', -13.2, 5.6, 1.4, 9.4),
  r('Andy\'s Corner', 5.6, 19.4, 11, 18), r('Glass Corridor', 5.6, 9.6, 1.4, 11),
];

/** ODC 2 (Andy's Town): CT lobby north (−Z), T lobby south (+Z). */
const ODC2: Callout[] = [
  r('Conference Room', -1.4, 6.6, -7, 0), r('Glass Hallway', -2.6, 8, -7, 0), r('Big Glass', -30, -20, -21.6, -4),
  r('Glass Corner', 25.4, 30, -25, -15), r('Store Room', -30, -23.4, -25, -21.6),
  r('CT Lobby', -23.4, 25.4, -25, -20.6), r('T Lobby', -30, 30, 17.6, 25),
  r('Andy\'s Corner', 6, 14, 10, 17.6), r('Yellow Wall', 23.4, 30, -15, 17.6),
  r('Main Passage', -30, 30, 0, 4), r('Mid Corridor', -6.2, -2.6, -20.6, 0),
  r('NW Cubicles', -20, -6.2, -20.6, 0), r('Plaza', -2.6, 8, -20.6, -7),
  r('NE Cubicles', 8, 23.4, -20.6, 0), r('NE Walkway', 23.4, 25.4, -20.6, -15), r('Big Glass Lane', -30, -25, 4, 17.6),
  r('Phone Booth', 13, 17, 4, 10), r('SE Benches', 14, 23.4, 4, 17.6),
  r('South Cubicles', -25, 14, 4, 17.6), r('Big Glass', -30, -20, -4, 0),
];

const SANDSTONE = tiles(26, 24, false, [
  ['Site A', 20, 24, 1, 9], ['A Stairs', 18, 19, 1, 4], ['CT Spawn', 14, 17, 1, 4], ['CT Door', 9, 13, 1, 4],
  ['Site B', 1, 8, 1, 6], ['Catwalk', 15, 19, 7, 10], ['A Long', 20, 24, 10, 19], ['Mid Connector', 9, 19, 5, 6],
  ['B Exit', 1, 9, 7, 8], ['B Tunnels', 1, 5, 9, 19], ['Mid', 10, 15, 7, 19], ['T Spawn', 1, 24, 20, 22],
]);

const COURTYARD = tiles(28, 25, true, [
  ['Site B', 1, 8, 1, 6], ['B Balcony', 9, 12, 2, 3], ['Roofed Hall', 13, 24, 2, 3], ['North Corridor', 25, 26, 1, 7],
  ['Short Lane', 1, 12, 6, 7], ['CT Window', 6, 9, 9, 12], ['Window Stairs', 6, 9, 13, 16],
  ['CT Spawn', 1, 5, 8, 16], ['T Spawn', 20, 26, 8, 16], ['Mid Plaza', 10, 19, 8, 16],
  ['Arch Steps', 1, 4, 17, 17], ['Connector', 10, 11, 17, 17], ['Site A', 1, 11, 18, 23],
  ['A Walkway', 12, 21, 18, 18], ['A Ramp', 20, 26, 17, 18], ['A Main', 12, 26, 19, 22],
]);

const ALLEYWAY = tiles(25, 23, true, [
  ['Site B', 1, 8, 1, 6], ['CT Spawn', 18, 23, 1, 4], ['North Lane', 9, 17, 1, 6], ['Reading Room', 17, 23, 5, 7],
  ['Ramp Street', 1, 6, 7, 15], ['A Balcony', 13, 14, 8, 10], ['Arch', 9, 12, 7, 8], ['The Split', 10, 14, 9, 11],
  ['Cellar', 15, 16, 13, 13], ['Site A', 15, 22, 7, 13], ['Gallery', 15, 23, 14, 14], ['Apartments', 21, 23, 15, 18],
  ['Mid Street', 5, 11, 12, 17], ['T Spawn', 1, 6, 16, 21], ['South Street', 7, 22, 19, 21],
]);

export const CALLOUTS: Record<MapId, Callout[]> = {
  arena: ARENA, odc: ODC_FLOOR, odc2: ODC2, sandstone: SANDSTONE, courtyard: COURTYARD, alleyway: ALLEYWAY,
  foundry: FOUNDRY_CALLOUTS,
};

/** Callout name at a floor position ('' outside every zone). */
export function calloutAt(map: MapId, p: Readonly<Vec3> | readonly [number, number, number]): string {
  for (const c of CALLOUTS[map]) {
    if (p[0] >= c.minX && p[0] <= c.maxX && p[2] >= c.minZ && p[2] <= c.maxZ && (c.maxY === undefined || p[1] <= c.maxY)) return c.name;
  }
  return '';
}
