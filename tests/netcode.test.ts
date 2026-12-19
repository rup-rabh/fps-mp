/**
 * Netcode, bandwidth & fairness tests (no network: codecs, the real GameRoom on a fake
 * clock, and the static handler on an ephemeral local port).
 *   npm run test:netcode
 */
import { request, createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  KEYFRAME_EVERY, MOVE_BYTES, SnapshotDecoder, SnapshotEncoder, decodeMove, decodeSnapshot, encodeMove, encodeSnapshot,
  type SnapEntry,
} from '../src/binaryProtocol';
import { NetClock, targetDelay } from '../src/netClock';
import { encode, type ServerMsg } from '../src/protocol';
import type { Vec3 } from '../src/mapData';
import { WEAPONS } from '../src/weaponDefs';
import { GameRoom } from '../server/gameRoom';
import { resolveHit, type Player } from '../server/combat';
import { LagRing, MAX_REWIND_MS, rewindTime } from '../server/lagComp';
import { SPAWN_TRUST_MS, fireRateOk, moveOk, anchorAt, newGuardState } from '../server/guards';
import { createStaticHandler } from '../server/static';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  results[name] = ok ? 'PASS' : { FAIL: info ?? null };
  if (!ok) failed++;
};
const near = (a: readonly number[], b: readonly number[], eps: number) => a.every((v, i) => Math.abs(v - b[i]) <= eps);

// ---------- 1) Binary round trip ----------
const move = { p: [12.3456, 1.07, -33.339] as Vec3, yaw: -2.71828, pitch: 0.4321, crouch: true, scoped: false, moving: true, weapon: 4, life: 37 };
const mb = encodeMove(move);
const md = decodeMove(mb)!;
check('move_is_13_bytes', mb.byteLength === MOVE_BYTES && MOVE_BYTES === 13, mb.byteLength);
check('move_round_trip_1cm', near(md.p, move.p, 0.01) && Math.abs(md.yaw - move.yaw) < 1e-3 && Math.abs(md.pitch - move.pitch) < 1e-3, md);
check('move_flags_exact', md.crouch && !md.scoped && md.moving && md.weapon === 4 && md.life === (37 & 31), md);
check('move_wraps_yaw', Math.abs(decodeMove(encodeMove({ ...move, yaw: 2 * Math.PI + 1 }))!.yaw - 1) < 1e-3);
check('move_rejects_garbage', decodeMove(new Uint8Array([1, 2, 3])) === null && decodeMove(new Uint8Array(13)) === null);

const ent = (slot: number, o: Partial<SnapEntry> = {}): SnapEntry => ({
  slot, p: [slot * 3.217 - 14.5, 0.3 + slot * 0.01, 20.123 - slot * 4.4], yaw: slot * 0.6 - 3, pitch: -0.2,
  alive: slot % 3 !== 0, crouched: slot % 2 === 0, scoped: slot === 4, moving: slot % 4 === 1, weapon: slot % 5, hp: 100 - slot * 7, ...o,
});
const ten = Array.from({ length: 10 }, (_, i) => ent(i));
const sb = encodeSnapshot(123456, ten);
const sd = decodeSnapshot(sb)!;
check('snapshot_round_trip', sd.time === 123456 && sd.entries.length === 10 && sd.entries.every((e, i) => {
  const s = ten[i];
  return e.slot === s.slot && near(e.p, s.p, 0.01) && Math.abs(e.yaw - s.yaw) < 1e-3 && e.alive === s.alive && e.crouched === s.crouched
    && e.scoped === s.scoped && e.moving === s.moving && e.weapon === s.weapon && e.hp === s.hp;
}), sd.entries[1]);

// ---------- 2) Size vs the old JSON snapshot ----------
const json = encode({
  t: 'snap', time: 1734600000123,
  players: ten.map((e) => ({ id: crypto.randomUUID(), p: e.p, y: e.yaw, x: e.pitch, c: e.crouched ? 1 : 0, w: 'rifle', a: e.alive ? 1 : 0, t: 1734600000098 })),
} as unknown as ServerMsg);
const saving = 1 - sb.byteLength / json.length;
check('snapshot_65pct_smaller_than_json', saving >= 0.65, { binary: sb.byteLength, json: json.length, saving: saving.toFixed(3) });

// ---------- 3) Delta skipping + keyframes ----------
const enc = new SnapshotEncoder();
const dec = new SnapshotDecoder();
const room10 = ten.map((e) => ({ ...e, alive: true }));
const f0 = enc.build(0, room10);
dec.apply(f0.buf);
check('first_frame_is_keyframe', f0.keyframe && f0.sent === 10);
room10[2] = { ...room10[2], p: [room10[2].p[0] + 0.3, room10[2].p[1], room10[2].p[2]] };
room10[7] = { ...room10[7], yaw: room10[7].yaw + 0.1 };
const f1 = enc.build(50, room10);
const d1 = dec.apply(f1.buf)!;
check('idle_players_omitted', !f1.keyframe && f1.sent === 2 && f1.buf.byteLength === 6 + 2 * 13, f1.sent);
check('decoder_keeps_whole_room', d1.entries.length === 10 && near(d1.entries.find((e) => e.slot === 2)!.p, room10[2].p, 0.01));
room10[5] = { ...room10[5], alive: false, hp: 0 };
const f2 = enc.build(100, room10);
const f3 = enc.build(150, room10);
check('dead_sent_once_then_omitted', f2.sent === 1 && f3.sent === 0, { f2: f2.sent, f3: f3.sent });
let fk = f3;
for (let i = 4; i <= KEYFRAME_EVERY; i++) fk = enc.build(i * 50, room10);
check('keyframe_every_20_ticks', fk.keyframe && fk.sent === 10, fk.sent);
enc.forceKeyframe();
check('forced_keyframe_on_join_respawn', enc.build(9999, room10).sent === 10);
const tickBytes = (() => { const e = new SnapshotEncoder(); let b = 0; for (let i = 0; i < 100; i++) b += e.build(i * 50, room10).buf.byteLength; return b; })();
check('idle_room_costs_almost_nothing', tickBytes < 100 * json.length * 0.06, { binary5s: tickBytes, json5s: 100 * json.length });

// ---------- 4) Lag compensation ----------
const mkPlayer = (id: string, p: Vec3): Player => ({
  conn: { id, send() {}, close() {} }, id, name: id, team: 'red', hp: 100, alive: true, life: 1, kills: 0, deaths: 0, ping: 0,
  p, yaw: 0, pitch: 0, c: false, w: 'rifle', scoped: false, moving: false, slot: 0, lag: new LagRing(), guard: newGuardState(),
  interp: 0, respawnAt: 0, lastThrow: 0, lastChat: 0, flashes: 0, money: 0, primary: null, kit: false, stateAt: 0,
});
const shooter = mkPlayer('s', [0, 0, 0]);
const target = mkPlayer('t', [0, 0, -20]);
const SPEED = 6.4; // m/s strafing across the shooter's view
let now = 10_000;
for (let t = 0; t <= 600; t += 50) {
  target.p = [-3 + SPEED * t / 1000, 0, -20];
  target.lag.record(now - 600 + t, target.p, false);
}
const eye: Vec3 = [0, 1.65, 0];
const aimAt = (msAgo: number) => {
  const x = -3 + SPEED * (600 - msAgo) / 1000;
  const d: Vec3 = [x, 0.9 - 1.65, -20];
  const l = Math.hypot(...d);
  return d.map((v) => v / l) as Vec3;
};
const rifle = WEAPONS.rifle;
// Shooter at 140 ms RTT, 50 ms interpolation: saw the target 70 + 50 = 120 ms ago.
const rw = rewindTime(now, 140, 50);
check('rewind_time_120ms', now - rw === 120, now - rw);
check('rewound_hit_on_moving_target', !!resolveHit(shooter, target, eye, aimAt(120), rifle, 'body', false, [], rw));
check('unrewound_same_shot_misses', resolveHit(shooter, target, eye, aimAt(120), rifle, 'body', false, [], now) === null);
const staleAt = rewindTime(now, 700, 50); // 400 ms behind → capped at 200
check('rewind_capped_200ms', now - staleAt === MAX_REWIND_MS, now - staleAt);
check('stale_400ms_shot_misses', resolveHit(shooter, target, eye, aimAt(400), rifle, 'body', false, [], staleAt) === null);
check('rewind_leaves_live_position', target.p[0] === -3 + SPEED * 0.6);

// ---------- 5) Guards ----------
const g = newGuardState();
let accepted = 0;
for (let t = 0; t < 2000; t += 100) if (fireRateOk(g, WEAPONS.awp, false, 50_000 + t)) accepted++;
check('awp_spam_rejected', accepted === 2, accepted); // 20 tries in 2 s → the real 1.45 s rhythm (0 s, ~1.3 s)
const g2 = newGuardState();
let rifleOk = 0;
for (let t = 0; t < 1000; t += Math.round(rifle.fireInterval * 1000)) if (fireRateOk(g2, rifle, false, t)) rifleOk++;
check('legit_rifle_cadence_accepted', rifleOk === Math.ceil(1000 / Math.round(rifle.fireInterval * 1000)), rifleOk);
const mg = newGuardState();
anchorAt(mg, [0, 0, 0], 0);
check('spawn_bypass_trusts_first_moves', moveOk(mg, [8, 0, 0], 50));
let walkOk = true;
for (let t = 1; t <= 20; t++) walkOk &&= moveOk(mg, [8 + 0.32 * t, 0, 0], SPAWN_TRUST_MS + t * 50);
check('running_moves_accepted', walkOk);
check('teleport_20m_rejected', !moveOk(mg, [8 + 6.4 + 20, 0, 0], SPAWN_TRUST_MS + 21 * 50));

// Through the real room: AWP spam and a 20 m teleport.
let clock = 1_000_000;
const room = new GameRoom('NETC', () => {}, { now: () => clock, autoTick: false });
type C = { id: string; msgs: ServerMsg[]; bins: ArrayBuffer[]; send(d: string | ArrayBuffer): void; close(): void };
const join = (name: string): C => {
  const c: C = { id: name, msgs: [], bins: [], close() {}, send: (d) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); else c.bins.push(d); } };
  room.onConnect(c);
  room.onMessage(c, JSON.stringify({ t: 'join', name }));
  return c;
};
const a = join('alice'), b = join('bob');
const P = (c: C) => room.players.get(c.id)!;
const run = (ms: number) => { for (let t = 0; t < ms; t += 50) { clock += 50; room.tick(); } };
const welcome = a.msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
check('slots_assigned_in_roster', P(a).slot !== P(b).slot && welcome.roster.every((r) => typeof r.slot === 'number'));
run(SPAWN_TRUST_MS + 100);
const ap = P(a).p, aEye: Vec3 = [ap[0], ap[1] + 1.65, ap[2]];
const nShots = b.msgs.filter((m) => m.t === 'shot').length;
for (let i = 0; i < 5; i++) { room.onMessage(a, JSON.stringify({ t: 'shot', o: aEye, d: [0, 0, -1], w: 'awp' })); clock += 60; }
check('room_drops_awp_spam', b.msgs.filter((m) => m.t === 'shot').length - nShots === 1);
const { x: hx } = room.map.halfExtents;
const to: Vec3 = [ap[0] > 0 ? ap[0] - 20 : ap[0] + 20, ap[1], ap[2]];
room.onBinary(a as never, new Uint8Array(encodeMove({ ...move, p: to, life: P(a).life })));
const fix = a.msgs.filter((m) => m.t === 'pos').at(-1) as Extract<ServerMsg, { t: 'pos' }> | undefined;
check('room_rejects_20m_teleport', Math.abs(to[0]) < hx && P(a).p.join() === ap.join() && !!fix && fix.p.join() === ap.join(), { to, p: P(a).p });
const step: Vec3 = [ap[0] + 0.3, ap[1], ap[2]];
clock += 50;
room.onBinary(a as never, new Uint8Array(encodeMove({ ...move, p: step, life: P(a).life })));
check('room_accepts_binary_move', near(P(a).p, step, 0.01) && P(a).c === true);
run(100);
const fd = new SnapshotDecoder();
let last = null as ReturnType<SnapshotDecoder['apply']>;
for (const buf of b.bins) last = fd.apply(buf);
check('clients_get_binary_snapshots', !!last && last.entries.length === 2 && near(last.entries.find((e) => e.slot === P(a).slot)!.p, step, 0.01));

// Defusal privacy: CTs never learn who carries the C4; loadouts go only to their owner.
const c3 = join('carol'), d4 = join('dave');
room.onMessage(a, JSON.stringify({ t: 'mode', mode: 'defusal' }));
run(500);
const all = [a, b, c3, d4];
const ctSide = all.filter((c) => P(c).team === 'blue');
const carrier = room.defusal!.state().bomb.id;
const ctRounds = ctSide.flatMap((c) => c.msgs.filter((m): m is Extract<ServerMsg, { t: 'round' }> => m.t === 'round'));
check('ct_never_sees_bomb_carrier', !!carrier && ctRounds.length > 0 && ctRounds.every((m) => m.r.bomb.id === undefined), { carrier });
const tRound = all.filter((c) => P(c).team === 'red')[0].msgs.filter((m) => m.t === 'round').at(-1) as Extract<ServerMsg, { t: 'round' }>;
check('t_side_sees_carrier', tRound.r.bomb.id === carrier);
const loadoutsOk = all.every((c) => c.msgs.some((m) => m.t === 'loadout')); // each player gets only their own (room.send)
const leaks = all.some((c) => c.msgs.some((m) => JSON.stringify(m).includes('"money"') && m.t !== 'loadout'));
check('no_enemy_cash_or_loadout_broadcast', loadoutsOk && !leaks);
room.dispose();

// ---------- 6) Adaptive interpolation ----------
check('interp_formula', targetDelay(0) === 50 && targetDelay(30) === 85 && targetDelay(200) === 140);
const steady = new NetClock(), jittery = new NetClock();
let arr = 0, jarr = 0;
for (let i = 0; i < 200; i++) {
  steady.onSnapshot(i * 50, (arr += 50));
  jarr += 50 + (i % 2 ? 35 : -35);
  jittery.onSnapshot(i * 50, jarr);
}
check('steady_link_settles_low', steady.delay < 55, steady.delay);
check('jittery_link_backs_off', jittery.delay > 85 && jittery.delay <= 140, jittery.delay);

// ---------- 7) HTTP: immutable + gzip ----------
const dist = mkdtempSync(pathJoin(tmpdir(), 'netc-'));
mkdirSync(pathJoin(dist, 'assets'));
const js = 'export const answer = 42;\n'.repeat(400);
writeFileSync(pathJoin(dist, 'assets', 'index-abc123.js'), js);
writeFileSync(pathJoin(dist, 'index.html'), '<!doctype html><title>t</title>' + '<p>hi</p>'.repeat(50));
const srv = createServer(createStaticHandler(dist));
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
const port = (srv.address() as { port: number }).port;
const get = (path: string, gzip: boolean) => new Promise<{ h: Record<string, unknown>; body: Buffer }>((res, rej) => {
  request({ host: '127.0.0.1', port, path, headers: gzip ? { 'accept-encoding': 'gzip, br' } : {} }, (r) => {
    const parts: Buffer[] = [];
    r.on('data', (c) => parts.push(c));
    r.on('end', () => res({ h: r.headers, body: Buffer.concat(parts) }));
  }).on('error', rej).end();
});
const asset = await get('/assets/index-abc123.js', true);
check('assets_immutable_gzip', String(asset.h['cache-control']).includes('immutable') && asset.h['content-encoding'] === 'gzip'
  && gunzipSync(asset.body).toString() === js && asset.body.length < js.length / 10, asset.h);
const plain = await get('/assets/index-abc123.js', false);
check('no_gzip_without_accept_encoding', plain.h['content-encoding'] === undefined && plain.body.toString() === js);
const index = await get('/', true);
check('index_html_no_cache_gzip', index.h['cache-control'] === 'no-cache' && index.h['content-encoding'] === 'gzip', index.h);
srv.close();
rmSync(dist, { recursive: true, force: true });

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
