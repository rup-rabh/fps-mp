/**
 * Gunplay presets + room settings (npm run test:presets):
 *   auto-reload, CS:GO deterministic spray, Valorant first shot / burst reset / seeded sway / ADS / decel,
 *   recoil:false + low gravity, and host-only `room_settings` on a real GameRoom (fake clock).
 */
import { WeaponSystem, type FireContext, type WeaponEvents } from '../src/weapons';
import { WEAPONS } from '../src/weaponDefs';
import { NO_INPUT, PlayerController, type MoveInput } from '../src/playerController';
import { Recoil, spreadFor, sprayKick } from '../src/recoil';
import { DEFAULT_SETTINGS, LOW_GRAVITY, moveTuning, sanitizeSettings, type RoomSettings } from '../src/presets';
import { GameRoom } from '../server/gameRoom';
import type { MapBox, Vec3 } from '../src/mapData';
import type { ServerMsg } from '../src/protocol';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };
// Base patterns: recoil randomness off here (tests/tuning.test.ts covers the random jitter on top).
const CSGO: RoomSettings = { ...DEFAULT_SETTINGS, recoilRandom: 0 };
const VALO: RoomSettings = { ...DEFAULT_SETTINGS, preset: 'valorant', recoilRandom: 0 };
const ARCADE: RoomSettings = { ...DEFAULT_SETTINGS, recoil: false };
const DT = 1 / 60;

// ---------- weapon state machine ----------
function rig(rules: RoomSettings) {
  const log = { fired: 0, reloads: 0, dry: 0 };
  const ev: WeaponEvents = {
    onFire: () => log.fired++, onThrow() {}, onReload: () => log.reloads++, onDryFire: () => log.dry++, onSwitch() {}, onScope() {},
  };
  const w = new WeaponSystem(ev, 1);
  w.setRules(rules);
  const ctx = (trigger: boolean, secondary = false): FireContext =>
    ({ trigger, secondary, eye: [0, 1.65, 0], yaw: 0, pitch: 0, speed: 0, onGround: true, crouched: false });
  const run = (sec: number, trigger = false, secondary = false) => { for (let i = 0; i < Math.round(sec * 60); i++) w.tick(DT, ctx(trigger, secondary)); };
  const tap = () => { w.tick(DT, ctx(true)); w.tick(DT, ctx(false)); };
  const rightClick = () => { w.tick(DT, ctx(false, true)); w.tick(DT, ctx(false)); };
  run(1); // deploy
  return { w, log, run, tap, rightClick };
}

{ // Rifle: empty the mag, auto-reload starts after the 0.25 s beat and refills.
  const r = rig(CSGO);
  r.run(2.95, true); // 30 rounds at 0.1 s: the last leaves at 2.9 s
  const emptyAt = r.w.mag;
  r.run(0.1);
  const waiting = r.w.reloadProgress === null && r.log.reloads === 0;
  r.run(0.25);
  check('auto_reload_rifle_after_beat', emptyAt === 0 && waiting && r.w.reloadProgress !== null && r.log.reloads === 1, { emptyAt, reloads: r.log.reloads });
  r.run(WEAPONS.rifle.reloadTime + 0.1);
  check('auto_reload_refills_mag', r.w.mag === WEAPONS.rifle.magSize, r.w.mag);
}
for (const id of ['pistol', 'awp'] as const) { // the same for the pistol and the AWP (semi-auto: tap the trigger)
  const r = rig(CSGO);
  r.w.switchTo(id);
  r.run(1);
  for (let i = 0; i < 80 && r.w.mag > 0; i++) { r.tap(); r.run(WEAPONS[id].fireInterval); }
  r.run(0.5);
  check(`auto_reload_${id}`, r.w.mag === 0 && r.log.reloads === 1 && r.w.reloadProgress !== null, { mag: r.w.mag, reloads: r.log.reloads });
}
{ // autoReload off: nothing happens by itself; clicking at 0 reloads at once (no empty click while ammo remains).
  const r = rig({ ...CSGO, autoReload: false });
  r.run(2.95, true); // 30 rounds at 0.1 s: the last leaves at 2.9 s
  r.run(1);
  const idle = r.log.reloads === 0 && r.w.reloadProgress === null;
  r.tap();
  check('auto_reload_off_waits_for_click', r.w.mag === 0 && idle && r.log.reloads === 1 && r.log.dry === 0, r.log);
}
{ // Switching weapons during the beat (or during the reload) cancels it cleanly.
  const r = rig(CSGO);
  r.run(2.95, true); // 30 rounds at 0.1 s: the last leaves at 2.9 s
  r.run(0.1);
  r.w.switchTo('pistol');
  r.run(0.5);
  const pistolUntouched = r.w.reloadProgress === null && r.log.reloads === 0;
  r.w.switchTo('rifle');
  r.run(1);
  check('switch_cancels_auto_reload', pistolUntouched && r.w.reloadProgress === null && r.w.mag === 0, r.log);
  r.w.reload();
  r.run(0.5);
  r.w.onKey('Digit2');
  r.run(3);
  r.w.onKey('KeyQ');
  check('switch_cancels_manual_reload_R_still_works', r.log.reloads === 1 && r.w.current === 'rifle' && r.w.mag === 0, r.log);
}

// ---------- spray patterns ----------
const rifle = WEAPONS.rifle;
const rel = (s: [number, number][]) => s.map(([p, y]) => [(p - s[0][0]).toFixed(9), (y - s[0][1]).toFixed(9)].join()); // offsets from spray start
function spray(rules: RoomSettings, n: number, rec = new Recoil()) {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    out.push([rec.pitch, rec.yaw]);
    rec.fire(rifle, rules, false);
    for (let t = 0; t < 6; t++) rec.tick(DT, rifle, rules); // 0.1 s between bullets
  }
  return out;
}
{
  const rec = new Recoil();
  const a = spray(CSGO, 30, rec);
  for (let t = 0; t < 120; t++) rec.tick(DT, rifle, CSGO); // let go: recover + reset
  const recovered = Math.abs(rec.pitch) < 0.01 && rec.shots === 0;
  const b = spray(CSGO, 30, rec);
  check('csgo_spray_deterministic_and_repeatable', recovered && rel(a).join() === rel(b).join(), { recovered });
  const climb = a.slice(1, 7).every(([p, y], i) => p > a[i][0] && y === 0);
  const yaws = a.slice(7).map(([, y]) => y);
  check('csgo_climbs_1_to_6_then_s_curve', climb && Math.max(...yaws) > 0.01 && Math.min(...yaws) < -0.005, { maxYaw: Math.max(...yaws), minYaw: Math.min(...yaws) });
  const vr = new Recoil(), v1 = spray(VALO, 20, vr);
  for (let t = 0; t < 240; t++) vr.tick(DT, rifle, VALO);
  const v2 = spray(VALO, 20, vr);
  check('valorant_sway_seeded_per_spray', rel(v1).slice(0, 5).join() === rel(v2).slice(0, 5).join() && rel(v1).join() !== rel(v2).join()
    && sprayKick(rifle, VALO, 10, 7).join() === sprayKick(rifle, VALO, 10, 7).join());
}
{
  const still = { speed: 0, onGround: true, crouched: false, scoped: false, ads: false };
  check('valorant_tighter_first_shot', spreadFor(rifle, VALO, still, 0) < spreadFor(rifle, CSGO, still, 0) * 0.6);
  const burst = (rules: RoomSettings) => {
    const rec = new Recoil();
    for (let i = 0; i < 3; i++) { rec.fire(rifle, rules, false); for (let t = 0; t < 6; t++) rec.tick(DT, rifle, rules); }
    for (let t = 0; t < 15; t++) rec.tick(DT, rifle, rules); // 0.25 s pause
    return rec;
  };
  const v = burst(VALO), c = burst(CSGO);
  check('valorant_faster_burst_reset', v.shots === 0 && c.shots === 3 && v.pitch < c.pitch * 0.7, { v: [v.shots, v.pitch], c: [c.shots, c.pitch] });
  const run = { ...still, speed: 5 }, air = { ...still, onGround: false };
  check('moving_and_air_spread_penalty', spreadFor(rifle, CSGO, run, 0) > 10 * spreadFor(rifle, CSGO, still, 0) && spreadFor(rifle, CSGO, air, 0) > spreadFor(rifle, CSGO, run, 0)
    && spreadFor(rifle, CSGO, { ...still, speed: 1.1 }, 0) === spreadFor(rifle, CSGO, still, 0));
  check('recoil_off_zeroes_kick_and_moving_spread', spray(ARCADE, 30).every(([p, y]) => p === 0 && y === 0)
    && spreadFor(rifle, ARCADE, run, 5) === spreadFor(rifle, ARCADE, still, 5) && spreadFor(rifle, ARCADE, air, 0) === spreadFor(rifle, ARCADE, still, 0));
}

// ---------- Valorant rifle ADS ----------
{
  const r = rig(VALO);
  r.rightClick();
  const on = r.w.ads && r.w.fovFor(74) < 74 && r.w.fovFor(74) > 55 && Math.abs(r.w.moveMult - rifle.moveMult * 0.72) < 1e-9;
  const shots = (rr: ReturnType<typeof rig>) => { const f = rr.log.fired; rr.run(1, true); return rr.log.fired - f; };
  const adsShots = shots(r), hipShots = shots(rig(VALO));
  r.w.reload();
  const offOnReload = !r.w.ads;
  r.run(3);
  r.rightClick();
  r.w.switchTo('pistol');
  const c = rig(CSGO);
  c.rightClick();
  check('valorant_ads_zoom_slower_fire_unscopes', on && adsShots < hipShots && offOnReload && !r.w.ads && !c.w.ads, { adsShots, hipShots });
}

// ---------- movement: deceleration, counter-strafe, low gravity ----------
const flat: MapBox[] = [{ min: [-200, -1, -200], max: [200, 0, 200], mat: 'floor' }];
function mover(rules: RoomSettings) {
  const p = new PlayerController(flat);
  p.tune = moveTuning(rules);
  p.spawn({ pos: [0, 0, 0], yaw: 0 });
  const go = (input: MoveInput, ticks: number) => { for (let i = 0; i < ticks; i++) p.fixedUpdate(input, DT); };
  return { p, go };
}
const fwd = { ...NO_INPUT, forward: true };
function ticksToStop(rules: RoomSettings, input: MoveInput) {
  const m = mover(rules);
  m.go(fwd, 120);
  const top = m.p.horizontalSpeed;
  let n = 0;
  while (-m.p.vel[2] > 0.1 && n < 300) { m.go(input, 1); n++; } // forward (-Z) speed gone
  return { top, n };
}
{
  const c = ticksToStop(CSGO, NO_INPUT), v = ticksToStop(VALO, NO_INPUT), cs = ticksToStop(CSGO, { ...NO_INPUT, back: true });
  check('preset_top_speeds', Math.abs(c.top - 6.4) < 0.05 && Math.abs(v.top - 5.7) < 0.05, { c: c.top, v: v.top });
  const top = (rules: RoomSettings, extra: Partial<MoveInput>) => { const m = mover(rules); m.go({ ...fwd, ...extra }, 120); return m.p.horizontalSpeed; };
  const slow = [CSGO, VALO].map((r) => [top(r, { walk: true }) / moveTuning(r).walkSpeed, top(r, { crouch: true }) / moveTuning(r).crouchSpeed]);
  check('walk_and_crouch_reach_their_speed', slow.flat().every((k) => k > 0.98 && k < 1.001), slow);
  check('valorant_higher_ground_deceleration', v.n < c.n * 0.6, { valo: v.n, csgo: c.n });
  check('csgo_counter_strafe_stops_faster', cs.n < c.n, { counter: cs.n, release: c.n });
  const peak = (rules: RoomSettings) => {
    const m = mover(rules);
    m.go(NO_INPUT, 5);
    let top = 0;
    m.p.fixedUpdate({ ...NO_INPUT, jump: true }, DT);
    for (let i = 0; i < 200; i++) { m.go(NO_INPUT, 1); top = Math.max(top, m.p.pos[1]); }
    return top;
  };
  const hi = peak({ ...CSGO, gravity: 'low' }), lo = peak(CSGO);
  check('low_gravity_multiplier_and_higher_jump', moveTuning({ ...CSGO, gravity: 'low' }).gravityScale === LOW_GRAVITY && LOW_GRAVITY < 1
    && moveTuning(CSGO).gravityScale === 1 && hi > lo * 1.6, { low: hi, normal: lo });
  const m = mover(VALO);
  m.go(fwd, 120);
  m.p.tag();
  m.go(fwd, 2);
  const slowed = m.p.horizontalSpeed;
  m.go(fwd, 60);
  check('valorant_tagging_45pct_for_025s', slowed <= 5.7 * 0.45 + 1e-6 && m.p.horizontalSpeed > 5.6, { slowed, after: m.p.horizontalSpeed });
}

// ---------- server: host-only room_settings ----------
{
  const clock = 1_000_000;
  const room = new GameRoom('PRST', () => {}, { now: () => clock, autoTick: false, trustMoves: true });
  type C = { id: string; msgs: ServerMsg[]; send(d: string | ArrayBuffer): void; close(): void };
  const conn = (name: string): C => {
    const c: C = { id: name.toLowerCase(), msgs: [], send: (d: string | ArrayBuffer) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); }, close() {} };
    room.onConnect(c);
    room.onMessage(c, JSON.stringify({ t: 'join', name }));
    return c;
  };
  const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
  const last = (c: C) => (c.msgs.filter((m) => m.t === 'room_settings') as Extract<ServerMsg, { t: 'room_settings' }>[]).at(-1)?.s;
  const host = conn('Host'), guest = conn('Guest');
  check('defaults_sent_on_join', [host, guest].every((c) => JSON.stringify(last(c)) === JSON.stringify(DEFAULT_SETTINGS)));
  const hostBefore = host.msgs.length;
  send(guest, { t: 'settings', s: { preset: 'valorant', gravity: 'low' } });
  check('non_host_rejected', room.settings.preset === 'csgo' && room.settings.gravity === 'normal' && last(guest)?.preset === 'csgo'
    && host.msgs.slice(hostBefore).every((m) => m.t !== 'room_settings'));
  send(host, { t: 'settings', s: { preset: 'valorant', recoil: false, gravity: 'zero', sounds: 'yes', bogus: 1 } });
  const s = room.settings;
  check('host_change_broadcast_to_all', s.preset === 'valorant' && !s.recoil && s.gravity === 'normal' && s.sounds
    && [host, guest].every((c) => JSON.stringify(last(c)) === JSON.stringify(s)), s);
  send(host, { t: 'map', map: 'sandstone' });
  check('settings_survive_map_switch', room.settings.preset === 'valorant' && !room.settings.recoil);
  check('sanitize_rejects_garbage', JSON.stringify(sanitizeSettings('nope')) === JSON.stringify(DEFAULT_SETTINGS)
    && sanitizeSettings({ preset: 'quake', autoReload: 0 }).autoReload === true);

  // Tagging is decided by the server: a non-lethal knife slash slows the target only under Valorant rules.
  const P = (c: C) => room.players.get(c.id)!;
  const slash = () => {
    const spot = P(guest).p;
    const st = (c: C, p: Vec3) => send(c, { t: 'state', life: P(c).life, p, y: Math.PI, x: 0, c: 0, w: 'knife' });
    st(guest, spot);
    st(host, [spot[0], spot[1], spot[2] - 1.4]);
    const d: Vec3 = [0, 0.9 - 1.65, 1.4], l = Math.hypot(...d);
    P(host).guard.nextShotAt = -Infinity;
    send(host, { t: 'shot', o: [spot[0], spot[1] + 1.65, spot[2] - 1.4], d: d.map((v) => v / l), w: 'knife', hit: { id: guest.id, part: 'body' } });
    return (guest.msgs.filter((m) => m.t === 'hit') as Extract<ServerMsg, { t: 'hit' }>[]).at(-1);
  };
  const valoHit = slash();
  send(host, { t: 'settings', s: { preset: 'csgo' } });
  P(guest).hp = 100;
  const csHit = slash();
  check('server_tags_only_under_valorant', valoHit?.tag === 1 && !!csHit && csHit.tag === undefined, { valoHit, csHit });
  room.dispose();
}

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
