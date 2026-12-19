/**
 * Arsenal phase 2A: Desert Eagle, smoke + HE grenades, slot-4 cycling, host visual tiers,
 * match-end MVP. Pure rules plus the real GameRoom on a fake clock (no network).
 *   npm run test:arsenal2
 */
import type { MapBox, Vec3 } from '../src/mapData';
import type { Loadout, ServerMsg } from '../src/protocol';
import { SLOTS, WEAPONS, hitDamage } from '../src/weaponDefs';
import { DEFUSAL, PRICES } from '../src/defusalRules';
import { DEFAULT_SETTINGS } from '../src/presets';
import { Recoil, spreadFor } from '../src/recoil';
import { castRay } from '../src/hitscan';
import { HE, SMOKE, heDamage, insideSmoke, simulateUtility, smokeBlocks, type SmokeCloud } from '../src/utilityRules';
import { radarLos, visibleBlips } from '../src/radar';
import { Inventory } from '../src/inventory';
import { TIER_FLAGS, flagsFor } from '../src/visualTiers';
import { PLAYER_CFG } from '../src/playerController';
import { GameRoom } from '../server/gameRoom';
import { MatchStats } from '../server/matchStats';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: info ?? null }; if (!ok) failed++; };

let clock = 1_000_000;
type C = { id: string; msgs: ServerMsg[]; send(d: string | ArrayBuffer): void; close(): void };
const mkRoom = () => {
  const room = new GameRoom('ARS2', () => {}, { now: () => clock, autoTick: false, trustMoves: true });
  const join = (name: string): C => {
    const c: C = { id: name, msgs: [], close() {}, send: (d) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); } };
    room.onConnect(c);
    room.onMessage(c, JSON.stringify({ t: 'join', name }));
    room.onMessage(c, JSON.stringify({ t: 'ping', ts: 0, rtt: 0, interp: 0 })); // zero latency: no rewind
    return c;
  };
  const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
  const run = (ms: number) => { for (let t = 0; t < ms; t += 50) { clock += 50; room.tick(); } };
  const P = (c: C) => room.players.get(c.id)!;
  const of = <T extends ServerMsg['t']>(c: C, t: T) => c.msgs.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[];
  const at = (c: C, p: Vec3, w = 'rifle') => send(c, { t: 'state', life: P(c).life, p, y: 0, x: 0, c: 0, w });
  const eye = (c: C): Vec3 => [P(c).p[0], P(c).p[1] + PLAYER_CFG.standEye, P(c).p[2]];
  return { room, join, send, run, P, of, at, eye };
};

// ---------- 1) Desert Eagle ----------
const DE = WEAPONS.deagle;
check('deagle_def', DE.magSize === 7 && DE.reserve === 35 && PRICES.deagle === 700 && DE.name.includes('DEAGLE'));
check('deagle_one_tap_head_to_32m', [0, 10, 20, 32].every((d) => hitDamage(DE, true, false, false, d) >= 100),
  [0, 10, 20, 32].map((d) => hitDamage(DE, true, false, false, d)));
check('deagle_head_falls_off_far', hitDamage(DE, true, false, false, 60) < 100 && hitDamage(DE, true, false, false, 200) >= Math.round(DE.damage * DE.headMultiplier * 0.5));
check('deagle_body_52', hitDamage(DE, false) === 52);
check('wire_ids_fit_3_bits', SLOTS.length <= 8 && SLOTS.slice(0, 5).join() === 'rifle,pistol,knife,flash,awp');
{ // slow reset: 0.45 s between shots — a P-12 spray starts over (CS:GO 0.4 s), the Deagle's keeps climbing
  const s = DEFAULT_SETTINGS, still = { speed: 0, onGround: true, crouched: false, scoped: false, ads: false };
  const fire = (def: typeof DE) => {
    const r = new Recoil();
    for (let i = 0; i < 3; i++) { if (i) for (let t = 0; t < 27; t++) r.tick(1 / 60, def, s); r.fire(def, s, false); }
    return r.shots;
  };
  check('deagle_slow_reset', fire(DE) === 3 && fire(WEAPONS.pistol) === 1, { deagle: fire(DE), pistol: fire(WEAPONS.pistol) });
  check('deagle_spam_spread', spreadFor(DE, s, still, 3) > spreadFor(DE, s, still, 0) * 5, [spreadFor(DE, s, still, 0), spreadFor(DE, s, still, 3)]);
}
{ // Defusal: buy for $700, replaces the P-12 in slot 2, max one
  const { room, join, send, run, of } = mkRoom();
  const t = join('t'), ct = join('ct');
  send(t, { t: 'mode', mode: 'defusal' });
  run(50);
  const loadout = (c: C): Loadout => of(c, 'loadout').at(-1)!.l;
  send(t, { t: 'buy', item: 'deagle' });
  const l = loadout(t);
  check('defusal_buy_deagle_700', of(t, 'buyres').at(-1)!.ok && l.secondary === 'deagle' && l.money === DEFUSAL.startMoney - 700, l);
  send(t, { t: 'buy', item: 'deagle' });
  check('deagle_buy_once', of(t, 'buyres').at(-1)!.reason === 'Already owned');
  send(ct, { t: 'buy', item: 'smoke' }); send(ct, { t: 'buy', item: 'smoke' });
  check('smoke_300_max_1', loadout(ct).smokes === 1 && loadout(ct).money === DEFUSAL.startMoney - 300 && of(ct, 'buyres').at(-1)!.reason === 'Max 1 smoke');
  send(ct, { t: 'buy', item: 'he' });
  check('he_300', loadout(ct).hes === 1 && loadout(ct).money === DEFUSAL.startMoney - 600);
  room.dispose();
}
{ // FFA, server-side: one Deagle tap to the head at ~24 m kills
  const { room, join, send, P, of, at, eye } = mkRoom();
  const a = join('a'), b = join('b');
  let pair: [Vec3, Vec3] | null = null;
  for (let x = -20; x <= 20 && !pair; x += 1) for (let z = -20; z <= 20 && !pair; z += 1) {
    const p: Vec3 = [x, 0, z], q: Vec3 = [x, 0, z - 24];
    const e: Vec3 = [x, PLAYER_CFG.standEye, z], hd: Vec3 = [x, 1.6, z - 24];
    const d = Math.hypot(...hd.map((v, i) => v - e[i]) as Vec3);
    const blocked = (pt: Vec3) => room.map.boxes.some((bx) => pt[0] > bx.min[0] - 0.4 && pt[0] < bx.max[0] + 0.4 && pt[2] > bx.min[2] - 0.4 && pt[2] < bx.max[2] + 0.4 && bx.max[1] > 0.1 && bx.min[1] < 2);
    if (!blocked(p) && !blocked(q) && !castRay(e, hd.map((v, i) => (v - e[i]) / d) as Vec3, d, room.map.boxes, [])) pair = [p, q];
  }
  check('found_open_24m_lane', !!pair);
  if (pair) {
    at(a, pair[0], 'deagle'); at(b, pair[1]);
    const o = eye(a), head: Vec3 = [pair[1][0], 1.4 + 0.02 + 0.18, pair[1][2]];
    const len = Math.hypot(...head.map((v, i) => v - o[i]) as Vec3);
    send(a, { t: 'shot', o, d: head.map((v, i) => (v - o[i]) / len), w: 'deagle', hit: { id: b.id, part: 'head' } });
    const hit = of(a, 'hit').at(-1);
    check('deagle_one_tap_kill_server', !!hit && hit.head && hit.dmg >= 100 && !P(b).alive, hit);
  }
  room.dispose();
}

// ---------- 2) Smoke ----------
{
  const { room, join, send, run, P, of, eye } = mkRoom();
  const a = join('a'), b = join('b');
  const throwAt = clock;
  check('free_play_utility', P(a).flashes === 2 && P(a).smokes === 1 && P(a).hes === 1);
  send(a, { t: 'throw', o: eye(a), d: [0.3, 0.2, 0.93], g: 'smoke' });
  send(a, { t: 'throw', o: eye(a), d: [0.3, 0.2, 0.93], g: 'smoke' }); // only one smoke: ignored
  check('smoke_relayed_with_kind', of(b, 'throw').length === 1 && of(b, 'throw')[0].g === 'smoke' && P(a).smokes === 0);
  run(1500);
  const sm = of(b, 'smoke');
  check('smoke_pops_once_by_1_4s', sm.length === 1 && sm[0].id === a.id, sm);
  if (sm[0]) {
    const pop = sm[0].expiresAt - SMOKE.durationMs;
    check('smoke_lasts_15s', pop > throwAt && pop <= throwAt + SMOKE.fuse * 1000 + 50, { pop: pop - throwAt });
    const c: SmokeCloud = { id: 'a', p: [sm[0].x, sm[0].y, sm[0].z], at: pop, expiresAt: sm[0].expiresAt };
    const land = simulateUtility('smoke', eye(a), [0.3, 0.2, 0.93].map((v) => v / Math.hypot(0.3, 0.2, 0.93)) as Vec3, room.map);
    check('smoke_server_matches_client_sim', Math.hypot(...land.p.map((v, i) => v - c.p[i]) as Vec3) < 0.02);
    // Radar: a cloud between you and an enemy hides the dot until it fades.
    const me: Vec3 = [c.p[0] - 6, c.p[1] + 1.6, c.p[2]], foe: Vec3 = [c.p[0] + 6, c.p[1] + 1.2, c.p[2]];
    const info = { blips: [{ id: 'x', p: foe, mate: false, shotAt: -Infinity }], bomb: null, side: null, team: null };
    const blips = (now: number) => visibleBlips(info, now, (_id, p) => radarLos(me, [p[0], p[1], p[2]], [], [c], now)).length;
    check('smoke_blocks_radar_los', blips(pop + 5000) === 0 && blips(pop - 10) === 1 && blips(c.expiresAt + 1) === 1,
      [blips(pop + 5000), blips(pop - 10), blips(c.expiresAt + 1)]);
    check('smoke_veil_inside_only', insideSmoke([c.p[0], c.p[1] + 1.5, c.p[2]], [c], pop + 3000) > 0.9
      && insideSmoke(me, [c], pop + 3000) === 0);
    check('smoke_side_line_clear', !smokeBlocks(me, [me[0], me[1], me[2] + 12], [c], pop + 5000));
  }
  room.dispose();
}

// ---------- 3) HE ----------
check('he_falloff', heDamage([0, 0, 0], [0, -HE.chest, 0], []) === 98 && heDamage([0, 0, 0], [HE.radius, -HE.chest, 0], []) === 0
  && Math.abs(heDamage([0, 0, 0], [HE.radius / 2, -HE.chest, 0], []) - 49) <= 1);
{
  const wall: MapBox = { min: [1, -1, -3], max: [1.3, 4, 3] } as MapBox;
  const open = heDamage([0, 0, 0], [2.5, -HE.chest, 0], []), shut = heDamage([0, 0, 0], [2.5, -HE.chest, 0], [wall]);
  check('he_wall_cuts_65pct', Math.abs(shut - Math.round(open * 0.35)) <= 1 && shut < open, { open, shut });
}
{
  const { room, join, send, run, P, of, at, eye } = mkRoom();
  const a = join('a'), b = join('b'), c = join('c');
  const o = eye(a), d: Vec3 = [0, 0.3, 0.954];
  const land = simulateUtility('he', o, d.map((v) => v / Math.hypot(...d)) as Vec3, room.map);
  at(b, [land.p[0] + 2, land.p[1], land.p[2]]);
  at(c, [land.p[0] + 30, land.p[1], land.p[2]]);
  const expect = heDamage(land.p, P(b).p, room.map.boxes);
  send(a, { t: 'throw', o, d, g: 'he' });
  run(1600);
  check('he_not_before_fuse', of(b, 'he').length === 0);
  run(400);
  const hits = of(c, 'hit').filter((h) => h.shooter === a.id);
  check('he_server_aoe', of(b, 'he').length === 1 && hits.length === 1 && hits[0].target === b.id && hits[0].dmg === expect && P(b).hp === 100 - expect,
    { expect, hits });
  check('he_out_of_range_untouched', P(c).hp === 100);
  room.dispose();
}

// ---------- 4) Slot 4 cycling / slot 2 ----------
{
  const inv = new Inventory();
  inv.apply({ primary: null, secondary: 'pistol', flashes: 1, smokes: 1, hes: 1 });
  const seq = [inv.pick(3, 'rifle')!];
  for (let i = 0; i < 3; i++) seq.push(inv.pick(3, seq.at(-1)!)!);
  check('slot4_cycles_flash_smoke_he', seq.join() === 'flash,smoke,he,flash', seq);
  inv.apply({ primary: null, secondary: 'deagle', flashes: 0, smokes: 0, hes: 1 });
  check('slot4_only_owned', inv.pick(3, 'knife') === 'he' && inv.pick(3, 'he') === 'he');
  check('deagle_replaces_p12', inv.pick(1, 'knife') === 'deagle' && !inv.owns('pistol'));
  const free = new Inventory();
  check('free_slot2_toggles', free.pick(1, 'rifle') === 'deagle' && free.pick(1, 'deagle') === 'pistol');
}

// ---------- 5) Visual tiers ----------
{
  const { room, join, send, of } = mkRoom();
  const h = join('h'), x = join('x');
  send(h, { t: 'settings', s: { visualTier: 'heavy' } });
  check('host_tier_syncs_to_all', room.settings.visualTier === 'heavy' && of(x, 'room_settings').at(-1)?.s.visualTier === 'heavy');
  send(x, { t: 'settings', s: { visualTier: 'minimal' } });
  check('non_host_tier_rejected', room.settings.visualTier === 'heavy' && of(x, 'room_settings').at(-1)?.s.visualTier === 'heavy');
  send(h, { t: 'settings', s: { visualTier: 'ultra', visualFlags: { fog: 'yes', shells: true } } });
  check('bad_tier_sanitized', room.settings.visualTier === 'heavy' && room.settings.visualFlags.shells && typeof room.settings.visualFlags.fog === 'boolean');
  send(h, { t: 'settings', s: { visualTier: 'custom', visualFlags: { ...TIER_FLAGS.minimal, decals: true } } });
  const f = flagsFor(room.settings.visualTier, room.settings.visualFlags);
  check('custom_flags_apply', room.settings.visualTier === 'custom' && f.decals && !f.detailedGuns && of(x, 'room_settings').at(-1)?.s.visualFlags.decals === true);
  check('tier_table', !TIER_FLAGS.minimal.detailedGuns && TIER_FLAGS.light.inspect && !TIER_FLAGS.light.shells && TIER_FLAGS.heavy.shells && TIER_FLAGS.heavy.fog
    && DEFAULT_SETTINGS.visualTier === 'light');
  room.dispose();
}

// ---------- 6) MVP ----------
{
  const s = new MatchStats();
  s.kill('a', 'b'); s.kill('a', 'c'); s.kill('b', 'a'); s.kill('c', 'b'); s.kill('c', 'b'); s.plant('c');
  const names = new Map([['a', 'Ana'], ['b', 'Bo'], ['c', 'Cy']]);
  const m = s.summary(names)!;
  check('mvp_most_kills_plants_tiebreak', m.mvp === 'Cy' && m.kills === 2 && m.plants === 1, m);
  check('mvp_top_kd', m.best === 'Ana' || m.best === 'Cy', m); // both 2 / 1 — first found wins
  s.reset();
  check('mvp_reset', s.summary(names) === null);
}
{ // Through the room: the match-end round state carries the MVP summary.
  const { room, join, send, run, P } = mkRoom();
  const t = join('t'), ct = join('ct');
  send(t, { t: 'mode', mode: 'defusal' });
  send(t, { t: 'settings', s: { roundsToWin: 5 } });
  let guard = 0;
  while (!room.defusal!.state().matchWinner && guard++ < 20) {
    run(DEFUSAL.freezeMs + 100);
    if (P(t).team === 'red' && P(ct).alive && P(t).alive) { room.kill(P(ct)); P(t).kills++; room.defusal!.onKill(P(t), P(ct), WEAPONS.rifle); }
    else if (P(ct).alive && P(t).alive) { room.kill(P(t)); P(ct).kills++; room.defusal!.onKill(P(ct), P(t), WEAPONS.rifle); }
    run(8000);
  }
  const st = room.defusal!.state();
  check('match_end_has_mvp', !!st.matchWinner && !!st.mvp && st.mvp.kills >= 3, st.mvp);
  room.dispose();
}

console.log(JSON.stringify(results, null, 2));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
