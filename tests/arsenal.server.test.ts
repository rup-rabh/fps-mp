/**
 * Server arsenal test (run against a live server): AWP one-shot, knife slash /
 * front stab / backstab / out-of-reach, flashbang server timing + per-life limit.
 *   npm start   (or npm run dev:server)   then   npx tsx tests/arsenal.server.test.ts
 */
import { simulateGrenade } from '../src/flashbang';
import type { Vec3 } from '../src/mapData';
import { ARENA as MAP } from '../src/maps';

const BASE = process.env.WS_BASE ?? 'ws://127.0.0.1:8787/ws/';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Msg = Record<string, any>;

function client(room: string, name: string) {
  const ws = new WebSocket(`${BASE}${room}?id=${name}${Math.random().toString(36).slice(2)}`);
  const c = {
    ws, msgs: [] as (Msg & { at: number })[], id: '', life: 0,
    open: new Promise((r) => ws.addEventListener('open', r)),
    send: (m: Msg) => ws.send(JSON.stringify(m)),
    of: (t: string) => c.msgs.filter((m) => m.t === t),
  };
  ws.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return; // binary snapshots: not needed here
    const m = JSON.parse(e.data);
    c.msgs.push({ ...m, at: Date.now() });
    if (m.t === 'welcome') { c.id = m.id; c.life = m.spawn.life; }
    if (m.t === 'spawn' && m.id === c.id) c.life = m.spawn.life;
  });
  return c;
}
type C = ReturnType<typeof client>;

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  results[name] = ok ? 'PASS' : { FAIL: detail };
  if (!ok) failed++;
};

const room = 'ARSN';
const a = client(room, 'awp'), b = client(room, 'tgt');
await Promise.all([a.open, b.open]);
a.send({ t: 'join', name: 'Shooter' });
await sleep(100);
b.send({ t: 'join', name: 'Target' });
await sleep(300);

const A: Vec3 = [0, 0, -30];
const eye: Vec3 = [0, 1.65, -30];
const hold = async (c: C, p: Vec3, yaw: number, ms = 250) => {
  for (let t = 0; t < ms; t += 50) { c.send({ t: 'state', life: c.life, p, y: yaw, x: 0, c: 0, w: 'rifle' }); await sleep(50); }
};
const both = async (bp: Vec3, byaw: number, ms = 700) => {
  await Promise.all([hold(a, A, Math.PI, ms), hold(b, bp, byaw, ms)]);
};
const dirTo = (to: Vec3): Vec3 => { const d = to.map((v, i) => v - eye[i]) as Vec3; const l = Math.hypot(...d); return d.map((v) => v / l) as Vec3; };
const lastHit = () => b.of('hit').at(-1);
const waitRespawn = async () => { const l = b.life; for (let i = 0; i < 80 && b.life === l; i++) await sleep(50); };

// 1) AWP: one body shot at 10 m = 115 → kill.
await both([0, 0, -20], 0);
a.send({ t: 'shot', o: eye, d: dirTo([0, 0.8, -20]), w: 'awp', hit: { id: b.id, part: 'body' } });
await sleep(200);
check('awp_one_shot_body_kill', lastHit()?.dmg === 115 && lastHit()?.hp === 0 && a.of('kill').at(-1)?.w === 'awp', lastHit());
const shotMsg = b.of('shot').at(-1);
check('shot_broadcast_has_tracer_end', Array.isArray(shotMsg?.e) && Math.abs(shotMsg.e[2] - -20) < 1, shotMsg);
await waitRespawn();

// 2) Knife slash from 1.4 m in front: 40.
await both([0, 0, -28.6], 0);
a.send({ t: 'shot', o: eye, d: dirTo([0, 0.9, -28.6]), w: 'knife', hit: { id: b.id, part: 'body' } });
await sleep(200);
check('knife_slash_40', lastHit()?.dmg === 40 && lastHit()?.head === false, lastHit());

// 3) Heavy stab, victim FACING the attacker (yaw 0 looks toward -Z = at Alice): 65.
await sleep(500);
a.send({ t: 'shot', o: eye, d: dirTo([0, 0.9, -28.6]), w: 'knife', h: 1, hit: { id: b.id, part: 'body' } });
await sleep(200);
check('knife_front_stab_65', lastHit()?.dmg === 65 && lastHit()?.hp === 0, lastHit()); // 100 − 40 − 65 → dead
await waitRespawn();

// 4) Heavy stab from BEHIND (victim yaw π looks toward +Z, away from Alice): 180 instant kill.
await both([0, 0, -28.6], Math.PI);
const before = b.of('hit').length;
a.send({ t: 'shot', o: eye, d: dirTo([0, 0.9, -28.6]), w: 'knife', h: 1, hit: { id: b.id, part: 'body' } });
await sleep(200);
const bs = b.of('hit').slice(before).at(-1);
check('knife_backstab_180_kill', bs?.dmg === 180 && bs?.hp === 0, bs);
await waitRespawn();

// 5) Knife out of reach (4 m) is rejected.
await both([0, 0, -26], 0, 800);
const n5 = b.of('hit').length;
a.send({ t: 'shot', o: eye, d: dirTo([0, 0.9, -26]), w: 'knife', h: 1, hit: { id: b.id, part: 'body' } });
await sleep(250);
check('knife_out_of_reach_rejected', b.of('hit').length === n5, b.of('hit').slice(n5));

// 6) Flashbang: others see the throw, everyone gets a server-timed detonation at the simulated spot.
const fdir: Vec3 = [0, 0.3, 1].map((v) => v / Math.hypot(0, 0.3, 1)) as Vec3;
const t0 = Date.now();
a.send({ t: 'throw', o: eye, d: fdir });
await sleep(1900);
const thrown = b.of('throw').at(-1);
const fa = a.of('flash').at(-1), fb = b.of('flash').at(-1);
const expect = simulateGrenade(eye, fdir, MAP);
const dt = fb ? fb.at - t0 : -1;
check('flash_throw_relayed', !!thrown && thrown.id === a.id, thrown);
check('flash_detonates_1_5s', !!fa && !!fb && dt >= 1450 && dt <= 1650, { dt });
check('flash_pos_matches_shared_sim', !!fb && fb.p.every((v: number, i: number) => Math.abs(v - expect[i]) < 1e-6), { got: fb?.p, expect });

// 7) Only 2 flashbangs per life.
a.send({ t: 'throw', o: eye, d: fdir });
await sleep(600);
a.send({ t: 'throw', o: eye, d: fdir });
await sleep(300);
check('flash_limit_2_per_life', b.of('throw').length === 2, b.of('throw').length);

// 8) A flashbang can't be "shot" as a gun.
const n8 = b.of('hit').length;
a.send({ t: 'shot', o: eye, d: dirTo([0, 0.9, -26]), w: 'flash', hit: { id: b.id, part: 'body' } });
await sleep(200);
check('grenade_shot_rejected', b.of('hit').length === n8);

console.log(JSON.stringify(results, null, 1));
a.ws.close(); b.ws.close();
process.exit(failed ? 1 : 0);
