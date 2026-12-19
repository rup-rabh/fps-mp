/**
 * ODC 2 (8L: Andy's Town) — a roomy 60 m × 50 m office floor drawn from the player's own
 * floor sketch: enclosed 4-seat cubicle bays with 2.9 m walls (taller than a jumping
 * player's eye, 2.875 m), a Big Glass Wall of vertical blinds on the west, the mustard
 * wall on the east, a frosted-glass meeting room and a glass corner bay. North = −Z.
 *
 *   N ── CT lobby (north corridor) ───────────────────────────── glass corner bay ─┐
 *   │ Big  │ Site B  │ bay │ bay │ MID  │ bay │ (plaza) │ bay │ bay │ yellow   │
 *   │ Glass│ bench   │ bay │ bay │ CORR │ Meeting room │ bay │ bay │ wall     │
 *   │ Wall │ bay     │ bay │ bay │ IDOR │ (Site A)     │ bay │ bay │ flank    │
 *   ├────────────── wide horizontal main passage (4 m) ───────────────────────┤
 *   │       │ bay │ bay │ bay │ bay │      SE benches (open, low cover)    │
 *   │         │ bay │ bay │ bay │ bay ← "I was here" (south-east bay)        │
 *   S ── T lobby (south perimeter / back flank corridor) ─────────────────────┘
 *
 * Indoor: solid drop ceiling at 4.2 m, flat unlit LED panels, no dynamic lights.
 */
import type { MapData, Vec3, Zone } from '../mapData';
import { botsAt, facing, mergeBoxes, spreadSpots } from './boxKit';
import { Builder } from './odcProps';

export const ODC2_WALL_H = 2.9;
const HX = 30, HZ = 25, H = 4.2, WALL = 0.4; // half extents, ceiling, outer wall thickness
const BAY_W = 5.2, BAY_D = 4.8, WT = 0.14, WH = ODC2_WALL_H, DOOR = 1.6; // cubicle bay
const DESK_D = 0.65, DESK_H = 0.75;
type Side = 'N' | 'S' | 'E' | 'W';
const OPP: Record<Side, Side> = { N: 'S', S: 'N', E: 'W', W: 'E' };

const b = new Builder();
/** Every cubicle bay: centre and doorway sides (tests walk into each one). */
export const ODC2_BAYS: { cx: number; cz: number; doors: Side[] }[] = [];
const { S, D } = b;

// ---------- shell ----------
S([-HX - WALL, -1, -HZ - WALL, HX + WALL, 0, HZ + WALL], 'officeFloor');
S([-HX - WALL, 0, -HZ - WALL, -HX, H, HZ + WALL], 'blinds'); // Big Glass Wall
S([HX, 0, -HZ - WALL, HX + WALL, H, HZ + WALL], 'accentWall'); // mustard wall
S([-HX, 0, -HZ - WALL, HX, H, -HZ], 'officeWall');
S([-HX, 0, HZ, HX, H, HZ + WALL], 'officeWall');
S([-HX - WALL, H, -HZ - WALL, HX + WALL, H + 0.3, HZ + WALL], 'ceiling');
for (let z = -HZ + 3; z < HZ; z += 3) D([-HX, 0, z - 0.08, -HX + 0.04, H, z + 0.08], 'frame'); // window mullions
D([-HX, 0, -HZ, -HX + 0.06, 0.12, HZ], 'frame');
b.doubleDoor(2, -HZ, 1); // CT entrance (north)
b.doubleDoor(-2, HZ, -1); // T entrance (south)

interface BayOpts {
  door: Side; // 1.6 m doorway onto this aisle
  passThrough?: boolean; // second doorway on the opposite side (flank / rotate through the bay)
  flip?: boolean; // swap which faces are mustard
  pompom?: boolean;
}

/**
 * Enclosed, inward-facing 4-seat cubicle bay centred on (cx, cz): BAY_W × BAY_D outer walls
 * (0.14 m thick, 2.9 m tall) with a 1.6 m doorway (two with passThrough). Four white L-shaped
 * corner desks (0.75 m, 0.65 m deep) sit in the inside corners; the middle (≈3.6 m × 3.2 m)
 * stays open. Outer N/S faces are mustard and E/W grey-blue (inside: the reverse), with white caps
 * and posts. Desk arms stop 0.11 m short of the doorway so entering never snags.
 */
function addCubicleBay(cx: number, cz: number, o: BayOpts): void {
  const hw = BAY_W / 2, hd = BAY_D / 2;
  const doors = new Set<Side>([o.door, ...(o.passThrough ? [OPP[o.door]] : [])]);
  ODC2_BAYS.push({ cx, cz, doors: [...doors] });
  const sides: [Side, boolean, number, number][] = [['N', true, cz - hd, 1], ['S', true, cz + hd, -1], ['W', false, cx - hw, 1], ['E', false, cx + hw, -1]];
  for (const [side, alongX, at, inw] of sides) {
    const c = alongX ? cx : cz, half = alongX ? hw : hd;
    const runs = doors.has(side) ? [[c - half, c - DOOR / 2], [c + DOOR / 2, c + half]] : [[c - half, c + half]];
    const yellowOut = alongX !== !!o.flip;
    const face = (u0: number, u1: number, a: number, a1: number, y0: number, y1: number, mat: 'cubicle' | 'cubicleY' | 'frame', solid = false) =>
      (solid ? S : D)(alongX ? [u0, y0, a, u1, y1, a1] : [a, y0, u0, a1, y1, u1], mat);
    for (const [u0, u1] of runs) {
      face(u0, u1, at, at + inw * WT, 0, WH, 'cubicle', true);
      if (yellowOut) face(u0, u1, at, at - inw * 0.012, 0.02, WH - 0.05, 'cubicleY');
      else face(u0, u1, at + inw * WT, at + inw * (WT + 0.012), 0.02, WH - 0.05, 'cubicleY');
      face(u0, u1, at - inw * 0.01, at + inw * (WT + 0.01), WH, WH + 0.04, 'frame');
    }
    const mid = at + (inw * WT) / 2;
    for (const u of [c - half, c + half, ...(doors.has(side) ? [c - DOOR / 2, c + DOOR / 2] : [])]) {
      const p = Math.min(Math.max(u, c - half + 0.08), c + half - 0.08);
      face(p - 0.08, p + 0.08, mid - 0.08, mid + 0.08, 0, WH + 0.05, 'frame');
    }
  }
  if (o.pompom) D([cx + hw - 0.16, WH + 0.05, cz - hd, cx + hw, WH + 0.21, cz - hd + 0.16], 'pompom');
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) { // L-shaped corner desk
      const xc = cx + sx * (hw - WT), zc = cz + sz * (hd - WT);
      for (const [ax, az] of [[1.55, DESK_D], [DESK_D, 1.35]]) {
        S([xc - sx * ax, 0, zc - sz * az, xc, DESK_H, zc], 'clip');
        D([xc - sx * ax, DESK_H - 0.04, zc - sz * az, xc, DESK_H, zc], 'desk');
      }
      D([xc - sx * 1.5, 0, zc - sz * 0.6, xc - sx * 1.05, DESK_H - 0.04, zc - sz * 0.05], 'desk'); // pedestal
      const mx = xc - sx * 0.95;
      D([mx - 0.25, 0.86, zc - sz * 0.16, mx + 0.25, 1.2, zc - sz * 0.1], 'monitor');
      D([mx - 0.03, DESK_H, zc - sz * 0.12, mx + 0.03, 0.86, zc - sz * 0.08], 'monitor');
      b.chair(xc - sx * 0.95, zc - sz * 1.1, 0, -sz);
    }
  }
}

// ---------- North-West wing: 2 × 3 bays (x −17, −8.8) beside Site B ----------
const ROWS_N = [-18, -10.2, -2.4]; // bays z −20.4..−15.6 / −12.6..−7.8 / −4.8..0 (aisles 3 m)
addCubicleBay(-17, ROWS_N[0], { door: 'W', pompom: true });
addCubicleBay(-17, ROWS_N[1], { door: 'W', passThrough: true, flip: true });
addCubicleBay(-17, ROWS_N[2], { door: 'S' });
addCubicleBay(-8.8, ROWS_N[0], { door: 'E', passThrough: true, flip: true });
addCubicleBay(-8.8, ROWS_N[1], { door: 'E', pompom: true });
addCubicleBay(-8.8, ROWS_N[2], { door: 'S', flip: true });
// Central vertical corridor x −6.2..−2.6: two staggered pillars, overlapping so no straight lane remains.
b.pillar(-5.15, -14.1, 1.5, H);
b.pillar(-3.85, -6.3, 1.5, H);

// ---------- North-East wing: meeting room (Site A) at the inner corner, bays around it ----------
const ROOM = { x0: -1.4, z0: -7, x1: 6.6, z1: 0 }; // 8 m × 7 m
b.glassRoom(ROOM.x0, ROOM.z0, ROOM.x1, ROOM.z1, 3.4, H, [['W', -4.6, -2.4], ['S', 4.0, 6.2]]);
S([1.0, 0, -4.3, 4.2, DESK_H, -2.7], 'clip'); // conference table (cover)
D([1.0, DESK_H - 0.05, -4.3, 4.2, DESK_H, -2.7], 'desk');
for (const x of [1.3, 3.8]) D([x, 0, -4.1, x + 0.1, DESK_H - 0.05, -2.9], 'desk');
for (const x of [1.6, 2.6, 3.6]) { b.chair(x, -4.85, 0, -1); b.chair(x, -2.15, 0, 1); }
addCubicleBay(3.0, ROWS_N[0], { door: 'S', passThrough: true }); // CT lobby → plaza north of the room
for (const [cx, doors] of [[12, ['W', 'W', 'S']], [19.8, ['E', 'W', 'S']]] as const) {
  doors.forEach((door, j) => addCubicleBay(cx, ROWS_N[j], { door, passThrough: cx === 12 && j === 1, flip: j % 2 === 1, pompom: j === 0 }));
}
b.glassRoom(25.4, -HZ, HX, -15, 3.4, H, [['W', -21.5, -19.5], ['S', 26.8, 28.8]], 'NE'); // frosted-glass corner bay
b.bench(27.7, -18.5, 3.0);

// ---------- Site B: open bench bay along the Big Glass Wall ----------
b.bench(-24.5, -14.2, 3.3);
b.bench(-24.5, -9.0, 3.3);
b.pillar(-21.6, -4.6, 1.5, H); // flanks Site B
for (const z of [-22, -3, 8, 20]) b.pillar(-29.25, z, 1.5, H); // structural pillars on the glass wall
b.pillar(-26, 2, 1.5, H); // break the glass-wall lane at the passage
b.pillar(29.25, -6, 1.5, H); // yellow wall
b.pillar(24.4, 2, 1.5, H); // break the yellow-wall lane at the passage
b.pillar(23.15, -10.2, 1.5, H); // ...and in the NE walkway
b.pillar(-27.4, -19.0, 1.5, H); // NW corner, north of Site B
S([-HX, 0, -HZ, -23.4, H, -21.6], 'officeWall'); // NW store room (closes the glass-wall lane)
b.doubleDoor(-25.4, -21.6, 1);
b.pillar(25.8, 15.5, 1.5, H); // SE corner of the yellow-wall flank
for (const [x, z] of [[-27.3, 18.6], [22.6, 18.4], [28.4, 18]]) b.pillar(x, z, 1.5, H); // T lobby corners
b.pillar(-22.4, -20.6, 1.5, H);

// ---------- wide horizontal main passage z 0..4: staggered pillars + low wings ----------
b.pillar(-12.9, 0.75, 1.5, H);
b.pillar(16.1, 0.75, 1.5, H);
b.pillar(-8.0, 3.25, 1.5, H);
b.pillar(1.0, 3.25, 1.5, H);
b.lowWall(-18, 2, 2.4, true);
b.lowWall(8.0, 2, 2.4, true);

// ---------- South wing: 4 × 2 staggered bays; SE open benches by the yellow wall ----------
const S1 = 6.4, S2 = 15; // bay rows z 4..8.8 and 12.6..17.4
addCubicleBay(-21.5, S1, { door: 'N', pompom: true });
addCubicleBay(-12.5, S1, { door: 'N', flip: true });
addCubicleBay(-3.5, S1, { door: 'S' });
addCubicleBay(5.5, S1, { door: 'N', flip: true, pompom: true });
addCubicleBay(-17, S2, { door: 'S', passThrough: true, flip: true });
addCubicleBay(-8, S2, { door: 'S' });
addCubicleBay(1, S2, { door: 'E', passThrough: true, flip: true }); // flank along the row (E + W)
addCubicleBay(10, S2, { door: 'N', pompom: true }); // the south-east bay ("I was here")
b.glassRoom(13.4, 5.5, 16.6, 9.5, 3.4, H, [['S', 14.3, 15.7]]); // frosted phone booth (blocks the SE lane)
b.chair(15, 6.6, 0, -1);
b.bench(21.6, 7.5, 3.3);
b.bench(21.6, 13.6, 3.3);
b.pillar(17.6, 13.0, 1.5, H);
b.pillar(26.6, 10.5, 1.5, H);
b.lowWall(15, 13.5, 2.4, false);
b.pillar(-27.6, 13, 1.5, H); // Big Glass Wall lane: staggered with the passage pillar
b.pillar(-24, 11, 1.5, H);
b.ceiling(HX, HZ, H, [-14.1, 2, 10.7]);

// ---------- spawns, zones ----------
const boxes = mergeBoxes(b.solids);
const zone = (x0: number, z0: number, x1: number, z1: number): Zone => ({ min: [x0, -0.5, z0], max: [x1, 3, z1] });
const spot = (x: number, z: number) => facing([x, 0, z] as Vec3);
/** Chosen so no T spawn sees any CT spawn, crouched, standing or at the top of a jump (test:maps). */
const T_SPAWNS = [spot(-2, 21), spot(-4, 22.5), spot(0, 22.5), spot(-6, 21), spot(2, 21), spot(-2, 23.6)];
const CT_SPAWNS = [spot(2, -22.6), spot(0, -23.6), spot(4, -23.6), spot(-2, -22.6), spot(6, -22.6), spot(8, -23.6)];
const ffa = spreadSpots(boxes, HX, HZ, 16);

export const ODC2: MapData = {
  id: 'odc2',
  name: "ODC 2 (8L: Andy's Town)",
  skyColor: 0xd9dcde, // indoor: only used for fog
  hasCeiling: true,
  halfExtents: { x: HX, z: HZ },
  boxes,
  decor: b.decor,
  tSpawns: T_SPAWNS,
  ctSpawns: CT_SPAWNS,
  ffaSpawns: ffa,
  playerSpawns: T_SPAWNS.slice(0, 3),
  botSpawns: botsAt(ffa.slice(2), boxes, 5),
  buyZones: { T: zone(-12, 17.6, 8, 24.9), CT: zone(-6, -24.9, 10, -20.6) },
  bombSites: { A: zone(ROOM.x0 + 0.15, ROOM.z0 + 0.15, ROOM.x1 - 0.15, ROOM.z1 - 0.15), B: zone(-28.3, -17, -20.4, -6) },
};
