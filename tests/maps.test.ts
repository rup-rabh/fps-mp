/**
 * Map tests for every registered map (no server needed):
 *   npm run test:maps
 * Layout validity, ODC spawn line-of-sight, auto step-up, ceiling grenade
 * bounces, and host map switching on a real GameRoom with a fake clock.
 */
import { MAPS, ODC_FLOOR, SANDSTONE } from '../src/maps';
import { ODC_PODS } from '../src/maps/odcFloor';
import { isClear } from '../src/maps/boxKit';
import type { MapBox, MapData, Vec3, Zone } from '../src/mapData';
import { castRay } from '../src/hitscan';
import { PlayerController, PLAYER_CFG, NO_INPUT } from '../src/playerController';
import { FLASH, stepGrenade, throwGrenade, viewForward } from '../src/flashbang';
import { GameRoom } from '../server/gameRoom';
import type { ServerMsg } from '../src/protocol';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };

const r = PLAYER_CFG.radius, EPS = 1e-4;
const hits = (b: MapBox, min: Vec3, max: Vec3) => [0, 1, 2].every((i) => min[i] < b.max[i] - EPS && max[i] > b.min[i] + EPS);
const inside = (m: MapData, p: Vec3) => Math.abs(p[0]) <= m.halfExtents.x && Math.abs(p[2]) <= m.halfExtents.z;

// ---------- 1. Layout: spawns, sites and buy zones inside bounds and clear of solids ----------
for (const m of Object.values(MAPS)) {
  const spawns = [...m.tSpawns, ...m.ctSpawns, ...m.ffaSpawns, ...m.playerSpawns, ...m.botSpawns];
  const badSpawn = spawns.filter(({ pos: p }) => {
    const blocked = m.boxes.some((b) => hits(b, [p[0] - r, p[1], p[2] - r], [p[0] + r, p[1] + PLAYER_CFG.standHeight, p[2] + r]));
    const floor = m.boxes.some((b) => Math.abs(b.max[1] - p[1]) < 0.01 && p[0] > b.min[0] && p[0] < b.max[0] && p[2] > b.min[2] && p[2] < b.max[2]);
    return !inside(m, p) || blocked || !floor;
  });
  check(`${m.id}_spawns_inside_clear_on_floor`, badSpawn.length === 0 && m.tSpawns.length >= 5 && m.ctSpawns.length >= 5, badSpawn.map((s) => s.pos));

  const zones: [string, Zone][] = [['A', m.bombSites.A], ['B', m.bombSites.B], ['buyT', m.buyZones.T], ['buyCT', m.buyZones.CT]];
  // Buy zones are strict on the new maps (no solid at all). Bomb sites on the new maps may hold cover
  // (desks, crates, a van / truck: < 3 m above the site floor, so no walls or pillars) with ≥ 70 % open floor. Arena keeps its original full-width spawn
  // strips, which contain low spawn cover by design: there, no wall may cross a zone and ≥ 80 % stays open.
  const strict = m.id !== 'arena';
  const badZone = zones.filter(([name, z]) => {
    const floorY = z.min[1] + 0.5;
    const vol: [Vec3, Vec3] = [[z.min[0], floorY + 0.05, z.min[2]], [z.max[0], floorY + PLAYER_CFG.standHeight, z.max[2]]];
    const crossing = m.boxes.filter((b) => hits(b, vol[0], vol[1]));
    let open = 0, n = 0;
    for (let x = z.min[0] + 0.25; x < z.max[0]; x += 0.5) {
      for (let zz = z.min[2] + 0.25; zz < z.max[2]; zz += 0.5, n++) {
        if (!crossing.some((b) => x > b.min[0] && x < b.max[0] && zz > b.min[2] && zz < b.max[2])) open++;
      }
    }
    const site = name === 'A' || name === 'B';
    const ok = !strict ? crossing.every((b) => b.max[1] - b.min[1] < 2) && open / n >= 0.8
      : site ? crossing.every((b) => b.max[1] - floorY < 3) && open / n >= 0.7 : crossing.length === 0;
    return !inside(m, z.min) || !inside(m, z.max) || !ok;
  }).map(([n]) => n);
  check(`${m.id}_sites_buyzones_inside_clear${strict ? '_strict' : ''}`, badZone.length === 0, badZone);

  const within = (z: Zone, p: Vec3) => p[0] >= z.min[0] && p[0] <= z.max[0] && p[2] >= z.min[2] && p[2] <= z.max[2];
  check(`${m.id}_team_spawns_in_own_buy_zone`, m.tSpawns.every((s) => within(m.buyZones.T, s.pos)) && m.ctSpawns.every((s) => within(m.buyZones.CT, s.pos)));
  const mats = new Set([...m.boxes, ...m.decor].map((b) => b.mat)).size;
  check(`${m.id}_draw_calls_under_50`, mats < 50 && m.boxes.length < 400, { mats, boxes: m.boxes.length });
}

// ---------- 2. ODC: no T-spawn → CT-spawn line of sight ----------
const visible: string[] = [];
for (const t of ODC_FLOOR.tSpawns) {
  for (const c of ODC_FLOOR.ctSpawns) {
    for (const [ha, hb] of [[1.65, 1.65], [1.65, 1.0], [1.05, 1.65]]) { // standing / crouched eyes vs head / chest
      const o: Vec3 = [t.pos[0], t.pos[1] + ha, t.pos[2]], e: Vec3 = [c.pos[0], c.pos[1] + hb, c.pos[2]];
      const d: Vec3 = [e[0] - o[0], e[1] - o[1], e[2] - o[2]], len = Math.hypot(...d);
      const hit = castRay(o, d.map((v) => v / len) as Vec3, len, ODC_FLOOR.boxes, []);
      if (!hit) visible.push(`${t.pos.join()}→${c.pos.join()}`);
    }
  }
}
check('odc_no_los_tspawn_to_ctspawn', visible.length === 0, visible.slice(0, 5));

// ---------- 2b. ODC cubicle pods: 1.3 m clearance, walkable seats, no sight through pods ----------
{
  const M = ODC_FLOOR, STEP = 0.25, R = 0.65; // a 1.3 m wide body must fit everywhere that counts
  const nx = Math.floor((2 * M.halfExtents.x) / STEP), nz = Math.floor((2 * M.halfExtents.z) / STEP);
  const at = (i: number, k: number): [number, number] => [-M.halfExtents.x + i * STEP, -M.halfExtents.z + k * STEP];
  const open = new Uint8Array((nx + 1) * (nz + 1)), seen = new Uint8Array(open.length);
  for (let i = 0; i <= nx; i++) for (let k = 0; k <= nz; k++) open[i * (nz + 1) + k] = isClear(M.boxes, ...at(i, k), R) ? 1 : 0;
  const cell = (x: number, z: number) => Math.round((x + M.halfExtents.x) / STEP) * (nz + 1) + Math.round((z + M.halfExtents.z) / STEP);
  const start = cell(M.tSpawns[0].pos[0], M.tSpawns[0].pos[2]);
  const queue = [start];
  seen[start] = 1;
  while (queue.length) {
    const c = queue.pop()!, i = Math.floor(c / (nz + 1)), k = c % (nz + 1);
    for (const [di, dk] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, kk = k + dk, n = ii * (nz + 1) + kk;
      if (ii < 0 || kk < 0 || ii > nx || kk > nz || seen[n] || !open[n]) continue;
      seen[n] = 1;
      queue.push(n);
    }
  }
  const reach = (x0: number, z0: number, x1: number, z1: number) => { // any reachable cell in the rect?
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1) + 1e-6; x += STEP / 2) {
      for (let z = Math.min(z0, z1); z <= Math.max(z0, z1) + 1e-6; z += STEP / 2) if (seen[cell(x, z)]) return true;
    }
    return false;
  };
  const unreachable: string[] = [];
  for (const [cx, cz] of ODC_PODS) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      if (!reach(cx + sx * 1.4, cz + sz * 0.8, cx + sx * 1.9, cz + sz * 1.2)) unreachable.push(`seat ${cx},${cz} ${sx},${sz}`);
    }
  }
  for (const [n, z] of [['A', M.bombSites.A], ['B', M.bombSites.B], ['buyT', M.buyZones.T], ['buyCT', M.buyZones.CT]] as const) {
    if (!reach(z.min[0], z.min[2], z.max[0], z.max[2])) unreachable.push(n);
  }
  for (const s of M.ctSpawns) if (!seen[cell(s.pos[0], s.pos[2])]) unreachable.push(`ct ${s.pos}`);
  check('odc_1_3m_clearance_reaches_every_seat_site_spawn', unreachable.length === 0 && ODC_PODS.length >= 20, unreachable.slice(0, 6));

  // Walk from each seat's aisle edge into the seat: the player must get all the way to the desk.
  const snagged: string[] = [];
  for (const [cx, cz] of ODC_PODS) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const zm = cz + sz * 1.0, p = new PlayerController(M.boxes);
      p.spawn({ pos: [cx + sx * 2.3, 0, zm], yaw: (sx * Math.PI) / 2 }); // face into the seat (yaw π/2 = toward -X)
      for (let i = 0; i < 70; i++) p.fixedUpdate({ ...NO_INPUT, forward: true }, 1 / 60);
      const deskEdge = cx + sx * (0.06 + 0.65 + PLAYER_CFG.radius);
      if (Math.abs(p.pos[0] - deskEdge) > 0.02 || Math.abs(p.pos[2] - zm) > 1e-6) snagged.push(`${cx},${cz} ${sx},${sz} → ${p.pos.map((v) => v.toFixed(2))}`);
    }
  }
  check('odc_walk_into_all_seats_without_snagging', snagged.length === 0, snagged.slice(0, 6));

  // Partitions block sight straight through every pod (eye height, both rows of seats); desks stop low shots.
  const seeThrough: string[] = [];
  let deskBlocks = 0;
  for (const [cx, cz] of ODC_PODS) {
    for (const dz of [-1, 1]) {
      const o: Vec3 = [cx - 2.6, 1.65, cz + dz], d: Vec3 = [1, 0, 0];
      const hit = castRay(o, d, 5.2, M.boxes, []);
      if (!hit || hit.point[0] > cx + 0.1) seeThrough.push(`${cx},${cz}`);
      const low = castRay([cx + 2.6, 0.5, cz + dz], [-1, 0, 0], 5.2, M.boxes, []);
      if (low && Math.abs(low.point[0] - (cx + 0.71)) < 0.01) deskBlocks++;
    }
  }
  check('odc_no_sight_through_pods', seeThrough.length === 0, seeThrough);
  check('odc_desks_are_crouch_cover', deskBlocks === ODC_PODS.length * 2, { deskBlocks });
}

// ---------- 3. Auto step-up ----------
const floor: MapBox = { min: [-20, -1, -20], max: [20, 0, 20], mat: 'floor' };
const ledge = (h: number): MapBox => ({ min: [1, 0, -5], max: [6, h, 5], mat: 'crate' });
function walk(boxes: MapBox[], start: Vec3, yaw: number, secs: number, onTick?: (p: PlayerController) => void): PlayerController {
  const p = new PlayerController(boxes);
  p.spawn({ pos: start, yaw });
  for (let i = 0; i < 10; i++) p.fixedUpdate(NO_INPUT, 1 / 60); // settle on the ground
  for (let i = 0; i < secs * 60; i++) { p.fixedUpdate({ ...NO_INPUT, forward: true }, 1 / 60); onTick?.(p); }
  return p;
}
const EAST = -Math.PI / 2; // yaw facing +X
for (const h of [0.3, 0.35]) {
  const p = walk([floor, ledge(h)], [-1, 0, 0], EAST, 1.2);
  check(`step_up_${h}m_climbs`, Math.abs(p.pos[1] - h) < 1e-6 && p.pos[0] > 3, p.pos);
}
for (const h of [0.36, 0.5]) {
  const p = walk([floor, ledge(h)], [-1, 0, 0], EAST, 1.2);
  check(`ledge_${h}m_blocks`, p.pos[1] === 0 && p.pos[0] <= 1 - r + 1e-6, p.pos);
}
// Real stairs: Sandstone mid → catwalk (5 × 0.3 m), then back down with no airtime.
const NORTH = Math.PI; // yaw facing +Z
let stalls = 0, lastZ = -Infinity, maxY = 0;
walk(SANDSTONE.boxes, [5, 0, -9], NORTH, 2.2, (p) => { // col 15, row 16: lower mid, at the stair foot
  if (maxY < 1.5 && lastZ > -Infinity && p.pos[2] <= lastZ + 1e-4) stalls++; // forward motion stopped while climbing
  lastZ = p.pos[2];
  maxY = Math.max(maxY, p.pos[1]);
});
check('sandstone_catwalk_stairs_no_snag', stalls === 0 && Math.abs(maxY - 1.5) < 1e-6, { stalls, maxY });
let airborne = 0;
const down = walk(SANDSTONE.boxes, [5, 1.5, 5], 0, 2.2, (p) => { if (!p.onGround) airborne++; }); // catwalk (col 15, row 9), facing -Z
check('sandstone_stairs_down_smooth', airborne === 0 && down.pos[1] === 0 && down.pos[2] < -8, { airborne, pos: down.pos });
const along = walk(SANDSTONE.boxes, [19, 0, -3], NORTH, 2.5); // A Long → stairs → site A
check('sandstone_a_long_stairs_to_site_a', Math.abs(along.pos[1] - 0.9) < 1e-6, along.pos);

// ---------- 4. ODC: flashbangs bounce off the ceiling and walls, never escape ----------
// Thrown from open floor and from inside pod seats (thin 0.12 m partitions); every step's path is
// sampled so a grenade tunnelling through a thin wall counts as an escape too.
let ceilingBounces = 0, escapes = 0, throws = 0;
const inSolid = (p: Vec3) => ODC_FLOOR.boxes.some((b) => p.every((v, a) => v > b.min[a] + 1e-3 && v < b.max[a] - 1e-3));
const origins: Vec3[] = [...ODC_FLOOR.ffaSpawns.map((s) => s.pos), ...ODC_PODS.flatMap(([cx, cz]) => [[cx + 1.5, 0, cz + 1], [cx - 1.5, 0, cz - 1]] as Vec3[])];
for (const s of origins) {
  for (let k = 0; k < 8; k++) {
    const g = throwGrenade([s[0], 1.65, s[2]], viewForward((k * Math.PI) / 4, 0.5 + (k % 3) * 0.35 - (k % 2) * 0.6));
    throws++;
    for (let i = 0; i < FLASH.fuse / FLASH.step; i++) {
      const vy = g.v[1], prev: Vec3 = [...g.p];
      stepGrenade(g, ODC_FLOOR);
      if (vy > 0 && g.v[1] < 0 && g.p[1] > 3.3) ceilingBounces++;
      const path = [0.25, 0.5, 0.75, 1].map((f) => prev.map((v, a) => v + (g.p[a] - v) * f) as Vec3);
      if (path.some(inSolid) || g.p[1] > 3.8 || g.p[1] < 0 || !inside(ODC_FLOOR, g.p)) { escapes++; break; }
    }
  }
}
check('odc_flashbangs_bounce_off_ceiling', ceilingBounces > 0, { ceilingBounces, throws });
check('odc_flashbangs_never_escape', escapes === 0, { escapes, throws });

// ---------- 5. Host map switch on a real room ----------
let clock = 5_000_000;
const room = new GameRoom('MAPS', () => {}, { now: () => clock, autoTick: false, trustMoves: true });
type C = { id: string; msgs: ServerMsg[]; send(d: string | ArrayBuffer): void; close(): void };
const join = (name: string): C => {
  const c: C = { id: name, msgs: [], send: (d: string | ArrayBuffer) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); }, close() {} };
  room.onConnect(c);
  room.onMessage(c, JSON.stringify({ t: 'join', name }));
  return c;
};
const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
const run = (ms: number) => { for (let t = 0; t < ms; t += 50) { clock += 50; room.tick(); } };
const host = join('host'), guest = join('guest');
send(host, { t: 'mode', mode: 'defusal' });
run(8000); // through freeze into the live round
const before = room.defusal!.state();
send(guest, { t: 'map', map: 'sandstone' });
check('map_switch_host_only', room.map.id === 'arena');
host.msgs.length = guest.msgs.length = 0;
send(host, { t: 'solo', on: true });
send(host, { t: 'map', map: 'odc' });
const roster = guest.msgs.find((m) => m.t === 'roster');
const spawns = guest.msgs.filter((m): m is Extract<ServerMsg, { t: 'spawn' }> => m.t === 'spawn');
const odcSpots = [...ODC_FLOOR.tSpawns, ...ODC_FLOOR.ctSpawns].map((s) => s.pos.join());
check('map_switch_broadcasts_map_id', room.map.id === 'odc' && roster?.t === 'roster' && roster.map === 'odc');
check('map_id_before_respawns', guest.msgs.findIndex((m) => m.t === 'roster') < guest.msgs.findIndex((m) => m.t === 'spawn'));
check('map_switch_respawns_on_new_map', spawns.length === 2 && spawns.every((s) => odcSpots.includes(s.spawn.p.join())), spawns.map((s) => s.spawn.p));
const after = room.defusal!.state();
check('map_switch_resets_round', before.phase === 'live' && after.round <= 1 && after.score.T === 0 && after.score.CT === 0
  && [...room.players.values()].every((p) => p.money === 800), { before: before.phase, after });
check('map_switch_keeps_solo_test_toggle', room.defusal!.solo === true);
const late = join('late');
const welcome = late.msgs.find((m) => m.t === 'welcome');
check('late_joiner_gets_map', welcome?.t === 'welcome' && welcome.map === 'odc');

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
