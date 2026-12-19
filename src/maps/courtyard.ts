/**
 * COURTYARD — sunlit Mediterranean mid-control defusal map (28 × 25 tiles of 2 m = 56 m × 50 m).
 * An original layout: north is up, east is right. Ts spawn east, CTs west.
 *
 *   T spawn ─┬─ north corridor → ROOFED HALL (3.6 m) → steps up → B BALCONY (0.9 m) → drop into SITE B
 *            ├─ west door → MID PLAZA (centre pillar, crates) ─┬─ north-west: SHORT LANE → Site B
 *            │                                               └─ south-west: CONNECTOR → Site A
 *            └─ south → A MAIN → wide RAMP up into SITE A; side stairs up to the A WALKWAY (1.5 m)
 *   CT spawn: two doorways north into B, arch steps south onto A, stairs up to the CT WINDOW
 *             (1.2 m platform behind a 1 m sill overlooking mid).
 *
 *   #  stucco wall 5 m    P  terracotta pillar 5 m    .  cobbles    X  crate 1.2 m    x/V  crate stack / van 2.2 m
 *   1–5  raised terracotta-tiled floor, n × 0.3 m (stairs, every step 0.3 m)   u  roofed hall (slab at 3.6 m)
 *   p  window sill (1.2 m floor, wall to 2.2 m)   a  site A (0.6 m)   K / Q  crate / tall stack on site A
 *   B  site B    T  T spawn + buy    S  CT spawn + buy
 */
import type { MapData, MatId, Vec3 } from '../mapData';
import { botsAt } from './boxKit';
import { Grid, type TileDef } from './grid';

const ROWS = [
  '############################', // 0
  '#........################..#', // 1
  '#.BBBBBB.33321uuuuuuuuuuu..#', // 2
  '#.BBBVVB.33321uuuuuuuuuuu..#', // 3
  '#.BBBBBB.################..#', // 4
  '#.BXBBBB.################..#', // 5
  '#............############..#', // 6
  '##.#.#######.############..#', // 7
  '#....#####.........###.....#', // 8
  '#....#444p..X......###.....#', // 9
  '#SSS.#444p.......x.###.TTT.#', // 10
  '#SSS.#444p....P....#...TTT.#', // 11
  '#SSS.#444#....P....#...TTT.#', // 12
  '#SSS.##3##.............TTT.#', // 13
  '#....##2##.x....X......TTT.#', // 14
  '#......1##.........#.......#', // 15
  '#....#####.........#.......#', // 16
  '#P11P#####1##########......#', // 17
  '#222222222255555555554321..#', // 18
  '#22aaaaaQ2221..............#', // 19
  '#22aaKKaa2221..X...........#', // 20
  '#22aaaaaa2221......x.......#', // 21
  '#22Kaaaaa2221..............#', // 22
  '#2222222222#################', // 23
  '############################', // 24
];

const TILE = 2;
const solid = (h: number, mat: MatId): TileDef => ({ solid: { h, mat } });
const raised = (n: number): TileDef => ({ floor: n * 0.3, floorMat: 'terracotta' });
const LEGEND: Record<string, TileDef> = {
  '#': solid(5, 'stucco'),
  P: solid(5, 'terracotta'),
  '.': {},
  X: solid(1.2, 'crateDark'),
  x: solid(2.2, 'crateDark'),
  V: { ...solid(2.2, 'crateDark'), marker: 'B' },
  u: { roof: { y: 3.6, mat: 'terracotta' } },
  '1': raised(1), '2': raised(2), '3': raised(3), '4': raised(4), '5': raised(5),
  p: { ...raised(4), solid: { h: 2.2, mat: 'stucco' } },
  a: { ...raised(2), marker: 'A' },
  K: { ...raised(2), solid: { h: 1.8, mat: 'crateDark' } },
  Q: { ...raised(2), solid: { h: 2.8, mat: 'crateDark' } },
  B: { marker: 'B' },
  T: { marker: 'T' },
  S: { marker: 'CT' },
};

/** The parsed plan (tests walk every stair edge and check reachability on it). */
export const COURTYARD_GRID = new Grid({ rows: ROWS, tile: TILE, legend: LEGEND, tSideTop: true, groundMat: 'cobble' });
const grid = COURTYARD_GRID;
const boxes = grid.boxes();
const center: Vec3 = [0, 0, 0];
const ffa = grid.spread(14, center);

export const COURTYARD: MapData = {
  id: 'courtyard',
  name: 'Courtyard',
  skyColor: 0x87b8de,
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
