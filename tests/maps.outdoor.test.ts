/**
 * Courtyard + Alleyway checks, run by `npm run test:maps` (tests/maps.test.ts already validates
 * bounds, spawns, buy zones and sites of every map, these two included):
 *   - every stair edge (0 < rise ≤ 0.35 m) is climbed by walking alone, with no stall
 *   - walking (up-steps ≤ 0.35 m, any drop) reaches every walkable tile from T spawn, and CTs reach both sites
 *   - zero T-spawn → CT-spawn sight lines: crouched, standing and at the top of a jump
 *   - flashbangs bounce off walls and the roofed halls / arches without tunnelling or leaving the map
 */
import { MAPS } from '../src/maps';
import { COURTYARD_GRID } from '../src/maps/courtyard';
import { ALLEYWAY_GRID } from '../src/maps/alleyway';
import type { Grid } from '../src/maps/grid';
import type { MapBox, MapData, Vec3 } from '../src/mapData';
import { castRay } from '../src/hitscan';
import { PlayerController, PLAYER_CFG, NO_INPUT } from '../src/playerController';
import { FLASH, stepGrenade, throwGrenade, viewForward } from '../src/flashbang';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };

// Peak eye height of a standing jump (measured, not assumed).
const flat: MapBox = { min: [-20, -1, -20], max: [20, 0, 20], mat: 'floor' };
const jumper = new PlayerController([flat]);
jumper.spawn({ pos: [0, 0, 0], yaw: 0 });
for (let i = 0; i < 5; i++) jumper.fixedUpdate(NO_INPUT, 1 / 60);
let peakEye = 0;
for (let i = 0; i < 90; i++) { jumper.fixedUpdate({ ...NO_INPUT, jump: i === 0 }, 1 / 60); peakEye = Math.max(peakEye, jumper.eyePosition(1)[1]); }

const cases: [MapData, Grid, string][] = [[MAPS.courtyard, COURTYARD_GRID, 'Courtyard'], [MAPS.alleyway, ALLEYWAY_GRID, 'Alleyway']];
for (const [M, G, name] of cases) {
  const id = M.id;
  check(`${id}_registered`, M.name === name);
  type Cell = [number, number];
  const key = (c: Cell) => c[1] * G.cols + c[0];
  const N4: Cell[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const walkables: Cell[] = [];
  for (let r = 0; r < G.rowsN; r++) for (let c = 0; c < G.cols; c++) if (G.walkable(c, r)) walkables.push([c, r]);

  // ---------- stairs: walk every up-edge with the real controller ----------
  const bad: string[] = [];
  let edges = 0;
  for (const [c, r] of walkables) {
    for (const [dc, dr] of N4) {
      const n: Cell = [c + dc, r + dr];
      if (!G.walkable(...n)) continue;
      const rise = G.floorAt(...n) - G.floorAt(c, r);
      if (rise <= 1e-6 || rise > PLAYER_CFG.stepHeight + 1e-6) continue;
      edges++;
      const a = G.center(c, r), b = G.center(...n);
      const p = new PlayerController(M.boxes);
      p.spawn({ pos: a, yaw: Math.atan2(-(b[0] - a[0]), -(b[2] - a[2])) });
      let ok = false, last = Infinity;
      for (let i = 0; i < 60 && !ok; i++) {
        p.fixedUpdate({ ...NO_INPUT, forward: true }, 1 / 60);
        const d = Math.hypot(b[0] - p.pos[0], b[2] - p.pos[2]);
        if (d < 0.6 && Math.abs(p.pos[1] - b[1]) < 1e-6) ok = true;
        else if (i > 15 && d >= last - 1e-5) break; // stalled against the step
        last = d;
      }
      if (!ok) bad.push(`(${c},${r})→(${n}) rise ${rise.toFixed(2)} at ${p.pos.map((v) => v.toFixed(2))}`);
    }
  }
  check(`${id}_every_stair_climbs_by_walking`, edges >= 10 && bad.length === 0, { edges, bad: bad.slice(0, 5) });
  const steep = walkables.flatMap(([c, r]) => N4.map(([dc, dr]): Cell => [c + dc, r + dr])
    .filter((n) => G.walkable(...n) && G.floorAt(...n) - G.floorAt(c, r) > PLAYER_CFG.stepHeight + 1e-6 && G.floorAt(...n) - G.floorAt(c, r) < 0.6));
  check(`${id}_no_awkward_ledges_between_035_and_06`, steep.length === 0, steep.slice(0, 5));

  // ---------- reachability: up ≤ 0.35 m, drops allowed ----------
  const flood = (from: Cell[]) => {
    const seen = new Set(from.map(key)), queue = [...from];
    while (queue.length) {
      const [c, r] = queue.pop()!;
      for (const [dc, dr] of N4) {
        const n: Cell = [c + dc, r + dr];
        if (!G.walkable(...n) || seen.has(key(n)) || G.floorAt(...n) - G.floorAt(c, r) > PLAYER_CFG.stepHeight + 1e-6) continue;
        seen.add(key(n));
        queue.push(n);
      }
    }
    return seen;
  };
  const open = (m: 'T' | 'CT' | 'A' | 'B') => G.cells(m).filter((c) => G.walkable(...c));
  const fromT = flood(open('T')), fromCT = flood(open('CT'));
  const orphan = walkables.filter((c) => !fromT.has(key(c)));
  check(`${id}_t_reaches_every_tile`, orphan.length === 0, orphan.slice(0, 6));
  check(`${id}_ct_reaches_both_sites_and_t`, (['A', 'B', 'T'] as const).every((m) => open(m).some((c) => fromCT.has(key(c)))));

  // ---------- spawn sight lines (crouched / standing / jump peak) ----------
  const H: [number, number][] = [[1.05, 1.05], [1.65, 1.65], [1.65, 1.05], [1.05, 1.65], [peakEye, peakEye], [peakEye, 1.65], [1.65, peakEye]];
  const seen: string[] = [];
  for (const t of M.tSpawns) {
    for (const c of M.ctSpawns) {
      for (const [ha, hb] of H) {
        const o: Vec3 = [t.pos[0], t.pos[1] + ha, t.pos[2]], e: Vec3 = [c.pos[0], c.pos[1] + hb, c.pos[2]];
        const d: Vec3 = [e[0] - o[0], e[1] - o[1], e[2] - o[2]], len = Math.hypot(...d);
        if (!castRay(o, d.map((v) => v / len) as Vec3, len, M.boxes, [])) seen.push(`${t.pos}→${c.pos} @${ha.toFixed(2)}`);
      }
    }
  }
  check(`${id}_no_los_tspawn_to_ctspawn_incl_jump`, seen.length === 0, seen.slice(0, 4));

  // ---------- flashbangs under roofs and against walls ----------
  const roofs = walkables.filter(([c, r]) => G.def(c, r).roof);
  const inSolid = (p: Vec3) => M.boxes.some((b) => p.every((v, a) => v > b.min[a] + 1e-3 && v < b.max[a] - 1e-3));
  let roofHits = 0, wallHits = 0, escapes = 0, throws = 0;
  const origins: Vec3[] = [...M.ffaSpawns.map((s) => s.pos), ...roofs.map(([c, r]) => G.center(c, r))];
  for (const s of origins) {
    for (let k = 0; k < 8; k++) {
      const g = throwGrenade([s[0], s[1] + 1.65, s[2]], viewForward((k * Math.PI) / 4, 0.3 + (k % 3) * 0.45));
      throws++;
      for (let i = 0; i < FLASH.fuse / FLASH.step; i++) {
        const v0: Vec3 = [...g.v], prev: Vec3 = [...g.p];
        stepGrenade(g, M);
        if (v0[1] > 0 && g.v[1] <= 0 && M.boxes.some((b) => b.min[1] > 2 && b.min[1] - g.p[1] < 0.3 && g.p[0] > b.min[0] && g.p[0] < b.max[0] && g.p[2] > b.min[2] && g.p[2] < b.max[2])) roofHits++;
        if (Math.sign(v0[0]) * Math.sign(g.v[0]) < 0 || Math.sign(v0[2]) * Math.sign(g.v[2]) < 0) wallHits++;
        const path = [0.25, 0.5, 0.75, 1].map((f) => prev.map((v, a) => v + (g.p[a] - v) * f) as Vec3);
        if (path.some(inSolid) || g.p[1] < 0 || Math.abs(g.p[0]) > M.halfExtents.x || Math.abs(g.p[2]) > M.halfExtents.z) { escapes++; break; }
      }
    }
  }
  check(`${id}_flashbangs_bounce_off_roofs_and_walls`, roofs.length > 0 && roofHits > 0 && wallHits > 0, { roofTiles: roofs.length, roofHits, wallHits, throws });
  check(`${id}_flashbangs_never_tunnel_or_escape`, escapes === 0, { escapes, throws });
  results[`${id}_info`] = { boxes: M.boxes.length, stairEdges: edges, walkableTiles: walkables.length };
}

console.log(JSON.stringify({ ...results, peakEye: +peakEye.toFixed(3) }, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
