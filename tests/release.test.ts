/**
 * Final release pass (gameplay): weapon drops / pickup / swap / inheritance / halftime reset,
 * round cues, smokeRadius (validation + radar / veil blocking), Foundry's secret passages walked
 * with the real PlayerController, spawn sight lines and callouts. Real GameRoom on a fake clock.
 *   npm run test:release   (also runs tests/release.server.test.ts)
 */
import type { MapBox, Vec3 } from '../src/mapData';
import type { Loadout, RoundState, ServerMsg } from '../src/protocol';
import { DEFUSAL } from '../src/defusalRules';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/presets';
import { SMOKE, insideSmoke, smokeBlocks, type SmokeCloud } from '../src/utilityRules';
import { clearLine, radarLos } from '../src/radar';
import { NO_INPUT, PLAYER_CFG, PlayerController, type MoveInput } from '../src/playerController';
import { viewForward } from '../src/flashbang';
import { FOUNDRY, tileRect } from '../src/maps/foundry';
import { calloutAt } from '../src/maps/callouts';
import { bombAnnounce, roundCue } from '../src/roundCues';
import { DROP } from '../server/drops';
import { GameRoom } from '../server/gameRoom';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: info ?? null }; if (!ok) failed++; };

// ---------- harness ----------
let clock = 5_000_000;
type C = { id: string; msgs: ServerMsg[]; send(d: string | ArrayBuffer): void; close(): void };
const room = new GameRoom('RELS', () => {}, { now: () => clock, autoTick: false, trustMoves: true });
const join = (name: string): C => {
  const c: C = { id: name, msgs: [], close() {}, send: (d) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); } };
  room.onConnect(c);
  room.onMessage(c, JSON.stringify({ t: 'join', name }));
  return c;
};
const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
const run = (ms: number) => { for (let t = 0; t < ms; t += 50) { clock += 50; room.tick(); } };
const P = (c: C) => room.players.get(c.id)!;
const of = <T extends ServerMsg['t']>(c: C, t: T) => c.msgs.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[];
const at = (c: C, p: Vec3, w: string, y = 0, x = 0) => send(c, { t: 'state', life: P(c).life, p, y, x, c: 0, w });
const loadout = (c: C): Loadout => of(c, 'loadout').at(-1)!.l;
const dz = () => room.defusal!;

// ---------- 1) Drops, pickup, swap, inheritance, halftime ----------
const t = join('t'), ct = join('ct');
send(t, { t: 'mode', mode: 'defusal' });
run(50);
const tSide = dz().state().phase;
check('defusal_started_freeze', tSide === 'freeze', tSide);
P(t).money = 16000; P(ct).money = 16000;
send(t, { t: 'buy', item: 'rifle' }); send(t, { t: 'buy', item: 'deagle' }); send(ct, { t: 'buy', item: 'awp' });
check('bought_guns', P(t).primary === 'rifle' && P(t).secondary === 'deagle' && P(ct).primary === 'awp');
run(DEFUSAL.freezeMs + 100);
check('round_live', dz().state().phase === 'live');
const spot: Vec3 = [P(t).p[0], P(t).p[1], P(t).p[2]];
at(t, spot, 'rifle', 0, -0.5); // look down a little: the gun lands near the feet
send(t, { t: 'drop' });
const d1 = dz().drops.list[0];
check('g_drops_held_rifle', P(t).primary === null && dz().drops.list.length === 1 && d1?.w === 'rifle' && loadout(t).primary === null, dz().drops.list);
check('drop_toast_event', of(t, 'dropev').at(-1)?.kind === 'drop' && of(t, 'dropev').at(-1)?.w === 'rifle');
check('drop_is_tossed_arc', !!d1?.o && d1.at === clock && Math.hypot(d1.p[0] - spot[0], d1.p[2] - spot[2]) < 3, d1);
run(1000);
at(t, d1.p, 'pistol');
run(100);
check('thrower_not_instantly_repicking', P(t).primary === null);
run(DROP.ownerMs);
check('auto_pickup_within_1_4m', P(t).primary === 'rifle' && dz().drops.list.length === 0 && of(t, 'dropev').at(-1)?.kind === 'pick');
send(t, { t: 'drop' }); // holding the pistol (w = 'pistol'): nothing to drop
check('p12_and_knife_not_droppable', P(t).primary === 'rifle' && dz().drops.list.length === 0);
// E swap: CT (holding an AWP) swaps it for the T's rifle 1.6 m away (outside auto range)
at(t, spot, 'rifle', 0, -1.2);
send(t, { t: 'drop' });
run(DROP.airMs + 100); // landed, still inside the thrower's hold (else the T walks it back up)
const rifle = dz().drops.list.find((d) => d.w === 'rifle')!;
const near: Vec3 = [rifle.p[0] + 1.6, rifle.p[1], rifle.p[2]];
at(ct, near, 'awp');
run(100);
check('no_auto_pickup_when_slot_full', P(ct).primary === 'awp' && dz().drops.list.length === 1);
send(ct, { t: 'pickup', id: rifle.id });
check('e_swap_within_1_8m', P(ct).primary === 'rifle' && dz().drops.list.length === 1 && dz().drops.list[0].w === 'awp', dz().drops.list);
at(ct, [rifle.p[0] + 4, rifle.p[1], rifle.p[2]], 'rifle');
const awp = dz().drops.list[0];
send(ct, { t: 'pickup', id: awp.id });
check('e_swap_refused_out_of_range', P(ct).primary === 'rifle');
// Deagle: the T drops it, the CT (P-12 only) walks over it and gets it
at(t, P(t).p, 'deagle', 0, -1.2);
send(t, { t: 'drop' });
const deag = dz().drops.list.find((d) => d.w === 'deagle')!;
check('deagle_droppable', P(t).secondary === 'pistol' && !!deag);
run(DROP.airMs + 50);
at(ct, deag.p, 'rifle');
run(100);
check('auto_pickup_deagle_over_p12', P(ct).secondary === 'deagle' && !dz().drops.list.some((d) => d.w === 'deagle'));
// death drop: the CT dies → best gun (rifle) on the floor at the death spot
const deathAt: Vec3 = [P(ct).p[0], P(ct).p[1], P(ct).p[2]];
room.kill(P(ct));
const dd = dz().drops.list.find((d) => d.w === 'rifle');
check('death_drops_primary_at_spot', !!dd && Math.hypot(dd.p[0] - deathAt[0], dd.p[2] - deathAt[2]) < 0.01 && P(ct).primary === null);
run(200);
check('round_ends_on_wipe', dz().state().phase === 'end');
at(t, spot, 'pistol');
P(t).primary = 'awp'; // the T picked up the AWP before the round ended
run(DEFUSAL.endMs + 100);
check('drops_cleared_new_round', dz().drops.list.length === 0 && dz().state().drops?.length === 0);
check('survivor_keeps_guns', P(t).primary === 'awp' && loadout(t).primary === 'awp');
check('dead_player_reset', P(ct).primary === null && P(ct).secondary === 'pistol');
// halftime: jump to the last round of the half, end it → swap, $800, pistols only
const toWin = (dz() as unknown as { toWin: number }).toWin;
dz().round = toWin - 1;
run(DEFUSAL.freezeMs + 100);
const teamBefore = P(t).team;
room.kill(P(ct));
run(DEFUSAL.endMs + 400);
const rs = dz().state();
check('halftime_swaps_sides', rs.round === toWin && P(t).team !== teamBefore, { round: rs.round, toWin });
check('halftime_800_pistol_reset', [t, ct].every((c) => P(c).money === DEFUSAL.startMoney && P(c).primary === null && P(c).secondary === 'pistol'),
  [t, ct].map((c) => [P(c).money, P(c).primary, P(c).secondary]));
room.dispose();

// ---------- 2) Round cues ----------
const R = (round: number, T: number, CT: number, phase: RoundState['phase'] = 'freeze') =>
  ({ phase, round, toWin: 7, score: { T, CT }, endsAt: 0, liveAt: 0 }) as unknown as RoundState;
check('cue_pistol_round', roundCue(null, R(1, 0, 0))?.title === 'PISTOL ROUND');
const half = roundCue(R(6, 3, 2, 'end'), R(7, 2, 3));
check('cue_halftime_3_5s', half?.title === 'HALFTIME — SWITCHING SIDES' && half.ms === 3500 && half.sub.includes('$800') && half.sub.includes('2 – 3'), half);
check('cue_last_round_of_half', roundCue(R(5, 2, 2, 'end'), R(6, 3, 2))?.title === 'LAST ROUND OF HALF');
check('cue_match_point', roundCue(R(9, 6, 2, 'end'), R(10, 6, 3))?.title === 'MATCH POINT — T');
check('cue_once_per_round', roundCue(R(1, 0, 0), R(1, 0, 0)) === null && roundCue(R(3, 1, 1, 'end'), R(4, 2, 1)) === null);
check('bomb_announcements', bombAnnounce('planted', 'B') === 'BOMB PLANTED AT SITE B' && bombAnnounce('defused') === 'BOMB DEFUSED'
  && bombAnnounce('exploded') === 'TARGET BOMBED');

// ---------- 3) smokeRadius ----------
const s = (v: unknown) => sanitizeSettings({ ...DEFAULT_SETTINGS, smokeRadius: v }).smokeRadius;
check('smoke_radius_default_3_6', DEFAULT_SETTINGS.smokeRadius === 3.6 && SMOKE.radius === 3.6);
check('smoke_radius_range_2_to_6', s(2) === 2 && s(6) === 6 && s(5) === 5);
check('smoke_radius_out_of_range_rejected', [1.9, 6.1, -3, 100, NaN, '5', null].every((v) => s(v) === 3.6));
{
  const now = 10_000, eyeA: Vec3 = [-10, 1.6, 4.5], eyeB: Vec3 = [10, 1.6, 4.5];
  const cloud = (r: number): SmokeCloud => ({ id: 'x', p: [0, 0.5, 0], at: 0, expiresAt: 1e9, r });
  const open: MapBox[] = [];
  check('wide_smoke_blocks_radar_line_4_5m_off', smokeBlocks(eyeA, eyeB, [cloud(5)], now) && !radarLos(eyeA, eyeB, open, [cloud(5)], now));
  check('compact_smoke_leaves_it_clear', !smokeBlocks(eyeA, eyeB, [cloud(2.5)], now) && radarLos(eyeA, eyeB, open, [cloud(2.5)], now));
  check('veil_follows_radius', insideSmoke([4, 1.6, 0], [cloud(5)], now) > 0.5 && insideSmoke([4, 1.6, 0], [cloud(2.5)], now) === 0);
}
{ // host change is synced; out-of-range ignored; the server smoke event carries the radius
  clock += 60_000;
  const r2 = new GameRoom('SMOK', () => {}, { now: () => clock, autoTick: false, trustMoves: true });
  const a: C = { id: 'a', msgs: [], close() {}, send: (d) => { if (typeof d === 'string') a.msgs.push(JSON.parse(d)); } };
  r2.onConnect(a); r2.onMessage(a, JSON.stringify({ t: 'join', name: 'a' }));
  r2.onMessage(a, JSON.stringify({ t: 'settings', s: { ...r2.settings, smokeRadius: 9 } }));
  check('room_rejects_smoke_9', r2.settings.smokeRadius === 3.6);
  r2.onMessage(a, JSON.stringify({ t: 'settings', s: { ...r2.settings, smokeRadius: 5 } }));
  const rsMsg = a.msgs.filter((m) => m.t === 'room_settings').at(-1) as Extract<ServerMsg, { t: 'room_settings' }> | undefined;
  check('room_smoke_5_synced', r2.settings.smokeRadius === 5 && rsMsg?.s.smokeRadius === 5);
  const p = r2.players.get('a')!;
  r2.onMessage(a, JSON.stringify({ t: 'throw', o: [p.p[0], p.p[1] + 1.65, p.p[2]], d: [0, -0.2, -0.98], g: 'smoke' }));
  for (let i = 0; i < 40; i++) { clock += 50; r2.tick(); }
  const pop = a.msgs.find((m) => m.t === 'smoke') as Extract<ServerMsg, { t: 'smoke' }> | undefined;
  check('smoke_event_carries_radius', pop?.r === 5, pop);
  r2.dispose();
}

// ---------- 4) Foundry ----------
const F = FOUNDRY;
const mid = (u0: number, u1: number, v0: number, v1: number): [number, number] => {
  const r = tileRect(u0, u1, v0, v1);
  return [(r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2];
};
/** Walk with the real controller through way-points [x, z]; returns the controller. */
function walk(start: Vec3, path: [number, number][], opts: Partial<MoveInput> = {}, maxS = 25): PlayerController {
  const pc = new PlayerController(F.boxes);
  pc.spawn({ pos: start, yaw: 0 });
  let i = 0;
  for (let n = 0; n < maxS * 60 && i < path.length; n++) {
    const [x, z] = path[i], dx = x - pc.pos[0], dz2 = z - pc.pos[2];
    if (Math.hypot(dx, dz2) < 0.25) { i++; continue; }
    pc.yaw = Math.atan2(-dx, -dz2);
    pc.fixedUpdate({ ...NO_INPUT, forward: true, ...opts }, 1 / 60);
  }
  for (let n = 0; n < 60; n++) pc.fixedUpdate({ ...NO_INPUT, crouch: !!opts.crouch }, 1 / 60); // settle (land)
  return pc;
}
const fwd = viewForward(Math.atan2(-1, 0), 0);
check('harness_yaw_points_at_target', Math.abs(fwd[0] - 1) < 1e-9);
{
  const [mx, mz] = mid(25, 26, 29, 30), [vx, vz] = mid(13, 14, 29, 30), [ax, az] = mid(13, 14, 19, 19);
  const crouched = walk([mx, 0, mz], [[vx, vz], [ax, az]], { crouch: true });
  check('vent_crouched_reaches_site_a', calloutAt('foundry', crouched.pos) === 'Site A' && Math.abs(crouched.pos[1]) < 0.05, crouched.pos);
  const standing = walk([mx, 0, mz], [[vx, vz]], {}, 6);
  check('vent_blocks_standing', standing.pos[0] > tileRect(24, 24, 29, 30).maxX - 0.05, standing.pos);
  const jumping = walk([mx, 0, mz], [[vx, vz]], { jump: true }, 6);
  check('vent_blocks_jumping', jumping.pos[0] > tileRect(24, 24, 29, 30).maxX - 0.05, jumping.pos);
}
{
  const [sx, sz] = mid(36, 37, 21, 21), [cx, cz] = mid(36, 37, 12, 12), [hx, hz] = mid(39, 39, 11, 12), [bx, bz] = mid(41, 41, 11, 12); // open floor just inside the site
  const pc = walk([sx, 0, sz], [[cx, cz]]);
  check('catwalk_stairs_reach_2_4', Math.abs(pc.pos[1] - 2.4) < 0.05 && calloutAt('foundry', pc.pos) === 'Catwalk', pc.pos);
  const drop = walk([cx, 2.4, cz], [[hx, hz], [bx, bz]]);
  check('hatch_drops_into_site_b', Math.abs(drop.pos[1]) < 0.05 && calloutAt('foundry', drop.pos) === 'Site B', drop.pos);
  const back = walk([bx, 0, bz], [[cx, cz]], { jump: true }, 8);
  const steps = F.boxes.filter((b) => b.max[1] > 0.3 && b.max[1] < 2.4 && b.min[0] < tileRect(39, 39, 11, 12).maxX + 5
    && b.max[0] > tileRect(39, 39, 11, 12).maxX && b.min[2] < tileRect(39, 39, 11, 12).maxZ + 5 && b.max[2] > tileRect(39, 39, 11, 12).minZ - 5);
  check('hatch_no_step_up_within_5m', steps.length === 0, steps);
  check('hatch_is_one_way', back.pos[1] < 1.5 && back.pos[0] > tileRect(39, 39, 11, 12).maxX - 0.05, back.pos);
}
{
  const [tx, tz] = mid(20, 21, 41, 41), [wx, wz] = mid(20, 21, 32, 33), [ux, uz] = mid(28, 29, 32, 33);
  const [ex, ez] = mid(38, 39, 32, 33), [ox, oz] = mid(38, 39, 23, 23);
  const down = walk([tx, 0, tz], [[wx, wz], [ux, uz]]);
  check('underpass_runs_under_mid', Math.abs(down.pos[1] + 2.4) < 0.05 && calloutAt('foundry', down.pos) === 'Underpass', down.pos);
  check('mid_above_is_mid', calloutAt('foundry', [ux, 0, uz]) === 'Mid');
  const out = walk([ux, -2.4, uz], [[ex, ez], [ox, oz]]);
  check('underpass_exits_to_b_lower', Math.abs(out.pos[1]) < 0.05 && calloutAt('foundry', out.pos) === 'B Lower', out.pos);
}
{
  const [sx, sz] = mid(26, 27, 18, 18), [kx, kz] = mid(26, 27, 9, 9), [wx, wz] = mid(28, 29, 9, 9);
  for (const [name, x0] of [['west', sx], ['east', mid(30, 31, 18, 18)[0]]] as const) {
    const pc = walk([x0, 0, sz], [[x0, kz]]);
    check(`control_room_${name}_stairs`, Math.abs(pc.pos[1] - 1.5) < 0.05 && calloutAt('foundry', pc.pos) === 'Control Room', pc.pos);
  }
  const eye: Vec3 = [wx, 1.5 + PLAYER_CFG.standEye, wz];
  check('control_room_window_overlooks_mid', clearLine(eye, [wx, 1.2, mid(28, 29, 26, 26)[1]], F.boxes));
}
{ // no T ↔ CT spawn sight line, standing or at the top of a jump
  const apex = PLAYER_CFG.jumpVelocity ** 2 / (2 * 20);
  let seen = 0;
  for (const a of F.tSpawns) for (const b of F.ctSpawns) for (const h of [PLAYER_CFG.standEye, PLAYER_CFG.standEye + apex]) {
    if (clearLine([a.pos[0], a.pos[1] + h, a.pos[2]], [b.pos[0], b.pos[1] + h, b.pos[2]], F.boxes)) seen++;
  }
  check('foundry_no_spawn_los', seen === 0, seen);
}
{ // every 1 m walkable floor point (ground, trenches, stairs, decks) has a callout
  const missing: string[] = [];
  for (let x = -F.halfExtents.x + 0.5; x < F.halfExtents.x; x++) {
    for (let z = -F.halfExtents.z + 0.5; z < F.halfExtents.z; z++) {
      const col = F.boxes.filter((b) => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]);
      for (const top of new Set(col.map((b) => b.max[1]))) {
        const free = !col.some((b) => b.min[1] < top + 1.2 && b.max[1] > top + 0.01);
        if (free && top < 4 && !calloutAt('foundry', [x, top, z])) missing.push(`${x},${top},${z}`);
      }
    }
  }
  check('foundry_every_walkable_tile_named', missing.length === 0, missing.slice(0, 10));
}

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAIL` : 'ALL PASS');
process.exit(failed ? 1 : 0);
