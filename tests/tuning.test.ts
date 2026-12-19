/**
 * Tuning + host permissions + player colours: defaults, validation, recoil randomness, movement
 * inaccuracy, movement speed (client + server speed guard), bunny hop off, per-weapon damage
 * (server + offline), admin-locked host settings, admin tuning API, unique accents per team.
 *   npm run test:tuning
 */
import type { RosterEntry, ServerMsg } from '../src/protocol';
import { DEFAULT_SETTINGS, moveTuning, sanitizeSettings, type RoomSettings } from '../src/presets';
import { DEFAULT_LOCKED, LAND_SLOW, TUNING_DEFAULTS, scaleDamage } from '../src/tuning';
import { Recoil, spreadFor, sprayKick } from '../src/recoil';
import { WEAPONS } from '../src/weaponDefs';
import { NO_INPUT, PlayerController } from '../src/playerController';
import { ACCENTS } from '../src/teamColors';
import { GameRoom } from '../server/gameRoom';
import { applyDamage } from '../server/actions';
import { anchorAt, moveOk, newGuardState, SPAWN_TRUST_MS } from '../server/guards';
import { hostPolicy } from '../server/hostPolicy';
import { RoomRegistry } from '../server/roomBrowser';
import { adminApi, adminEnv } from '../server/admin';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: info ?? null }; if (!ok) failed++; };
const D = DEFAULT_SETTINGS;

// ---------- defaults + validation ----------
check('defaults', D.recoilRandom === 0.35 && D.moveSpread === 1.35 && D.moveSpeed === 1 && D.bhop === false
  && Object.values(D.damage).every((v) => v === 1) && D.locked.join() === DEFAULT_LOCKED.join());
check('defaults_admin_owns_balance_host_owns_bhop', !D.locked.includes('bhop') && D.locked.includes('damage') && D.locked.includes('moveSpeed'));
const s1 = sanitizeSettings({ recoilRandom: 2, moveSpeed: 0.2, moveSpread: 'x', bhop: 'yes', damage: { rifle: 9, awp: 0.5, nuke: 2 } });
check('sanitize_ignores_out_of_range', s1.recoilRandom === 0.35 && s1.moveSpeed === 1 && s1.moveSpread === 1.35 && s1.bhop === false
  && s1.damage.rifle === 1 && s1.damage.awp === 0.5 && !('nuke' in s1.damage), s1);
check('sanitize_does_not_mutate_defaults', D.damage.awp === 1 && TUNING_DEFAULTS.damage.awp === 1);

// ---------- recoil randomness ----------
const rifle = WEAPONS.rifle;
const spray = (s: RoomSettings) => {
  const r = new Recoil(), out: number[][] = [];
  for (let i = 0; i < 20; i++) { r.fire(rifle, s, false); out.push([r.pitch, r.yaw]); for (let t = 0; t < 6; t++) r.tick(1 / 60, rifle, s); }
  return out;
};
const base = spray({ ...D, recoilRandom: 0 }), rnd1 = spray(D);
const r2 = new Recoil();
const twice = () => { const out: number[] = []; for (let i = 0; i < 10; i++) { r2.fire(rifle, D, false); out.push(r2.yaw); } for (let t = 0; t < 120; t++) r2.tick(1 / 60, rifle, D); return out.join(); };
check('random_sprays_differ_each_time', twice() !== twice());
check('random_spray_differs_from_pattern', base.map(String).join() !== rnd1.map(String).join());
const kicks = Array.from({ length: 30 }, (_, i) => sprayKick(rifle, D, i, 5));
const plain = Array.from({ length: 30 }, (_, i) => sprayKick(rifle, { ...D, recoilRandom: 0 }, i, 5));
check('random_jitter_bounded', kicks.every(([p], i) => Math.abs(p - plain[i][0]) <= Math.abs(plain[i][0]) * 0.21 + 1e-9)
  && kicks.every(([, y], i) => Math.abs(y - plain[i][1]) <= rifle.recoilPitch * 0.35 * 0.9 + 1e-9));
check('recoil_off_still_zero', sprayKick(rifle, { ...D, recoil: false }, 3, 1).join() === '0,0');

// ---------- movement inaccuracy ----------
const run = { speed: 6.4 * 0.88, onGround: true, crouched: false, scoped: false, ads: false };
const still = { ...run, speed: 0 };
const sp = (s: RoomSettings, st: typeof run) => spreadFor(rifle, s, st, 1);
const one = { ...D, moveSpread: 1 };
check('move_spread_default_1_35x', Math.abs((sp(D, run) - sp(D, still)) / (sp(one, run) - sp(one, still)) - 1.35) < 1e-9);
check('move_spread_still_unchanged', sp(D, still) === sp(one, still));
check('move_spread_air_scaled', sp(D, { ...still, onGround: false }) > sp(one, { ...still, onGround: false }));

// ---------- movement speed + bunny hop ----------
const top = (s: RoomSettings, jump: boolean) => {
  const pc = new PlayerController([{ min: [-500, -1, -500], max: [500, 0, 500], mat: 'floor' }]);
  pc.tune = moveTuning(s);
  pc.spawn({ pos: [0, 0, 0], yaw: 0 });
  for (let n = 0; n < 120; n++) pc.fixedUpdate({ ...NO_INPUT, forward: true }, 1 / 60); // reach full speed
  const z0 = pc.pos[2];
  let landSpeed = Infinity;
  for (let n = 0; n < 240; n++) {
    const wasAir = !pc.onGround;
    pc.fixedUpdate({ ...NO_INPUT, forward: true, jump: jump && n % 2 === 0 }, 1 / 60);
    if (wasAir && pc.onGround) landSpeed = Math.min(landSpeed, Math.hypot(pc.vel[0], pc.vel[2]));
  }
  return { dist: z0 - pc.pos[2], landSpeed, run: Math.hypot(pc.vel[0], pc.vel[2]) };
};
const fast = top({ ...D, moveSpeed: 1.2 }, false), normal = top(D, false);
check('move_speed_scales_run', Math.abs(moveTuning({ ...D, moveSpeed: 1.2 }).runSpeed - 6.4 * 1.2) < 1e-9 && fast.dist > normal.dist * 1.15, [fast.dist, normal.dist]);
const hopOff = top(D, true), hopOn = top({ ...D, bhop: true }, true);
check('bhop_off_landing_bleeds_speed', hopOff.landSpeed <= 6.4 * LAND_SLOW + 0.3, hopOff);
check('bhop_off_hopping_slower_than_running', hopOff.dist < normal.dist * 0.9 && hopOn.dist > hopOff.dist * 1.2, { off: hopOff.dist, on: hopOn.dist, run: normal.dist });
const g = newGuardState();
anchorAt(g, [0, 0, 0], 0);
const t0 = SPAWN_TRUST_MS + 1000;
g.anchor = { p: [0, 0, 0], t: t0 - 1000 };
check('guard_allows_admin_speed', moveOk(g, [9.5, 0, 0], t0, 1.3));
g.anchor = { p: [0, 0, 0], t: t0 - 1000 };
check('guard_still_blocks_teleport', !moveOk(g, [9.5, 0, 0], t0, 1));

// ---------- room: damage, host locks, colours ----------
let clock = 1_000_000;
type C = { id: string; msgs: ServerMsg[]; send(d: string | ArrayBuffer): void; close(): void };
const room = new GameRoom('TUNE', () => {}, { now: () => clock, autoTick: false, trustMoves: true });
const join = (name: string): C => {
  const c: C = { id: name, msgs: [], close() {}, send: (d) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); } };
  room.onConnect(c);
  room.onMessage(c, JSON.stringify({ t: 'join', name }));
  return c;
};
const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
const host = join('host'), b = join('b');
const P = (c: C) => room.players.get(c.id)!;
const reg = new RoomRegistry({});
reg.add('TUNE', room, true); // like server/index.ts: the room starts with the server's tuning
room.settings = sanitizeSettings({ damage: { rifle: 0.5, he: 2 } }, room.settings);
applyDamage(room, P(host), P(b), 36, WEAPONS.rifle, false, [0, 0, 0]);
check('server_damage_scaled', P(b).hp === 100 - 18, P(b).hp);
applyDamage(room, P(host), P(b), 20, WEAPONS.he, false, [0, 0, 0]);
check('server_he_damage_scaled', P(b).hp === 82 - 40, P(b).hp);
check('offline_damage_helper', scaleDamage(room.settings, 'rifle', 36) === 18 && scaleDamage(room.settings, 'flash', 10) === 10);
const before = room.settings;
send(host, { t: 'settings', s: { ...room.settings, damage: { ...room.settings.damage, awp: 3 }, moveSpeed: 1.3, bhop: true } });
check('host_cannot_change_locked', room.settings.damage.awp === 1 && room.settings.moveSpeed === 1 && room.settings.damage.rifle === before.damage.rifle);
check('host_can_toggle_bhop', room.settings.bhop === true);
send(b, { t: 'settings', s: { ...room.settings, bhop: false } });
check('guest_cannot_change', room.settings.bhop === true);

const ENV = adminEnv({ ADMIN_TOKEN: 'tuning-test-token' });
const api = (path: string, body: unknown) => adminApi(reg, { method: 'POST', path: `/api/admin/${path}`, body: JSON.stringify(body),
  contentType: 'application/json', auth: 'Bearer tuning-test-token' }, ENV);
check('admin_tuning_rejects_bad', api('tuning', { moveSpeed: 2 }).status === 400 && api('tuning', { damage: { rifle: 5 } }).status === 400
  && api('tuning', { damage: { bazooka: 1 } }).status === 400 && api('tuning', { bhop: 1 }).status === 400);
const res = api('tuning', { damage: { awp: 0.8 }, recoilRandom: 0.6, moveSpread: 2 });
const last = (c: C) => (c.msgs.filter((m) => m.t === 'room_settings').at(-1) as Extract<ServerMsg, { t: 'room_settings' }>).s;
check('admin_tuning_live_on_rooms', res.status === 200 && room.settings.damage.awp === 0.8 && room.settings.recoilRandom === 0.6
  && last(b).moveSpread === 2 && room.settings.damage.rifle === 0.5, room.settings);
check('admin_tuning_default_for_new_rooms', reg.tuning.recoilRandom === 0.6 && reg.tuning.damage.awp === 0.8 && reg.tuning.damage.rifle === 1);
const fresh = new GameRoom('NEWR', () => {}, { autoTick: false });
reg.add('NEWR', fresh, false);
check('new_room_gets_server_tuning', fresh.settings.recoilRandom === 0.6 && fresh.settings.moveSpread === 2);
check('admin_hostperms_rejects_bad', api('hostperms', { allow: { nuke: true } }).status === 400 && api('hostperms', { allow: { damage: 'yes' } }).status === 400);
check('admin_allows_damage_to_host', api('hostperms', { allow: { damage: true, bhop: false } }).status === 200
  && !hostPolicy.locked.includes('damage') && hostPolicy.locked.includes('bhop') && last(host).locked.includes('bhop'));
send(host, { t: 'settings', s: { ...room.settings, damage: { ...room.settings.damage, awp: 2 }, bhop: false } });
check('host_uses_new_permissions', room.settings.damage.awp === 2 && room.settings.bhop === true, room.settings);
const tel = adminApi(reg, { method: 'GET', path: '/api/admin/telemetry', auth: 'Bearer tuning-test-token' }, ENV).body as Record<string, any>;
check('telemetry_shows_tuning_and_perms', tel.tuning.moveSpread === 2 && tel.hostAllow.damage === true && tel.hostAllow.bhop === false);
api('hostperms', { allow: Object.fromEntries(DEFAULT_LOCKED.map((k) => [k, false]).concat([['bhop', true], ['damage', false]])) });
fresh.dispose();

// colours: unique accents inside a team, re-picked on a clash, every player has one
const more = ['c', 'd', 'e', 'f', 'g', 'h'].map(join);
send(host, { t: 'mode', mode: 'tdm' });
const roster = () => (host.msgs.filter((m) => m.t === 'roster').at(-1) as { roster: RosterEntry[] }).roster;
const uniqueInTeams = (r: RosterEntry[]) => (['red', 'blue'] as const).every((t) => {
  const a = r.filter((e) => e.team === t).map((e) => e.accent);
  return a.every((x) => typeof x === 'number' && x >= 0 && x < ACCENTS.length) && new Set(a).size === a.length;
});
check('accents_unique_per_team', uniqueInTeams(roster()), roster().map((e) => [e.team, e.accent]));
const mover = [host, b, ...more].find((c) => P(c).team === 'red')!;
const blueTaken = new Set([...room.players.values()].filter((p) => p.team === 'blue').map((p) => p.accent));
for (const p of room.players.values()) if (p.team === 'red' && p !== P(mover)) p.accent = [...blueTaken][0] ?? p.accent; // force future clashes
P(mover).accent = [...blueTaken][0];
send(mover, { t: 'team' });
check('team_switch_repicks_clashing_accent', uniqueInTeams(roster()), roster().map((e) => [e.team, e.accent]));
send(host, { t: 'mode', mode: 'ffa' });
const ffa = roster().map((e) => e.accent);
check('ffa_accents_all_unique', new Set(ffa).size === ffa.length, ffa);
check('palette_has_room_for_10', ACCENTS.length >= 10 && new Set(ACCENTS).size === ACCENTS.length);
room.dispose();

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAIL` : 'ALL PASS');
process.exit(failed ? 1 : 0);
