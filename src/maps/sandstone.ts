/**
 * SANDSTONE — compact outdoor desert-stone defusal map (26 × 24 tiles of 2 m
 * = 52 m × 48 m). North is up in the plan; T spawn is south (-Z).
 *
 *   T spawn ─┬─ east → A LONG (double-door choke, corner crates) → stairs up → SITE A (raised 0.9 m)
 *            ├─ north → MID (offset double doors) ─ stairs up → CATWALK / A SHORT (1.5 m) → drops onto A
 *            │                                    └─ west → mid-to-B connector
 *            └─ west → B TUNNELS (roofed at 3.6 m) → SITE B courtyard
 *   CT spawn (north-east): steps straight up onto A, corridor + door west to B.
 *
 *   #  sandstone wall 5 m     .  sand        X  wooden crate 1.1 m     D  dark wood door post 3.2 m
 *   1–5  raised stone floor, n × 0.3 m (stairs: every step ≤ 0.3 m)   u  tunnel floor (roof at 3.6 m)
 *   A  site A (0.9 m)   K  crate on site A   B  site B   T  T spawn + buy   S  CT spawn + buy
 */
import type { MapData, MatId, Vec3 } from '../mapData';
import { Grid, botsFrom, type TileDef } from './grid';

const ROWS = [
  '##########################',
  '#X.......D....SSSS123333K#',
  '#X............SSSS1233333#',
  '#..BBBB..D....SSSS123AAA3#',
  '#..BBBB..#####SSSS123AAA3#',
  '#..BBBB..#..........3AAA3#',
  '#...................3AAA3#',
  '#X........#...#5555533333#',
  '#.......X##...#5555533333#',
  '###uuu#####...#55###3333K#',
  '##uuuu#####D..D55####2222#',
  '##uuuu####.....55####1111#',
  '##Xuuu####.....4#####....#',
  '##uuuu####.....3#####X...#',
  '##uuuu####.....2#####....#',
  '##uuuu####.....1#####....#',
  '##uuuu####......#####D..D#',
  '##uuuu####......#####....#',
  '##uuuu####......#####....#',
  '##uuuu####......#####...X#',
  '#........TTTTTTTT........#',
  '#........TTTTTTTT........#',
  '#........TTTTTTTT........#',
  '##########################',
];

const TILE = 2;
const STEP = 0.3;
const raised = (n: number): TileDef => ({ floor: +(n * STEP).toFixed(2), floorMat: 'stoneStep' });
const solid = (h: number, mat: MatId): TileDef => ({ solid: { h, mat } });
const LEGEND: Record<string, TileDef> = {
  '#': solid(5, 'sandstone'),
  X: solid(1.1, 'wood'),
  D: solid(3.2, 'wood'),
  '.': {},
  u: { roof: { y: 3.6, mat: 'roof' } },
  '1': raised(1), '2': raised(2), '3': raised(3), '4': raised(4), '5': raised(5),
  A: { ...raised(3), marker: 'A' },
  K: { ...raised(3), solid: { h: 2.0, mat: 'wood' } },
  B: { marker: 'B' },
  T: { marker: 'T' },
  S: { marker: 'CT' },
};

const grid = new Grid({ rows: ROWS, tile: TILE, legend: LEGEND, tSideTop: false, groundMat: 'sand' });
const boxes = grid.boxes();
const center: Vec3 = [0, 0, 0];
const ffa = grid.spread(14, center);

export const SANDSTONE: MapData = {
  id: 'sandstone',
  name: 'Sandstone',
  skyColor: 0x87b5d9,
  hasCeiling: false,
  halfExtents: { x: grid.hx - TILE, z: grid.hz - TILE },
  boxes,
  decor: [],
  tSpawns: grid.spawns('T', 6, center),
  ctSpawns: grid.spawns('CT', 6, center),
  ffaSpawns: ffa,
  playerSpawns: grid.spawns('T', 3, center),
  botSpawns: botsFrom(ffa.slice(2), 5),
  buyZones: { T: grid.zone('T', 1), CT: grid.zone('CT', 1) },
  bombSites: { A: grid.zone('A', 1), B: grid.zone('B', 1) },
};
