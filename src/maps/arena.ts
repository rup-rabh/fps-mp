/**
 * ARENA — the original symmetric 3-lane greybox (left lane / mid / right lane)
 * with connectors in the middle and open rotation paths behind each spawn.
 * Layout unchanged from the single-map version.
 */
import type { MapBox, MapData, MatId, SpawnPoint, Vec3 } from '../mapData';

const HX = 24; // half-width (x)
const HZ = 40; // half-length (z)
const WALL_H = 6;

/** Box from center-x, base-y, center-z and full sizes. */
function box(cx: number, y: number, cz: number, sx: number, sy: number, sz: number, mat: MatId): MapBox {
  return { min: [cx - sx / 2, y, cz - sz / 2], max: [cx + sx / 2, y + sy, cz + sz / 2], mat };
}

const mirrorX = (b: MapBox): MapBox => ({ min: [-b.max[0], b.min[1], b.min[2]], max: [-b.min[0], b.max[1], b.max[2]], mat: b.mat });
const mirrorZ = (b: MapBox): MapBox => ({ min: [b.min[0], b.min[1], -b.max[2]], max: [b.max[0], b.max[1], -b.min[2]], mat: b.mat });

/** Geometry for the +X/+Z quadrant; mirrored into all four quadrants. */
const QUADRANT: MapBox[] = [
  box(8, 0, 17, 1, 5, 22, 'wall'), // lane divider (z 6..28), gap at mid = connector
  box(5.25, 0, 20, 4.5, 5, 1, 'wall'), // mid doorway jamb (6 m wide door)
  box(16, 0, 14, 2, 2, 2, 'crate'), // side-lane crate stack
  box(16.5, 2, 14.5, 1, 1, 1, 'crate'),
  box(18.5, 0, 13.5, 1, 1, 1, 'crate'), // step crate (jumpable)
  box(20, 0, 4, 1, 2.5, 4, 'wall'), // side-lane pillar near connector
  box(4, 0, 34, 2, 1.4, 1, 'cover'), // spawn cover
  box(20, 0, 30, 3, 1, 1.2, 'cover'), // side-lane low cover near spawn
];

/** Geometry for the +Z half on the centerline; mirrored front/back. */
const HALF_Z: MapBox[] = [box(0, 0, 13, 3, 1, 1, 'cover')]; // mid low wall (jumpable)

const SHELL: MapBox[] = [
  box(0, -1, 0, HX * 2, 1, HZ * 2, 'floor'),
  box(0, 0, HZ + 0.5, HX * 2 + 2, WALL_H, 1, 'wall'),
  box(0, 0, -HZ - 0.5, HX * 2 + 2, WALL_H, 1, 'wall'),
  box(HX + 0.5, 0, 0, 1, WALL_H, HZ * 2, 'wall'),
  box(-HX - 0.5, 0, 0, 1, WALL_H, HZ * 2, 'wall'),
  box(0, 0, 0, 2.5, 1.1, 2.5, 'crate'), // dead-center crate
];

const T_SPAWNS: SpawnPoint[] = [-12, -6, 0, 6, 12].flatMap((x) => [
  { pos: [x, 0, -36] as Vec3, yaw: Math.PI },
  { pos: [x + 3, 0, -32] as Vec3, yaw: Math.PI },
]).filter((s) => Math.abs(s.pos[0]) <= 20);
const CT_SPAWNS: SpawnPoint[] = T_SPAWNS.map((s) => ({ pos: [-s.pos[0], 0, -s.pos[2]] as Vec3, yaw: 0 }));
const MID_SPAWNS: SpawnPoint[] = [
  { pos: [16, 0, 0], yaw: Math.PI / 2 },
  { pos: [-16, 0, 0], yaw: -Math.PI / 2 },
  { pos: [0, 0, 26], yaw: 0 },
  { pos: [0, 0, -26], yaw: Math.PI },
  { pos: [20, 0, 20], yaw: 0 },
  { pos: [-20, 0, -20], yaw: Math.PI },
];

const quad = QUADRANT.flatMap((b) => [b, mirrorX(b)]).flatMap((b) => [b, mirrorZ(b)]);
const half = HALF_Z.flatMap((b) => [b, mirrorZ(b)]);

export const ARENA: MapData = {
  id: 'arena',
  name: 'Arena',
  skyColor: 0x9db4c8,
  hasCeiling: false,
  halfExtents: { x: HX, z: HZ },
  boxes: [...SHELL, ...quad, ...half],
  decor: [],
  tSpawns: T_SPAWNS,
  ctSpawns: CT_SPAWNS,
  ffaSpawns: [...T_SPAWNS.slice(0, 4), ...CT_SPAWNS.slice(0, 4), ...MID_SPAWNS],
  playerSpawns: [
    { pos: [0, 0, -34], yaw: Math.PI },
    { pos: [-16, 0, -34], yaw: Math.PI },
    { pos: [16, 0, -34], yaw: Math.PI },
  ],
  botSpawns: [
    { pos: [0, 0, 24], strafeAxis: null, strafeRange: 0, strafeSpeed: 0 }, // mid, behind doorway
    { pos: [0, 0, 8], strafeAxis: 'x', strafeRange: 5, strafeSpeed: 5 }, // mid, strafing
    { pos: [-16, 0, 20], strafeAxis: 'x', strafeRange: 4, strafeSpeed: 4 }, // left lane, strafing
    { pos: [16, 0, 26], strafeAxis: null, strafeRange: 0, strafeSpeed: 0 }, // right lane, holding
    { pos: [12, 0, 0], strafeAxis: 'z', strafeRange: 4, strafeSpeed: 3 }, // right connector, peeking
  ],
  // Sites sit in the side lanes on the CT (+Z) half; flat open floor, clear of crates and cover.
  bombSites: {
    A: { min: [-22, -0.5, 16], max: [-11, 3, 26] }, // left lane
    B: { min: [11, -0.5, 16], max: [22, 3, 26] }, // right lane
  },
  buyZones: {
    T: { min: [-HX, -0.5, -HZ], max: [HX, 3, -28] },
    CT: { min: [-HX, -0.5, 28], max: [HX, 3, HZ] },
  },
};
