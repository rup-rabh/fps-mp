/**
 * ODC 2 (8L: Andy's Town) checks, run by `npm run test:maps` after tests/maps.test.ts
 * (which already validates bounds, spawns, buy zones and sites of every map, odc2 included):
 *   - a jump's peak eye stays below the 2.9 m cubicle walls; jumping reveals nothing over them
 *   - zero T-spawn → CT-spawn (and T-lobby → CT-lobby) sight lines, crouched / standing / jumping
 *   - every bay, site, spawn reachable with 1.3 m clearance; walking in through every doorway never snags
 *   - flashbangs bounce off the 2.9 m walls and the 4.2 m ceiling without tunnelling
 */
import { MAP_IDS, MAPS, ODC2 } from '../src/maps';
import { ODC2_BAYS, ODC2_WALL_H } from '../src/maps/odc2';
import { isClear } from '../src/maps/boxKit';
import type { MapBox, Vec3, Zone } from '../src/mapData';
import { castRay } from '../src/hitscan';
import { PlayerController, NO_INPUT } from '../src/playerController';
import { FLASH, stepGrenade, throwGrenade, viewForward } from '../src/flashbang';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };
const M = ODC2;

check('odc2_registered', MAP_IDS.includes('odc2') && MAPS.odc2.name === "ODC 2 (8L: Andy's Town)" && ODC2_BAYS.length >= 20, ODC2_BAYS.length);

// ---------- jump height vs the 2.9 m walls ----------
const floor: MapBox = { min: [-20, -1, -20], max: [20, 0, 20], mat: 'floor' };
const jumper = new PlayerController([floor]);
jumper.spawn({ pos: [0, 0, 0], yaw: 0 });
for (let i = 0; i < 5; i++) jumper.fixedUpdate(NO_INPUT, 1 / 60);
let peakEye = 0;
for (let i = 0; i < 90; i++) {
  jumper.fixedUpdate({ ...NO_INPUT, jump: i === 0 }, 1 / 60);
  peakEye = Math.max(peakEye, jumper.eyePosition(1)[1]);
}
check('jump_peak_eye_below_cubicle_walls', peakEye > 2.5 && peakEye < ODC2_WALL_H, { peakEye, wall: ODC2_WALL_H });

const HEIGHTS: [number, number][] = [[1.05, 1.05], [1.65, 1.65], [1.65, 1.05], [1.05, 1.65], [2.75, 2.75], [peakEye, peakEye], [peakEye, 1.65], [1.65, peakEye]];
const seesAt = (a: Vec3, b: Vec3, ha: number, hb: number, boxes: readonly MapBox[] = M.boxes) => {
  const o: Vec3 = [a[0], ha, a[2]], e: Vec3 = [b[0], hb, b[2]];
  const d: Vec3 = [e[0] - o[0], e[1] - o[1], e[2] - o[2]], len = Math.hypot(...d);
  return !castRay(o, d.map((v) => v / len) as Vec3, len, boxes, []);
};
const sees = (a: Vec3, b: Vec3) => HEIGHTS.some(([ha, hb]) => seesAt(a, b, ha, hb));

// ---------- spawn and lobby sight lines ----------
const spawnPairs = M.tSpawns.flatMap((t) => M.ctSpawns.filter((c) => sees(t.pos, c.pos)).map((c) => `${t.pos}→${c.pos}`));
check('odc2_no_los_tspawn_to_ctspawn_incl_jump', spawnPairs.length === 0, spawnPairs.slice(0, 4));
const grid = (z: Zone, step: number): Vec3[] => {
  const out: Vec3[] = [];
  for (let x = z.min[0] + 0.5; x <= z.max[0] - 0.5; x += step) for (let zz = z.min[2] + 0.5; zz <= z.max[2] - 0.5; zz += step) out.push([x, 0, zz]);
  return out;
};
const lobby = grid(M.buyZones.T, 1).flatMap((t) => grid(M.buyZones.CT, 1).filter((c) => sees(t, c)).map((c) => `${t}→${c}`));
check('odc2_no_los_t_buyzone_to_ct_buyzone', lobby.length === 0, lobby.slice(0, 4));

// ---------- 1.3 m clearance reachability (BFS on a 0.25 m lattice, body radius 0.65) ----------
const STEP = 0.25, R = 0.65;
const nx = Math.floor((2 * M.halfExtents.x) / STEP), nz = Math.floor((2 * M.halfExtents.z) / STEP);
const idx = (x: number, z: number) => Math.round((x + M.halfExtents.x) / STEP) * (nz + 1) + Math.round((z + M.halfExtents.z) / STEP);
const seen = new Uint8Array((nx + 1) * (nz + 1));
{
  const open = (i: number, k: number) => isClear(M.boxes, -M.halfExtents.x + i * STEP, -M.halfExtents.z + k * STEP, R);
  const start = idx(M.tSpawns[0].pos[0], M.tSpawns[0].pos[2]);
  const queue = [start];
  seen[start] = 1;
  while (queue.length) {
    const c = queue.pop()!, i = Math.floor(c / (nz + 1)), k = c % (nz + 1);
    for (const [di, dk] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, kk = k + dk, n = ii * (nz + 1) + kk;
      if (ii < 0 || kk < 0 || ii > nx || kk > nz || seen[n] || !open(ii, kk)) continue;
      seen[n] = 1;
      queue.push(n);
    }
  }
}
const reach = (x0: number, z0: number, x1: number, z1: number) => {
  for (let x = x0; x <= x1 + 1e-6; x += STEP / 2) for (let z = z0; z <= z1 + 1e-6; z += STEP / 2) if (seen[idx(x, z)]) return true;
  return false;
};
const lost: string[] = [];
for (const b of ODC2_BAYS) if (!reach(b.cx - 0.5, b.cz - 0.5, b.cx + 0.5, b.cz + 0.5)) lost.push(`bay ${b.cx},${b.cz}`);
for (const [n, z] of [['A', M.bombSites.A], ['B', M.bombSites.B], ['buyCT', M.buyZones.CT]] as const) if (!reach(z.min[0], z.min[2], z.max[0], z.max[2])) lost.push(n);
for (const s of M.ctSpawns) if (!seen[idx(s.pos[0], s.pos[2])]) lost.push(`ct ${s.pos}`);
check('odc2_1_3m_clearance_reaches_every_bay_site_spawn', lost.length === 0, lost);

// ---------- walk into every bay through every doorway: reach the open middle without stalling ----------
const DIR = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] } as const;
const snags: string[] = [];
for (const b of ODC2_BAYS) {
  for (const door of b.doors) {
    const [dx, dz] = DIR[door];
    const p = new PlayerController(M.boxes);
    const start: Vec3 = [b.cx + dx * 3.6, 0, b.cz + dz * 3.4];
    p.spawn({ pos: start, yaw: Math.atan2(dx, dz) }); // face the bay centre (yaw 0 = -Z)
    let best = Infinity, stalled = false, last = start;
    for (let i = 0; i < 75 && best > 0.25; i++) {
      p.fixedUpdate({ ...NO_INPUT, forward: true }, 1 / 60);
      best = Math.min(best, Math.hypot(p.pos[0] - b.cx, p.pos[2] - b.cz));
      if (i > 20 && Math.hypot(p.pos[0] - last[0], p.pos[2] - last[2]) < 1e-4) stalled = true;
      last = [...p.pos];
    }
    if (best > 0.25 || stalled) snags.push(`${b.cx},${b.cz} via ${door}: closest ${best.toFixed(2)}${stalled ? ' (stalled)' : ''}`);
  }
}
check('odc2_walk_into_every_bay_without_snagging', snags.length === 0, snags.slice(0, 6));

// ---------- jumping never reveals anything over the 2.9 m walls (wing to wing) ----------
const tall = M.boxes.filter((b) => b.max[1] - b.min[1] >= ODC2_WALL_H - 1e-6 && b.mat !== 'officeFloor' && b.mat !== 'ceiling');
const wing = (p: Vec3) => (p[2] > 4 ? 'S' : p[2] < 0 && p[0] < -6.2 ? 'NW' : p[2] < 0 && p[0] > -2.6 ? 'NE' : null);
const pts: Vec3[] = [];
for (let x = -28.5; x <= 28.5; x += 2.5) for (let z = -23.5; z <= 23.5; z += 2.5) if (isClear(M.boxes, x, z, 0.4) && wing([x, 0, z])) pts.push([x, 0, z]);
let revealed = 0;
for (let i = 0; i < pts.length; i++) {
  for (let j = i + 1; j < pts.length; j++) {
    if (wing(pts[i]) === wing(pts[j])) continue;
    const standTall = seesAt(pts[i], pts[j], 1.65, 1.65, tall);
    for (const [ha, hb] of [[2.75, 2.75], [peakEye, peakEye], [peakEye, 1.65]]) {
      if (!standTall && seesAt(pts[i], pts[j], ha, hb, tall)) revealed++;
    }
  }
}
check('odc2_jump_sees_nothing_over_cubicle_walls', revealed === 0, { revealed, samples: pts.length });

// ---------- flashbangs: 2.9 m walls and the 4.2 m ceiling, sampled path (no tunnelling) ----------
const CEIL = Math.min(...M.boxes.filter((b) => b.mat === 'ceiling').map((b) => b.min[1]));
const inSolid = (p: Vec3) => M.boxes.some((b) => p.every((v, a) => v > b.min[a] + 1e-3 && v < b.max[a] - 1e-3));
let ceilingHits = 0, wallHits = 0, escapes = 0, throws = 0;
const origins: Vec3[] = [...M.ffaSpawns.map((s) => s.pos), ...ODC2_BAYS.map((b): Vec3 => [b.cx, 0, b.cz])];
for (const s of origins) {
  for (let k = 0; k < 8; k++) {
    const g = throwGrenade([s[0], 1.65, s[2]], viewForward((k * Math.PI) / 4, 0.4 + (k % 3) * 0.4 - (k % 2) * 0.5));
    throws++;
    for (let i = 0; i < FLASH.fuse / FLASH.step; i++) {
      const v0: Vec3 = [...g.v], prev: Vec3 = [...g.p];
      stepGrenade(g, M);
      if (v0[1] > 0 && g.v[1] < 0 && g.p[1] > CEIL - 0.5) ceilingHits++;
      if (Math.sign(v0[0]) * Math.sign(g.v[0]) < 0 || Math.sign(v0[2]) * Math.sign(g.v[2]) < 0) wallHits++;
      const path = [0.25, 0.5, 0.75, 1].map((f) => prev.map((v, a) => v + (g.p[a] - v) * f) as Vec3);
      if (path.some(inSolid) || g.p[1] > CEIL || g.p[1] < 0 || Math.abs(g.p[0]) > M.halfExtents.x || Math.abs(g.p[2]) > M.halfExtents.z) { escapes++; break; }
    }
  }
}
check('odc2_flashbangs_bounce_off_ceiling_and_walls', CEIL === 4.2 && ceilingHits > 0 && wallHits > 0, { CEIL, ceilingHits, wallHits, throws });
check('odc2_flashbangs_never_tunnel_or_escape', escapes === 0, { escapes, throws });

console.log(JSON.stringify({ ...results, info: { peakEye: +peakEye.toFixed(3), bays: ODC2_BAYS.length, boxes: M.boxes.length, tallWalls: tall.length } }, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
