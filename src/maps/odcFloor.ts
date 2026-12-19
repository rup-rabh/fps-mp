/**
 * ODC FLOOR — an open-plan IT office floor (44 m × 36 m), modelled on a real ODC:
 * rows of hollow 4-seat cubicle pods (thin 2.2 m partitions, desks, monitors, chairs),
 * white structural pillars, a frosted-glass conference room, vertical blinds on the
 * west windows and a mustard accent wall on the east. North = −Z.
 *
 *   N ── entry door (T spawn) ──────────────────────────────────────────────
 *   │win│ pod │ pod │ MAIN │ pod │ pod │ pod │ pod │yellow│   NW / NE cubicle wings
 *   ├─────────────── horizontal main passage (3.4 m) ───────────────────────┤
 *   │ Site B      │ pod │ PASS │ pod │ pod │   Site A: glass   │      │
 *   │ blinds bay  │ pod │ AGE  │ pod │ pod │   conference room │      │
 *   S ── ODC Group 1 exit (CT spawn) ───────────────────────────────────────
 *
 * Indoor: solid drop ceiling at 3.8 m (flashbangs bounce off it) with flat unlit LED
 * panels. No dynamic lights. Collision boxes are welded by mergeBoxes(); everything
 * else (desk tops, monitors, chairs, frames, panel faces) is decor merged per material.
 */
import type { MapBox, MapData, MatId, Vec3, Zone } from '../mapData';
import { botsAt, box, facing, mergeBoxes, spreadSpots } from './boxKit';

const HX = 22, HZ = 18, H = 3.8, WALL = 0.4; // playable half extents, ceiling height, outer wall thickness
const POD_W = 4.4, POD_D = 4.0; // 4-seat pod footprint (X × Z)
const PART_T = 0.12, PART_H = 2.2, SEMI_H = 1.15; // partitions: thickness, full and half height
const DESK_D = 0.65, DESK_H = 0.75;
const DOOR_X = -7.1; // entry (north) and exit (south) doors at the head and foot of the main passage

const solids: MapBox[] = [];
const decor: MapBox[] = [];
type Six = [number, number, number, number, number, number];
const S = (c: Six, mat: MatId) => solids.push(box(...c, mat));
const D = (c: Six, mat: MatId) => decor.push(box(...c, mat));

// ---------- shell: floor, walls, drop ceiling ----------
S([-HX - WALL, -1, -HZ - WALL, HX + WALL, 0, HZ + WALL], 'officeFloor');
S([-HX - WALL, 0, -HZ - WALL, -HX, H, HZ + WALL], 'blinds'); // west windows
S([HX, 0, -HZ - WALL, HX + WALL, H, HZ + WALL], 'accentWall'); // east mustard wall
S([-HX, 0, -HZ - WALL, HX, H, -HZ], 'officeWall');
S([-HX, 0, HZ, HX, H, HZ + WALL], 'officeWall');
S([-HX - WALL, H, -HZ - WALL, HX + WALL, H + 0.3, HZ + WALL], 'ceiling');
for (let z = -HZ + 3; z < HZ; z += 3) D([-HX, 0, z - 0.08, -HX + 0.04, H, z + 0.08], 'frame'); // window mullions
D([-HX, 0, -HZ, -HX + 0.06, 0.12, HZ], 'frame'); // sill

interface PodOpts {
  semiHeight?: 'N' | 'S'; // that end panel is 1.15 m: crouch-cover peek onto a passage
  pompom?: boolean; // orange festive pom-pom on a corner post (like the real floor)
}

/**
 * Hollow, walkable 4-seat workstation pod centred on (cx, cz), POD_W × POD_D.
 * A `+` spine and two end panels (2.2 m, 0.12 m thick) split it into 4 seats that open
 * onto the east / west aisles (1.88 m wide entrances). Each seat has a 0.75 m desk
 * against the spine with a monitor, a drawer pedestal and a chair. Panel faces
 * alternate grey-blue / mustard. Stacked pods share end panels (welded later).
 */
function addCubiclePod(cx: number, cz: number, opts: PodOpts = {}): void {
  const hw = POD_W / 2, hd = POD_D / 2, t = PART_T / 2;
  const endH = (sz: number) => (opts.semiHeight === (sz < 0 ? 'N' : 'S') ? SEMI_H : PART_H);
  // Collision: N–S spine, E–W spine, two end panels, one invisible volume for the 4 desks.
  S([cx - t, 0, cz - hd, cx + t, PART_H, cz + hd], 'cubicle');
  S([cx - hw, 0, cz - t, cx + hw, PART_H, cz + t], 'cubicle');
  for (const sz of [-1, 1]) S([cx - hw, 0, cz + sz * hd - t, cx + hw, endH(sz), cz + sz * hd + t], 'cubicle');
  S([cx - t - DESK_D, 0, cz - hd, cx + t + DESK_D, DESK_H, cz + hd], 'clip');
  // White aluminium caps and end posts.
  D([cx - 0.075, PART_H, cz - hd, cx + 0.075, PART_H + 0.04, cz + hd], 'frame');
  for (const [z, h] of [[cz, PART_H], [cz - hd, endH(-1)], [cz + hd, endH(1)]]) {
    D([cx - hw, h, z - 0.075, cx + hw, h + 0.04, z + 0.075], 'frame');
    for (const sx of [-1, 1]) D([cx + sx * hw - 0.07, 0, z - 0.07, cx + sx * hw + 0.07, h + 0.05, z + 0.07], 'frame');
  }
  if (opts.pompom) D([cx + hw - 0.08, PART_H + 0.05, cz - 0.08, cx + hw + 0.08, PART_H + 0.21, cz + 0.08], 'pompom');

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x0 = cx + sx * t, zIn = cz + sz * t, zOut = cz + sz * (hd - t), zm = (zIn + zOut) / 2;
      // Mustard face on the back (spine) of two diagonal seats, on the end panel of the other two.
      if (sx * sz > 0) D([x0, 0.02, zIn, x0 + sx * 0.012, PART_H - 0.06, zOut], 'cubicleY');
      else D([x0, 0.02, zOut, cx + sx * hw, endH(sz) - 0.06, zOut - sz * 0.012], 'cubicleY');
      // Desk: top slab, drawer pedestal at the end-panel side, side leg at the spine side.
      const xd = x0 + sx * DESK_D;
      D([x0, DESK_H - 0.04, zIn, xd, DESK_H, zOut], 'desk');
      D([x0 + sx * 0.03, 0, zOut - sz * 0.5, xd - sx * 0.03, DESK_H - 0.04, zOut - sz * 0.02], 'desk');
      D([x0, 0, zIn, xd, DESK_H - 0.04, zIn + sz * 0.04], 'desk');
      // Monitor 0.50 × 0.34 × 0.06 on a stand, flush to the spine.
      D([x0 + sx * 0.1, 0.86, zm - 0.25, x0 + sx * 0.16, 1.2, zm + 0.25], 'monitor');
      D([x0 + sx * 0.06, DESK_H, zm - 0.03, x0 + sx * 0.1, 0.86, zm + 0.03], 'monitor');
      D([x0 + sx * 0.04, DESK_H, zm - 0.12, x0 + sx * 0.24, DESK_H + 0.015, zm + 0.12], 'monitor');
      addChair(xd + sx * 0.45, zm, sx, 0);
    }
  }
}

/** Black office chair (decor); its backrest sits on the +sx (X) or +sz (Z) side, away from the desk. */
function addChair(x: number, z: number, sx: number, sz: number): void {
  D([x - 0.25, 0.44, z - 0.25, x + 0.25, 0.52, z + 0.25], 'chair');
  if (sx) D([x + sx * 0.25, 0.55, z - 0.23, x + sx * 0.32, 1.1, z + 0.23], 'chair');
  else D([x - 0.23, 0.55, z + sz * 0.25, x + 0.23, 1.1, z + sz * 0.32], 'chair');
  D([x - 0.03, 0.1, z - 0.03, x + 0.03, 0.44, z + 0.03], 'chair');
  D([x - 0.3, 0.04, z - 0.04, x + 0.3, 0.1, z + 0.04], 'chair');
  D([x - 0.04, 0.04, z - 0.3, x + 0.04, 0.1, z + 0.3], 'chair');
}

/** 1.4 m white structural pillar, floor to ceiling, with the wider capital seen on the real floor. */
function addPillar(x: number, z: number): void {
  S([x - 0.7, 0, z - 0.7, x + 0.7, H, z + 0.7], 'pillar');
  D([x - 0.95, H - 0.35, z - 0.95, x + 0.95, H, z + 0.95], 'pillar');
}

// ---------- cubicle wings (pods separated by 2.2 m walkways running N–S) ----------
// X: window walkway | -17.6 | walkway | -11 | MAIN PASSAGE (-8.8..-5.4) | -3.2 | 3.4 | 10 | 16.6 | yellow-wall walkway
const NORTH_COLS = [-17.6, -11, -3.2, 3.4, 10, 16.6];
const NORTH_ROWS = [-12, -8, -4]; // pods z -14..-2; horizontal main passage z -2..1.4
const SOUTH_COLS = [-11, -3.2, 3.4];
const SOUTH_ROWS = [3.4, 7.4]; // pods z 1.4..9.4
/** Every pod centre (tests walk into all 4 seats of each). */
export const ODC_PODS: [number, number][] = [
  ...NORTH_COLS.flatMap((x) => NORTH_ROWS.map((z): [number, number] => [x, z])),
  ...SOUTH_COLS.flatMap((x) => SOUTH_ROWS.map((z): [number, number] => [x, z])),
];
NORTH_COLS.forEach((cx, i) => NORTH_ROWS.forEach((cz, j) => addCubiclePod(cx, cz, {
  semiHeight: j === 2 && i % 2 === 1 ? 'S' : undefined, // low ends facing the passage on alternate columns
  pompom: (i + j) % 2 === 0,
})));
SOUTH_COLS.forEach((cx, i) => SOUTH_ROWS.forEach((cz, j) => addCubiclePod(cx, cz, {
  semiHeight: j === 0 && i === 1 ? 'N' : undefined,
  pompom: (i + j) % 2 === 1,
})));

// ---------- pillars ----------
// Main passage, staggered in the open crossroads and in the open band before the exit (never in
// front of a seat): together they break the straight entry → exit sightline.
addPillar(-7.6, -0.3);
addPillar(-6.6, 11.7);
addPillar(-17.6, -1.3); // horizontal passage, alternating sides
addPillar(3.4, 0.7);
addPillar(10, -1.3);
addPillar(-21.3, 2.1); // window wall, Site B's north corner
addPillar(-15.6, 5.9); // Site B flank (plant cover)
addPillar(21.3, -8.3); // by the yellow wall

// ---------- Site A: frosted-glass conference room by the yellow wall ----------
const RA = { x0: 9.6, x1: 19.4, z0: 1.4, z1: 11 }; // glass centre lines
const GT = PART_T / 2, GLASS_H = 3.2;
const glassX = (x0: number, x1: number, z: number) => S([x0 - GT, 0, z - GT, x1 + GT, GLASS_H, z + GT], 'glass');
const glassZ = (z0: number, z1: number, x: number) => S([x - GT, 0, z0 - GT, x + GT, GLASS_H, z1 + GT], 'glass');
glassX(RA.x0, 13.4, RA.z0); glassX(15.6, RA.x1, RA.z0); // (spans = DOOR_N / DOOR_E below) // doorway onto the horizontal passage
glassZ(RA.z0, 5.2, RA.x1); glassZ(7.4, RA.z1, RA.x1); // doorway onto the yellow-wall corridor
glassX(RA.x0, RA.x1, RA.z1);
glassZ(RA.z0, RA.z1, RA.x0);
for (const z of [RA.z0, RA.z1]) S([RA.x0 - GT, GLASS_H, z - GT, RA.x1 + GT, H, z + GT], 'officeWall'); // bulkheads
for (const x of [RA.x0, RA.x1]) S([x - GT, GLASS_H, RA.z0 - GT, x + GT, H, RA.z1 + GT], 'officeWall');
const DOOR_N = [13.4, 15.6], DOOR_E = [5.2, 7.4]; // doorway spans (north wall X, east wall Z)
const inDoor = (v: number, d: number[]) => v > d[0] + 0.05 && v < d[1] - 0.05;
for (let x = RA.x0; x <= RA.x1 + 1e-6; x += 1.225) { // white mullions (none across a doorway)
  for (const z of [RA.z0, RA.z1]) if (!(z === RA.z0 && inDoor(x, DOOR_N))) D([x - 0.04, 0, z - GT - 0.02, x + 0.04, GLASS_H, z + GT + 0.02], 'frame');
}
for (let z = RA.z0; z <= RA.z1 + 1e-6; z += 1.2) {
  for (const x of [RA.x0, RA.x1]) if (!(x === RA.x1 && inDoor(z, DOOR_E))) D([x - GT - 0.02, 0, z - 0.04, x + GT + 0.02, GLASS_H, z + 0.04], 'frame');
}
for (const x of DOOR_N) D([x - 0.05, 0, RA.z0 - GT - 0.02, x + 0.05, GLASS_H, RA.z0 + GT + 0.02], 'frame'); // door jambs
for (const z of DOOR_E) D([RA.x1 - GT - 0.02, 0, z - 0.05, RA.x1 + GT + 0.02, GLASS_H, z + 0.05], 'frame');
S([12.4, 0, 5.4, 16.6, DESK_H, 7.0], 'clip'); // conference table (cover)
D([12.4, DESK_H - 0.05, 5.4, 16.6, DESK_H, 7.0], 'desk');
for (const x of [12.7, 16.2]) D([x, 0, 5.6, x + 0.1, DESK_H - 0.05, 6.8], 'desk');
for (const x of [13.1, 14.5, 15.9]) { addChair(x, 4.85, 0, -1); addChair(x, 7.55, 0, 1); }

// ---------- Site B: open bench workstations along the window blinds ----------
for (const z of [5.65, 9.25]) {
  S([-20.4, 0, z - 0.65, -18.6, DESK_H, z + 0.65], 'clip'); // back-to-back bench pair
  S([-20.4, 0, z - 0.06, -18.6, SEMI_H, z + 0.06], 'cubicle'); // 1.15 m privacy divider
  D([-20.4, SEMI_H, z - 0.075, -18.6, SEMI_H + 0.04, z + 0.075], 'frame');
  for (const sz of [-1, 1]) {
    D([-20.4, DESK_H - 0.04, z + sz * 0.06, -18.6, DESK_H, z + sz * 0.65], 'desk');
    D([-20.3, 0, z + sz * 0.1, -19.8, DESK_H - 0.04, z + sz * 0.6], 'desk');
    for (const x of [-19.95, -19.05]) {
      D([x - 0.25, 0.86, z + sz * 0.1, x + 0.25, 1.2, z + sz * 0.16], 'monitor');
      addChair(x, z + sz * 1.1, 0, sz);
    }
  }
}

// ---------- doors, ceiling LEDs and bands ----------
for (const zFace of [-HZ, HZ]) { // double doors: entry (north) and ODC Group 1 exit (south)
  const zIn = zFace - Math.sign(zFace) * 0.03, w = 1.25;
  for (const leaf of [-1, 1]) D([DOOR_X + leaf * 0.015, 0, zFace, DOOR_X + leaf * (w + 0.015), 2.4, zIn], 'door');
  D([DOOR_X - w - 0.15, 2.4, zFace, DOOR_X + w + 0.15, 2.55, zIn], 'frame');
  for (const s of [-1, 1]) D([DOOR_X + s * (w + 0.015), 0, zFace, DOOR_X + s * (w + 0.15), 2.4, zIn], 'frame');
}
const BANDS = [-9.6, 0, 9.6]; // darker acoustic bands across the ceiling
for (const z of BANDS) D([-HX, H - 0.012, z - 0.6, HX, H, z + 0.6], 'ceilingBand');
for (let x = -20.4; x <= 20.5; x += 2.4) {
  for (let z = -16.8; z <= 16.9; z += 2.4) {
    if (BANDS.some((b) => Math.abs(z - b) < 1.1)) continue;
    D([x - 0.3, H - 0.02, z - 0.3, x + 0.3, H, z + 0.3], 'led');
  }
}

// ---------- spawns, zones ----------
const boxes = mergeBoxes(solids);
const zone = (x0: number, z0: number, x1: number, z1: number): Zone => ({ min: [x0, -0.5, z0], max: [x1, 3, z1] });
const spot = (x: number, z: number) => facing([x, 0, z] as Vec3);
/**
 * Spawn spots in the entry lobby (T) and the exit lobby (CT), chosen so that no T spawn
 * has a line of sight to any CT spawn, standing or crouched: the staggered main-passage
 * pillars and the pod rows block every line. Verified by `npm run test:maps`.
 */
const T_SPAWNS = [spot(-7.1, -15.5), spot(-7.1, -17.3), spot(-5.3, -15.5), spot(-8.9, -15.5), spot(-5.3, -17.3), spot(-8.9, -17.3)];
const CT_SPAWNS = [spot(-7.1, 15.5), spot(-7.1, 17.3), spot(-8.9, 15.5), spot(-8.9, 17.3), spot(-4.4, 15.5), spot(-10.7, 15.5)];
const ffa = spreadSpots(boxes, HX, HZ, 14);

export const ODC_FLOOR: MapData = {
  id: 'odc',
  name: 'ODC Floor',
  skyColor: 0xd9dcde, // indoor: only used for fog
  hasCeiling: true,
  halfExtents: { x: HX, z: HZ },
  boxes,
  decor,
  tSpawns: T_SPAWNS,
  ctSpawns: CT_SPAWNS,
  ffaSpawns: ffa,
  playerSpawns: T_SPAWNS.slice(0, 3),
  botSpawns: botsAt(ffa.slice(2), boxes, 5),
  buyZones: { T: zone(-13.5, -17.95, -0.7, -14.1), CT: zone(-13.5, 14.1, -0.7, 17.95) },
  bombSites: { A: zone(RA.x0 + 0.15, RA.z0 + 0.15, RA.x1 - 0.15, RA.z1 - 0.15), B: zone(-21.6, 3.0, -16.6, 11.6) },
};
