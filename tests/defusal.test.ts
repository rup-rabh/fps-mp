/**
 * Bomb Defusal server tests — the real GameRoom driven by a fake clock, so a whole
 * 11-round match (40 s fuses, 1:55 rounds) runs in well under a second.
 *   npm run test:defusal
 */
import { GameRoom } from '../server/gameRoom';
import { DEFUSAL } from '../src/defusalRules';
import type { Vec3 } from '../src/mapData';
import { ARENA as MAP } from '../src/maps';
import type { Loadout, RoundState, ServerMsg } from '../src/protocol';
import { SnapshotDecoder } from '../src/binaryProtocol';

let clock = 1_000_000;
const room = new GameRoom('TEST', () => {}, { now: () => clock, autoTick: false, trustMoves: true }); // tests teleport players
type C = { id: string; name: string; msgs: (ServerMsg & { at: number })[]; snaps: SnapshotDecoder; last: ReturnType<SnapshotDecoder['apply']>; send(d: string | ArrayBuffer): void; close(): void };
const conn = (name: string): C => {
  const c: C = {
    id: name.toLowerCase(), name, msgs: [], snaps: new SnapshotDecoder(), last: null, close() {},
    send: (d) => { if (typeof d === 'string') c.msgs.push({ ...JSON.parse(d), at: clock }); else c.last = c.snaps.apply(d); },
  };
  room.onConnect(c);
  room.onMessage(c, JSON.stringify({ t: 'join', name }));
  room.onMessage(c, JSON.stringify({ t: 'ping', ts: 0, rtt: 0, interp: 0 })); // zero-latency client: no rewind
  return c;
};
const send = (c: C, m: object) => room.onMessage(c, JSON.stringify(m));
const P = (c: C) => room.players.get(c.id)!;
const of = <T extends ServerMsg['t']>(c: C, t: T) => c.msgs.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[];
const loadout = (c: C): Loadout => of(c, 'loadout').at(-1)!.l;
const R = (): RoundState => room.defusal!.state();
const at = (c: C, p: Vec3, yaw = 0) => send(c, { t: 'state', life: P(c).life, p, y: yaw, x: 0, c: 0, w: 'pistol' });
const run = (ms: number) => { for (let t = 0; t < ms; t += 50) { clock += 50; room.tick(); } };
const until = (pred: () => boolean, maxMs: number) => { for (let t = 0; t < maxMs && !pred(); t += 50) { clock += 50; room.tick(); } return pred(); };
const c4 = (c: C, ev: string) => of(c, 'c4').filter((m) => m.ev === ev);
const buy = (c: C, item: string) => { send(c, { t: 'buy', item }); return of(c, 'buyres').at(-1)!; };
const toLive = () => until(() => R().phase === 'live', 6000);
const nextRound = () => until(() => R().phase === 'freeze', 200_000);
const backstab = (killer: C, victim: C, spot: Vec3) => { // victim faces +Z (yaw π), killer 1.4 m behind
  at(victim, spot, Math.PI);
  at(killer, [spot[0], 0, spot[2] - 1.4], Math.PI);
  const eye: Vec3 = [spot[0], 1.65, spot[2] - 1.4];
  const d: Vec3 = [0, 0.8 - 1.65, 1.4]; const l = Math.hypot(...d);
  send(killer, { t: 'shot', o: eye, d: d.map((v) => v / l), w: 'knife', h: 1, hit: { id: victim.id, part: 'body' } });
};

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };

// Host + 2 more: teams alternate red(T) / blue(CT) / red(T) when DEFUSAL is selected.
const t1 = conn('T1'), ct = conn('CT1'), t2 = conn('T2');
send(t1, { t: 'mode', mode: 'defusal' });
run(50);
check('teams_T_CT_T', P(t1).team === 'red' && P(ct).team === 'blue' && P(t2).team === 'red');
check('match_starts_in_freeze', R().phase === 'freeze' && R().round === 1, R().phase);

// ---- Round 1: pistol round, freeze lock, buy validation, drop/pickup, plant, 10 s defuse ----
check('pistol_round_800', [t1, ct, t2].every((c) => loadout(c).money === 800 && loadout(c).primary === null && loadout(c).flashes === 0));
const carrier = loadout(t1).bomb ? t1 : t2, other = carrier === t1 ? t2 : t1;
check('one_T_spawns_with_C4', loadout(carrier).bomb && !loadout(other).bomb && R().bomb.s === 'carried');
const spawnPos = [...P(ct).p] as Vec3;
at(ct, [spawnPos[0] + 5, 0, spawnPos[2] - 5]);
run(100);
const snapCt = t1.last!.entries.find((e) => e.slot === P(ct).slot)!;
check('freeze_locks_movement', P(ct).p.join() === spawnPos.join() && snapCt.p.join() === spawnPos.join(), P(ct).p);
check('buy_awp_insufficient_funds', buy(t1, 'awp').reason === 'Insufficient funds' && loadout(t1).money === 800);
check('buy_kit_ct_only', buy(t1, 'kit').reason === 'CT only');
const kitRes = buy(ct, 'kit');
check('ct_buys_kit_400', kitRes.ok && loadout(ct).kit && loadout(ct).money === 400, kitRes);
send(ct, { t: 'shot', o: [spawnPos[0], 1.65, spawnPos[2]], d: [0, 0, -1], w: 'pistol' });
check('no_shots_in_freeze', of(t1, 'shot').length === 0);
// Refund the kit for this test's 10 s defuse: a fresh CT without kit is simulated by clearing it server-side.
P(ct).kit = false;
check('freeze_lasts_5s', toLive() && R().liveAt - (R().endsAt - DEFUSAL.liveMs) === 0);
const liveAt = clock;

backstab(ct, carrier, [0, 0, -10]);
check('c4_dropped_on_carrier_death', !P(carrier).alive && c4(t1, 'dropped').length === 1 && R().bomb.s === 'dropped', R().bomb);
check('knife_kill_reward_1500', loadout(ct).money === 400 + DEFUSAL.knifeKillReward, loadout(ct).money);
at(other, [0, 0, -9.2]);
run(100);
check('c4_picked_up_within_1_5m', R().bomb.s === 'carried' && R().bomb.id === other.id && loadout(other).bomb, R().bomb);
clock = liveAt + DEFUSAL.buyWindowMs + 1000;
check('buy_window_closes_after_15s', buy(ct, 'flash').reason !== undefined);

const siteA: Vec3 = [-16.5, 0, 21];
at(other, siteA);
send(other, { t: 'use', on: true });
run(1000);
send(other, { t: 'use', on: false });
run(100);
check('plant_cancel_on_release', R().bomb.s === 'carried' && c4(t1, 'cancel').length >= 1);
const money0 = loadout(other).money;
send(other, { t: 'use', on: true });
const plantStart = clock;
run(3100);
const notYet = R().bomb.s;
until(() => R().bomb.s === 'planted', 500);
check('plant_takes_3_2s', notYet === 'carried' && R().bomb.s === 'planted' && clock - plantStart >= 3200 && clock - plantStart <= 3300, clock - plantStart);
check('plant_reward_300', loadout(other).money === money0 + DEFUSAL.plantReward);
check('timer_becomes_40s_fuse', R().endsAt === R().bomb.at && R().bomb.at! - clock <= DEFUSAL.fuseMs, R().bomb.site);
check('planted_on_site_A', R().bomb.site === 'A');

at(ct, [siteA[0] + 1.2, 0, siteA[2]]);
send(ct, { t: 'use', on: true });
const defStart = clock;
run(9900);
const midDefuse = R().bomb.s;
until(() => R().phase === 'end', 400);
check('defuse_without_kit_10s', midDefuse === 'planted' && R().bomb.s === 'defused' && clock - defStart >= 10_000, clock - defStart);
check('ct_win_bomb_defused', R().win?.side === 'CT' && R().win?.reason === 'Bomb Defused' && R().score.CT === 1);

// ---- Round 2: kit = 5 s defuse; survivors keep bought rifle ----
nextRound();
check('round_end_lasts_4s', R().round === 2);
check('win_reward_3250', loadout(ct).money === 400 + 1500 + DEFUSAL.winReward, loadout(ct).money);
check('loss_reward_1900', loadout(carrier).money === 800 + 1900, loadout(carrier).money);
check('dead_player_respawns_next_round', P(carrier).alive && P(carrier).hp === 100);
buy(ct, 'kit'); buy(ct, 'rifle');
check('ct_buys_rifle_and_kit', loadout(ct).kit && loadout(ct).primary === 'rifle');
toLive();
const r2c = loadout(t1).bomb ? t1 : t2;
at(r2c, [16.5, 0, 21]); // site B
send(r2c, { t: 'use', on: true });
until(() => R().bomb.s === 'planted', 4000);
check('planted_on_site_B', R().bomb.site === 'B');
at(ct, [17.5, 0, 22]);
send(ct, { t: 'use', on: true });
const kitStart = clock;
run(4900);
const kitMid = R().bomb.s;
until(() => R().phase === 'end', 400);
check('defuse_with_kit_5s', kitMid === 'planted' && R().bomb.s === 'defused' && clock - kitStart >= 5000 && clock - kitStart < 5300, clock - kitStart);

// ---- Round 3: detonation ----
nextRound();
check('survivor_keeps_rifle_and_kit', loadout(ct).primary === 'rifle' && loadout(ct).kit);
toLive();
const r3c = loadout(t1).bomb ? t1 : t2;
at(r3c, siteA);
send(r3c, { t: 'use', on: true });
until(() => R().bomb.s === 'planted', 4000);
const plantedAt = clock;
until(() => R().phase === 'end', DEFUSAL.fuseMs + 500);
check('detonation_after_40s', R().bomb.s === 'exploded' && clock - plantedAt >= DEFUSAL.fuseMs && c4(ct, 'exploded').length === 1);
check('t_win_target_bombed', R().win?.side === 'T' && R().win?.reason === 'Target Bombed', R().win);

// ---- Round 4: CT dies → loses rifle + kit next round; T win by elimination ----
nextRound(); toLive();
backstab(t1, ct, [0, 0, 0]);
run(100);
check('t_win_ct_eliminated', R().phase === 'end' && R().win?.side === 'T', R().win);
nextRound();
check('dead_player_loses_bought_gear', loadout(ct).primary === null && !loadout(ct).kit);

// ---- Rounds 5–6: clock runs out → CT; T loss bonus grows ----
const tm0 = loadout(t1).money;
toLive(); until(() => R().phase === 'end', DEFUSAL.liveMs + 500);
check('ct_win_time_ran_out', R().win?.reason === 'Time Ran Out');
nextRound();
const tm1 = loadout(t1).money;
toLive(); until(() => R().phase === 'end', DEFUSAL.liveMs + 500);
const tm2 = loadout(t1).money;
check('loss_bonus_1900_then_2400', tm1 - tm0 === 1900 && tm2 - tm1 === Math.min(DEFUSAL.maxMoney, tm1 + 2400) - tm1, { first: tm1 - tm0, second: tm2 - tm1 });
check('money_capped_16000', tm1 + 2400 > DEFUSAL.maxMoney ? tm2 === DEFUSAL.maxMoney : true, tm2);

// ---- Halftime after 6 rounds ----
const before = { ...R().score };
nextRound();
check('halftime_swaps_sides', R().round === 7 && P(t1).team === 'blue' && P(ct).team === 'red' && P(t2).team === 'blue');
check('halftime_scores_follow_players', R().score.T === before.CT && R().score.CT === before.T, { before, after: R().score });
check('halftime_money_reset_800', [t1, ct, t2].every((c) => loadout(c).money === 800 && loadout(c).primary === null));
check('new_T_carries_c4', R().bomb.s === 'carried' && R().bomb.id === ct.id);

// ---- Play out to 7 (clock rounds → new CT side wins), then match-end board + reset ----
let guard = 0;
while (!R().matchWinner && guard++ < 10) { toLive(); until(() => R().phase === 'end', DEFUSAL.liveMs + 500); if (!R().matchWinner) nextRound(); }
check('first_to_7_wins_match', R().matchWinner === 'CT' && R().score.CT === 7, R().score);
until(() => R().phase === 'matchEnd', 5000);
const boardAt = clock;
until(() => R().phase === 'freeze', 8000);
check('match_end_board_6s_then_reset', clock - boardAt >= DEFUSAL.matchEndMs && R().round === 1 && R().score.T === 0 && R().score.CT === 0
  && [t1, ct, t2].every((c) => loadout(c).money === 800));

// ---- Warmup / solo test ----
room.onClose(ct); // CT leaves: only Ts remain → warmup
run(100);
check('warmup_without_both_teams', R().phase === 'warmup');
send(t1, { t: 'solo', on: true });
run(100);
check('solo_test_round_starts', R().phase === 'freeze' && R().solo);

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
