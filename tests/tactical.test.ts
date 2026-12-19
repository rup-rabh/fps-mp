/**
 * Tactical Update phase 1: callouts, fair spawns, Defusal match length, chat, radar rules.
 * Pure helpers plus the real GameRoom on a fake clock (no network).
 *   npm run test:tactical
 */
import { MAPS } from '../src/maps';
import { CALLOUTS, calloutAt } from '../src/maps/callouts';
import type { MapBox, MapData, Vec3 } from '../src/mapData';
import { CHAT_MAX, type ServerMsg } from '../src/protocol';
import { DEFUSAL } from '../src/defusalRules';
import { bombVisible, clearLine, visibleBlips, SHOT_REVEAL_MS, type RadarInfo } from '../src/radar';
import { GameRoom } from '../server/gameRoom';
import { ADJACENT_M, pickSpawn, seesSpot } from '../server/spawns';
import { cleanChat } from '../server/chat';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  results[name] = ok ? 'PASS' : { FAIL: info ?? null };
  if (!ok) failed++;
};
const mid = (z: { min: Vec3; max: Vec3 }): Vec3 => [(z.min[0] + z.max[0]) / 2, 0, (z.min[2] + z.max[2]) / 2];
const solidAt = (m: MapData, x: number, z: number) =>
  m.boxes.some((b) => b.min[1] < 0.5 && b.max[1] > 0.95 && x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]);

// ---------- 1) Callouts ----------
for (const m of Object.values(MAPS)) {
  const A = calloutAt(m.id, mid(m.bombSites.A)), B = calloutAt(m.id, mid(m.bombSites.B));
  const t = new Set(m.tSpawns.map((s) => calloutAt(m.id, s.pos))), ct = new Set(m.ctSpawns.map((s) => calloutAt(m.id, s.pos)));
  check(`${m.id}_bomb_sites_named`, !!A && !!B && A !== B, { A, B });
  check(`${m.id}_team_spawns_named`, ![...t, ...ct].includes('') && [...t].every((n) => !ct.has(n)), { t: [...t], ct: [...ct] });
  check(`${m.id}_ffa_spawns_named`, m.ffaSpawns.every((s) => calloutAt(m.id, s.pos) !== ''));
  let open = 0, named = 0;
  for (let x = -m.halfExtents.x + 0.5; x < m.halfExtents.x; x += 1) {
    for (let z = -m.halfExtents.z + 0.5; z < m.halfExtents.z; z += 1) {
      if (solidAt(m, x, z)) continue;
      open++;
      if (calloutAt(m.id, [x, 0, z])) named++;
    }
  }
  check(`${m.id}_whole_floor_has_callouts`, named === open, { named, open });
  check(`${m.id}_zones_valid`, CALLOUTS[m.id].every((c) => c.name.trim() && c.minX < c.maxX && c.minZ < c.maxZ));
}
check('odc_office_names', calloutAt('odc2', mid(MAPS.odc2.bombSites.B)) === 'Big Glass' && calloutAt('odc', mid(MAPS.odc.bombSites.A)) === 'Conference Room'
  && CALLOUTS.odc2.some((c) => c.name === "Andy's Corner") && CALLOUTS.odc2.some((c) => c.name === 'Yellow Wall') && CALLOUTS.odc2.some((c) => c.name === 'Main Passage'));

// ---------- 2) Fair spawns ----------
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
let ffaFails = 0, ffaTrials = 0;
for (const m of Object.values(MAPS)) {
  for (let trial = 0; trial < 12; trial++) {
    const enemies = [0, 1].map(() => ({ p: [...m.ffaSpawns[Math.floor(rnd() * m.ffaSpawns.length)].pos] as Vec3 }));
    const safe = (p: Vec3) => enemies.every((e) => Math.hypot(p[0] - e.p[0], p[2] - e.p[2]) >= ADJACENT_M && !seesSpot(e, p, m.boxes));
    const anySafe = m.ffaSpawns.some((s) => safe(s.pos));
    const pick = pickSpawn({ map: m, mode: 'ffa', team: 'red', enemies, mates: [], fixed: false }, rnd);
    ffaTrials++;
    if (anySafe && !safe(pick.pos)) ffaFails++;
  }
}
check('ffa_never_adjacent_or_in_enemy_los', ffaFails === 0, { ffaFails, ffaTrials });

let clock = 1_000_000;
type C = { id: string; msgs: ServerMsg[]; send(d: string | ArrayBuffer): void; close(): void };
const mkRoom = () => {
  const room = new GameRoom('TACT', () => {}, { now: () => clock, autoTick: false });
  const join = (name: string): C => {
    const c: C = { id: name, msgs: [], close() {}, send: (d) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); } };
    room.onConnect(c);
    room.onMessage(c, JSON.stringify({ t: 'join', name }));
    return c;
  };
  const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
  const run = (ms: number) => { for (let t = 0; t < ms; t += 50) { clock += 50; room.tick(); } };
  const P = (c: C) => room.players.get(c.id)!;
  return { room, join, send, run, P };
};

{ // FFA through the room: a newcomer never lands next to / in sight of an alive player.
  let bad = 0;
  for (const m of Object.values(MAPS)) {
    const { room, join, send, P } = mkRoom();
    const a = join('a');
    send(a, { t: 'map', map: m.id });
    for (let i = 0; i < 6; i++) {
      const b = join(`b${i}`);
      const pb = P(b).p, pa = P(a).p;
      const near = Math.hypot(pb[0] - pa[0], pb[2] - pa[2]) < ADJACENT_M, seen = seesSpot({ p: pa }, pb, m.boxes);
      if (near || seen) bad++;
      room.onClose(b);
    }
    room.dispose();
  }
  check('room_ffa_join_spawns_out_of_sight', bad === 0, bad);
}

const onSpots = (p: Vec3, spots: { pos: Vec3 }[]) => spots.some((s) => s.pos.every((v, i) => Math.abs(v - p[i]) < 1e-6));
for (const mode of ['tdm', 'defusal'] as const) {
  let bad = 0;
  for (const m of Object.values(MAPS)) {
    const { room, join, send, run, P } = mkRoom();
    const cs = ['h', 'x', 'y', 'z'].map(join);
    send(cs[0], { t: 'map', map: m.id });
    send(cs[0], { t: 'mode', mode });
    if (mode === 'defusal') run(DEFUSAL.freezeMs + 1000); // through warmup → first round's fixed spawns
    for (const c of cs) {
      const p = P(c);
      if (!onSpots(p.p, p.team === 'red' ? m.tSpawns : m.ctSpawns)) bad++;
    }
    room.dispose();
  }
  check(`${mode}_strict_team_spawns_at_start`, bad === 0, bad);
}

{ // TDM mid-match respawn: own team spawns, unseen by enemies.
  const { room, join, send, run, P } = mkRoom();
  const cs = ['h', 'x', 'y', 'z'].map(join);
  send(cs[0], { t: 'mode', mode: 'tdm' });
  const victim = P(cs[1]);
  room.kill(victim);
  run(3200);
  const enemies = [...room.players.values()].filter((o) => o.team !== victim.team && o.alive);
  check('tdm_respawn_unwatched', victim.alive && enemies.every((e) => !seesSpot(e, victim.p, room.map.boxes)));
  room.dispose();
}

// ---------- 3) Defusal match length ----------
for (const toWin of [5, 7, 13] as const) {
  const { room, join, send, run, P } = mkRoom();
  const a = join('a'), b = join('b');
  send(a, { t: 'mode', mode: 'defusal' });
  send(a, { t: 'settings', s: { roundsToWin: toWin } });
  const dz = () => room.defusal!.state();
  const teamOf = () => P(a).team;
  let swapRound = 0, guard = 0;
  const before = teamOf();
  while (!dz().matchWinner && guard++ < 40) { // every round runs out the clock: CT wins
    const round = dz().round;
    for (let t = 0; t < 200_000 && dz().round === round && !dz().matchWinner; t += 50) run(50);
    if (!swapRound && teamOf() !== before) swapRound = dz().round;
  }
  const s = dz();
  check(`ft${toWin}_halftime_after_${toWin - 1}_rounds`, swapRound === toWin, { swapRound });
  check(`ft${toWin}_match_won_at_${toWin}`, s.matchWinner === 'CT' && s.score.CT === toWin && s.round === 2 * toWin - 1 && s.toWin === toWin, s);
  room.dispose();
}
{
  const { room, join, send, run } = mkRoom();
  const h = join('h'), g = join('g');
  send(h, { t: 'mode', mode: 'defusal' });
  run(DEFUSAL.freezeMs + DEFUSAL.liveMs + DEFUSAL.endMs + 2000); // a round or so in
  send(g, { t: 'settings', s: { roundsToWin: 13 } });
  check('guest_cannot_change_length', room.settings.roundsToWin === 7 && room.defusal!.state().toWin === 7);
  const r0 = room.defusal!.state().round;
  send(h, { t: 'settings', s: { roundsToWin: 13 } });
  const s = room.defusal!.state();
  const synced = [h, g].every((c) => c.msgs.filter((m) => m.t === 'room_settings').at(-1)?.t === 'room_settings'
    && (c.msgs.filter((m) => m.t === 'room_settings').at(-1) as Extract<ServerMsg, { t: 'room_settings' }>).s.roundsToWin === 13);
  check('host_change_syncs_and_restarts_match', synced && r0 >= 1 && s.toWin === 13 && s.score.T === 0 && s.score.CT === 0, { r0, s });
  send(h, { t: 'settings', s: { roundsToWin: 9 } });
  check('invalid_length_ignored', room.settings.roundsToWin === 13);
  room.dispose();
}

// ---------- 4) Chat ----------
{
  const { room, join, send, P } = mkRoom();
  const cs = ['r1', 'b1', 'r2', 'b2'].map(join); // join order alternates teams: red, blue, red, blue
  const chats = (c: C) => c.msgs.filter((m): m is Extract<ServerMsg, { t: 'chat' }> => m.t === 'chat');
  send(cs[0], { t: 'mode', mode: 'tdm' });
  const [r1, b1, r2, b2] = cs;
  const red = cs.filter((c) => P(c).team === P(r1).team), blue = cs.filter((c) => P(c).team !== P(r1).team);
  send(r1, { t: 'chat', text: 'rotating', team: 1 });
  const got = red.map((c) => chats(c).at(-1));
  check('team_chat_reaches_own_team', got.every((m) => m?.text === 'rotating' && m.team === 1 && m.at === calloutAt(room.map.id, P(r1).p)), got);
  check('team_chat_never_reaches_enemies', blue.every((c) => chats(c).length === 0), blue.map(chats));
  clock += 400;
  send(r1, { t: 'chat', text: 'spam' });
  check('chat_rate_limited_1_per_s', cs.every((c) => !chats(c).some((m) => m.text === 'spam')));
  clock += 700;
  send(r1, { t: 'chat', text: 'x'.repeat(300) });
  const long = chats(b2).at(-1);
  check('all_chat_after_1s_truncated_120', long?.text.length === CHAT_MAX && !long.team && long.at === undefined, long?.text.length);
  clock += 1100;
  const n = chats(b1).length;
  send(b1, { t: 'chat', text: '   \n\t ' });
  send(r2, { t: 'chat', text: 42 });
  check('empty_or_bad_chat_dropped', chats(b1).length === n && chats(r1).every((m) => m.id !== r2.id));
  check('chat_is_plain_text', cleanChat('<img src=x onerror=alert(1)>\u0000\u202e hi') === '<img src=x onerror=alert(1)> \u202e hi'.replace(/\s+/g, ' ')
    && cleanChat('a\nb\r\nc') === 'a b c');
  send(cs[0], { t: 'mode', mode: 'ffa' });
  clock += 1100;
  send(b1, { t: 'chat', text: 'gg', team: 1 });
  check('team_chat_in_ffa_goes_to_all', cs.every((c) => chats(c).at(-1)?.text === 'gg' && chats(c).at(-1)?.team === undefined));
  room.dispose();
}

// ---------- 5) Radar fairness ----------
const wall: MapBox[] = [{ min: [-3, 0, -1], max: [3, 5, 1], mat: 'wall' }];
const eye: Vec3 = [0, 1.6, 10];
check('los_blocked_by_wall', !clearLine(eye, [0, 1.2, -10], wall) && clearLine(eye, [8, 1.2, -10], wall));
const now = 50_000;
const losFn = (_id: string, p: Vec3) => clearLine(eye, [p[0], p[1] + 1.2, p[2]], wall);
const info: RadarInfo = {
  team: 'red', side: 'CT',
  blips: [
    { id: 'hiddenEnemy', p: [0, 0, -10], mate: false, shotAt: -Infinity },
    { id: 'seenEnemy', p: [8, 0, -10], mate: false, shotAt: -Infinity },
    { id: 'loudEnemy', p: [1, 0, -10], mate: false, shotAt: now - 500 },
    { id: 'staleShot', p: [-1, 0, -10], mate: false, shotAt: now - SHOT_REVEAL_MS - 50 },
    { id: 'mateBehindWall', p: [0, 0, -12], mate: true, shotAt: -Infinity },
  ],
  bomb: { p: [0, 0, -10], s: 'dropped' },
};
const shown = visibleBlips(info, now, losFn).map((b) => b.id).sort();
check('radar_hides_unseen_enemies', shown.join() === 'loudEnemy,mateBehindWall,seenEnemy', shown);
check('radar_dropped_c4_hidden_from_ct_behind_wall', !bombVisible(info, losFn));
check('radar_dropped_c4_ct_with_los', bombVisible({ ...info, bomb: { p: [8, 0, -10], s: 'dropped' } }, losFn));
check('radar_c4_always_for_t', bombVisible({ ...info, side: 'T' }, losFn) && bombVisible({ ...info, side: 'T', bomb: { p: [0, 0, -10], s: 'carried' } }, losFn));
check('radar_planted_c4_for_everyone', bombVisible({ ...info, bomb: { p: [0, 0, -10], s: 'planted' } }, losFn));
check('radar_carried_c4_hidden_from_ct', !bombVisible({ ...info, bomb: { p: [8, 0, -10], s: 'carried' } }, losFn));

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
