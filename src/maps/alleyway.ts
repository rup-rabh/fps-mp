/**
 * ALLEYWAY — close-quarters street map with vertical chokes (25 × 23 tiles of 2 m = 50 m × 46 m).
 * An original layout: north is up, east is right. Ts spawn south-west, CTs north-east.
 *
 *   T spawn ─┬─ north: RAMP STREET (narrow, stepped up 0.6 m, half wall) → FOUNTAIN YARD = SITE B
 *            ├─ north-east: zig-zag MID STREET → THE SPLIT ─┬─ left: roofed ARCH → CT YARD → corner into Site A
 *            │                                           └─ right: stairs up → A BALCONY (1.5 m) over Site A
 *            └─ east: SOUTH STREET → covered APARTMENTS → stairs up → covered GALLERY (1.5 m) over Site A
 *   SITE A: MARKET SQUARE with a truck in the middle and a low-roofed CELLAR cubby under the gallery.
 *   CT spawn: READING-ROOM passage straight into A, north lane west to B's east doorway.
 *
 *   #  plaster wall 5 m   .  street   X  crate 1.2 m   V  truck 2.4 m   F  fountain 1 m   g  planter 0.9 m
 *   1–5  raised stone floor, n × 0.3 m (stairs)   h  half wall 1 m on the 0.6 m street
 *   u  covered apartments (roof 3.6 m)   r  roofed arch (3.2 m)   c  cellar cubby (roof 2.6 m)
 *   G  covered gallery (1.5 m floor, roof 4.6 m)   A / B  sites   T  T spawn + buy   S  CT spawn + buy
 */
import type { MapData, MatId, Vec3 } from '../mapData';
import { botsAt } from './boxKit';
import { Grid, type TileDef } from './grid';

const ROWS = [
  '#########################', // 0
  '#......gg#........SSSSS.#', // 1
  '#..BBBB......X....SSSSS.#', // 2
  '#..BFFB...........SSSSS.#', // 3
  '#..BFFB..#.....##.......#', // 4
  '#..BBBB..#.....#####..###', // 5
  '#........#......####..###', // 6
  '###...####rr###........##', // 7
  '###111####rr#55.AAAAAA.##', // 8
  '##222#####..#45.AAVVAA.##', // 9
  '##2h2#####..#35.AAVVAA.##', // 10
  '##222#####..12#.AAAAAA.##', // 11
  '##22#####..####.AAAAAA.##', // 12
  '#11######..####cc......##', // 13
  '#..#####..#####GGGGG4321#', // 14
  '#..#####..###########uuu#', // 15
  '#........############uuu#', // 16
  '#........############uuu#', // 17
  '#.TTTT.##############uuu#', // 18
  '#.TTTT......XX.........##', // 19
  '#.TTTT.................##', // 20
  '#................X.....##', // 21
  '#########################', // 22
];

const TILE = 2;
const solid = (h: number, mat: MatId): TileDef => ({ solid: { h, mat } });
const raised = (n: number): TileDef => ({ floor: n * 0.3, floorMat: 'stoneStep' });
const roofed = (y: number): TileDef => ({ roof: { y, mat: 'slateRoof' } });
const LEGEND: Record<string, TileDef> = {
  '#': solid(5, 'plaster'),
  '.': {},
  X: solid(1.2, 'crateOlive'),
  V: { ...solid(2.4, 'crateOlive'), marker: 'A' },
  F: { ...solid(1.0, 'stoneStep'), marker: 'B' },
  g: solid(0.9, 'crateOlive'),
  '1': raised(1), '2': raised(2), '3': raised(3), '4': raised(4), '5': raised(5),
  h: { ...raised(2), solid: { h: 1.6, mat: 'plaster' } },
  u: roofed(3.6),
  r: roofed(3.2),
  c: roofed(2.6),
  G: { ...raised(5), ...roofed(4.6) },
  A: { marker: 'A' },
  B: { marker: 'B' },
  T: { marker: 'T' },
  S: { marker: 'CT' },
};

/** The parsed plan (tests walk every stair edge and check reachability on it). */
export const ALLEYWAY_GRID = new Grid({ rows: ROWS, tile: TILE, legend: LEGEND, tSideTop: true, groundMat: 'street' });
const grid = ALLEYWAY_GRID;
const boxes = grid.boxes();
const center: Vec3 = [0, 0, 0];
const ffa = grid.spread(14, center);

export const ALLEYWAY: MapData = {
  id: 'alleyway',
  name: 'Alleyway',
  skyColor: 0x9cc2de,
  hasCeiling: false,
  halfExtents: { x: grid.hx - TILE, z: grid.hz - TILE },
  boxes,
  decor: [],
  tSpawns: grid.spawns('T', 6, center),
  ctSpawns: grid.spawns('CT', 6, center),
  ffaSpawns: ffa,
  playerSpawns: grid.spawns('T', 3, center),
  botSpawns: botsAt(ffa.slice(2), boxes, 5),
  buyZones: { T: grid.zone('T', 1), CT: grid.zone('CT', 1) },
  bombSites: { A: grid.zone('A', 1), B: grid.zone('B', 1) },
};
