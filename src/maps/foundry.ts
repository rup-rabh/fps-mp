/**
 * FOUNDRY (Secret Passages) — overcast industrial compound, 58 m × 52 m, 1 m grid. Original layout.
 * North (+Z) is the CT side, south (−Z) the T side. Painted from named rectangles below
 * (u = column 0..57 west→east, v = row 0..51 north→south), then merged by grid.ts.
 *
 *   CT street across the north; CT Mid passage west of the Control Room.
 *   SITE A (west) ← A Long (T west) · A Short (from Mid) · the MAINTENANCE VENT
 *   SITE B (east) ← B Long (T east) · B Connector (from Mid) · the CATWALK drop hatch
 *   MID: long hall from T spawn up to the CONTROL ROOM stairs.
 *
 * Secret passages / power spots:
 *   1 Maintenance Vent  Mid → Site A: duct with a 1.35 m ceiling — crouch (Ctrl) to crawl, blocked standing.
 *   2 Pipe Underpass    T-Mid stairs down to −2.4 m, under Mid (roofed), up the east stairs to the B Connector.
 *   3 Catwalk Hatch     stairs up from the B Connector to a 2.4 m catwalk over Site B; a gap in its rail
 *                       drops you onto the site (one way: 2.4 m is too high to jump back).
 *   4 Control Room      1.5 m windowed overlook between Mid and CT, two stairs up from Mid.
 * Palette: concrete #8c9296, rust steel #b85c38, slate walkways #5c646b, hazard yellow #d4a72c, sky #9db4c4.
 */
import type { MapBox, MapData, MatId, Vec3 } from '../mapData';
import type { Callout } from './callouts';
import { botsAt } from './boxKit';
import { Grid, type TileDef } from './grid';

const W = 58, H = 52;
const cells: string[][] = Array.from({ length: H }, () => Array<string>(W).fill('#'));
const fill = (ch: string, u0: number, u1: number, v0: number, v1: number) => {
  for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) cells[v][u] = ch;
};

// --- open ground ---
fill('.', 8, 50, 2, 5); // CT street
fill('S', 26, 31, 2, 4); // CT spawn
fill('.', 8, 12, 6, 7); // A lane (CT → A)
fill('.', 46, 50, 6, 9); // B lane (CT → B)
fill('.', 20, 21, 5, 13); fill('.', 20, 24, 12, 13); // CT Mid passage
fill('.', 3, 17, 8, 20); fill('A', 7, 12, 11, 15); // Site A
fill('.', 18, 24, 16, 19); // A Short
fill('.', 6, 11, 21, 41); // A Long
fill('.', 6, 19, 42, 47); // T west
fill('.', 20, 37, 42, 49); fill('T', 25, 32, 45, 48); // T spawn
fill('.', 38, 51, 42, 47); // T east
fill('.', 46, 51, 23, 41); // B Long
fill('.', 40, 54, 10, 22); fill('B', 44, 49, 14, 18); // Site B
fill('.', 25, 32, 12, 41); // Mid
fill('.', 33, 39, 18, 21); // B Connector
fill('.', 36, 39, 22, 24); // B Lower (underpass exit room)
// --- cover ---
fill('X', 4, 5, 9, 10); fill('Y', 15, 16, 9, 10); fill('X', 4, 5, 16, 17); // Site A
fill('X', 6, 7, 30, 31); fill('X', 50, 51, 33, 34); // long lanes
fill('X', 28, 29, 24, 25); fill('X', 25, 26, 36, 37); // Mid
fill('X', 52, 53, 11, 12); fill('Y', 52, 53, 19, 20); fill('X', 41, 42, 20, 21); // Site B (nothing climbable near the hatch)
fill('X', 22, 23, 47, 48); fill('X', 35, 36, 43, 44); // T spawn edges (outside the buy zone)
// --- 4 Control Room: interior 1.5 m, two 5-step stairs up from Mid, windows over Mid ---
fill('K', 24, 33, 7, 10); fill('K', 26, 27, 11, 11); fill('K', 30, 31, 11, 11); fill('w', 28, 29, 11, 11);
for (const u of [26, 30]) for (let i = 0; i < 5; i++) fill(String(i + 1), u, u + 1, 16 - i, 16 - i);
// --- 1 Maintenance Vent: Mid (v 29–30) west, then north into Site A's south-east corner ---
fill('v', 15, 24, 29, 30); fill('v', 13, 14, 21, 30);
// --- 2 Pipe Underpass: 7 steps down from T-Mid, −2.4 m corridor (roofed under Mid), 7 steps up to B Lower ---
fill('.', 20, 21, 41, 41);
for (let i = 0; i < 7; i++) fill('abcdefg'[i], 20, 21, 40 - i, 40 - i);
fill('p', 20, 39, 32, 33); fill('u', 25, 32, 32, 33);
for (let i = 0; i < 7; i++) fill('gfedcba'[i], 38, 39, 31 - i, 31 - i);
// --- 3 Catwalk: 8 steps up from the B Connector, 2.4 m deck, rail with a 2-tile drop hatch onto Site B ---
for (let i = 0; i < 8; i++) fill(String(i + 1), 36, 37, 21 - i, 21 - i);
fill('8', 36, 38, 10, 13); fill('r', 39, 39, 10, 13); fill('8', 39, 39, 11, 12);

const TILE = 1;
const solid = (h: number, mat: MatId): TileDef => ({ solid: { h, mat } });
const up = (n: number): TileDef => ({ floor: Math.round(n * 0.3 * 100) / 100, floorMat: 'slateWalk' });
const LEGEND: Record<string, TileDef> = {
  '#': solid(6, 'concrete'), '.': {},
  X: solid(1.2, 'rustSteel'), Y: solid(2.4, 'rustSteel'),
  v: { roof: { y: 1.35, mat: 'rustSteel' } }, // duct ceiling: 1.35 m (crouched 1.2 fits, standing 1.8 doesn't)
  u: { floor: -2.4, roof: { y: -0.4, mat: 'slateWalk' } }, // under Mid: the roof's top is Mid's floor
  p: { floor: -2.4 },
  ...Object.fromEntries([...'abcdefg'].map((c, i) => [c, { floor: -0.3 * (i + 1) }])),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [String(n), up(n)])),
  r: { ...up(8), solid: { h: 3.4, mat: 'hazard' } }, // catwalk rail (1 m)
  K: { floor: 1.5, floorMat: 'slateWalk', roof: { y: 4.1, mat: 'concrete' } },
  w: { floor: 1.5, floorMat: 'slateWalk', solid: { h: 2.5, mat: 'concrete' } }, // window sill (1 m)
  A: { marker: 'A' }, B: { marker: 'B' }, T: { marker: 'T' }, S: { marker: 'CT' },
};

export const FOUNDRY_GRID = new Grid({ rows: cells.map((r) => r.join('')), tile: TILE, legend: LEGEND, tSideTop: false, groundMat: 'slateWalk' });
const grid = FOUNDRY_GRID;

/** Tile rectangle (inclusive) → world X / Z bounds. Row v sits at z ∈ [25 − v, 26 − v]. */
export const tileRect = (u0: number, u1: number, v0: number, v1: number) =>
  ({ minX: u0 - W / 2, maxX: u1 + 1 - W / 2, minZ: H / 2 - 1 - v1, maxZ: H / 2 - v0 });
const stripe = (u0: number, u1: number, v0: number, v1: number, y0: number, y1: number, mat: MatId = 'hazard'): MapBox => {
  const t = tileRect(u0, u1, v0, v1);
  return { min: [t.minX, y0, t.minZ], max: [t.maxX, y1, t.maxZ], mat };
};

const boxes = grid.boxes();
const center: Vec3 = [0, 0, 0];
const ffa = grid.spread(16, center);

export const FOUNDRY: MapData = {
  id: 'foundry',
  name: 'Foundry (Secret Passages)',
  skyColor: 0x9db4c4,
  hasCeiling: false,
  halfExtents: { x: grid.hx - TILE, z: grid.hz - TILE },
  boxes,
  decor: [
    stripe(39, 39, 11, 12, 2.4, 2.43), // hatch edge
    stripe(36, 38, 13, 13, 2.4, 2.42), stripe(39, 39, 10, 13, 3.4, 3.44), // catwalk lip + rail cap
    stripe(13, 14, 21, 21, 1.15, 1.35), stripe(24, 24, 29, 30, 1.15, 1.35), // vent mouths
    stripe(20, 21, 41, 41, 0, 0.02), stripe(38, 39, 24, 24, 0, 0.02), // underpass top steps
    stripe(26, 27, 16, 16, 0.3, 0.32), stripe(30, 31, 16, 16, 0.3, 0.32), // control stairs
    stripe(25, 32, 32, 32, -0.9, -0.7, 'rustSteel'), stripe(25, 32, 33, 33, -0.75, -0.55, 'rustSteel'), // pipes under Mid
  ],
  tSpawns: grid.spawns('T', 6, center),
  ctSpawns: grid.spawns('CT', 6, center),
  ffaSpawns: ffa,
  playerSpawns: grid.spawns('T', 3, center),
  botSpawns: botsAt(ffa.slice(2), boxes, 5),
  buyZones: { T: grid.zone('T', 2), CT: grid.zone('CT', 2) },
  bombSites: { A: grid.zone('A', 3), B: grid.zone('B', 3) },
};

const z = (name: string, u0: number, u1: number, v0: number, v1: number, maxY?: number): Callout => ({ name, ...tileRect(u0, u1, v0, v1), maxY });

/** First match wins: under-Mid before Mid, Mid before the open trench beside it. */
export const FOUNDRY_CALLOUTS: Callout[] = [
  z('Underpass', 25, 32, 32, 33, -0.5), z('Control Room', 24, 33, 7, 11), z('Control Stairs', 26, 31, 12, 16),
  z('CT Spawn', 22, 35, 2, 5), z('West Street', 8, 21, 2, 5), z('East Street', 36, 50, 2, 5),
  z('CT Mid', 20, 24, 6, 13), z('A Lane', 8, 12, 6, 7), z('B Lane', 46, 50, 6, 9),
  z('Site A', 3, 17, 8, 20), z('A Short', 18, 24, 16, 19), z('Vent', 13, 24, 21, 30), z('A Long', 6, 11, 21, 41),
  z('Catwalk', 36, 39, 10, 17), z('B Connector', 33, 39, 18, 21), z('B Lower', 36, 39, 22, 24),
  z('Underpass Stairs', 38, 39, 25, 31), z('Tunnel Stairs', 20, 21, 34, 41), z('Mid', 25, 32, 12, 41),
  z('Underpass', 20, 39, 32, 33), z('Site B', 40, 54, 10, 22), z('B Long', 46, 51, 23, 41),
  z('T West', 6, 19, 42, 47), z('T East', 38, 51, 42, 47), z('T Spawn', 20, 37, 42, 49),
];
