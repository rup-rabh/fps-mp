/**
 * Final release pass (server): room browser (public only), caps, maintenance, bandwidth cap,
 * and the admin API — 401 without / with a wrong token, token-less dev mode limited to localhost,
 * telemetry, caps / smoke / close / notice / maintenance. In-process: no sockets, a test token.
 *   npm run test:release
 */
import type { ServerMsg } from '../src/protocol';
import { GameRoom } from '../server/gameRoom';
import { BANDWIDTH_MSG, FULL_MSG, MAINTENANCE_MSG, RoomRegistry, capsFromEnv } from '../server/roomBrowser';
import { DEV_WARNING, adminApi, adminEnv, type AdminReq } from '../server/admin';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: info ?? null }; if (!ok) failed++; };

type C = { id: string; msgs: ServerMsg[]; closed: number | null; send(d: string | ArrayBuffer): void; close(code: number): void };
const reg = new RoomRegistry({ MAX_PUBLIC_ROOMS: '2', MAX_TOTAL_PLAYERS: '3', SESSION_BANDWIDTH_MB_CAP: '10' });
let uid = 0;
/** Like server/index.ts: admit → create / reuse the room → track the socket → join. */
function connect(code: string, pub: boolean): C | string {
  const refused = reg.admit(code, pub);
  if (refused) return refused;
  let room = reg.rooms.get(code);
  if (!room) {
    room = new GameRoom(code, (r) => reg.remove(r), { autoTick: false });
    reg.add(code, room, pub);
  }
  const c: C = {
    id: `p${uid++}`, msgs: [], closed: null,
    send: (d) => { if (typeof d === 'string') c.msgs.push(JSON.parse(d)); },
    close: (k) => { c.closed = k; untrack(); room!.onClose(c); },
  };
  const untrack = reg.track(code, c);
  room.onConnect(c);
  room.onMessage(c, JSON.stringify({ t: 'join', name: c.id }));
  return c;
}
const isConn = (x: C | string): x is C => typeof x !== 'string';

// ---------- caps from env ----------
check('caps_defaults', JSON.stringify(capsFromEnv({})) === JSON.stringify({ maxPublicRooms: 4, maxTotalPlayers: 24, bandwidthCapMB: 1500 }));
check('caps_env_parsed_and_clamped', capsFromEnv({ MAX_PUBLIC_ROOMS: '7', MAX_TOTAL_PLAYERS: '9999', SESSION_BANDWIDTH_MB_CAP: 'abc' }).maxPublicRooms === 7
  && capsFromEnv({ MAX_TOTAL_PLAYERS: '9999' }).maxTotalPlayers === 120 && capsFromEnv({ SESSION_BANDWIDTH_MB_CAP: 'abc' }).bandwidthCapMB === 1500);

// ---------- room browser + caps ----------
const a1 = connect('AAAA', true), b1 = connect('BBBB', false), c1 = connect('CCCC', true);
check('rooms_created', [a1, b1, c1].every(isConn) && reg.rooms.size === 3);
const listed = reg.listPublic();
check('browser_lists_public_only', listed.map((r) => r.code).join() === 'AAAA,CCCC', listed);
check('browser_row_fields', Object.keys(listed[0]).sort().join() === 'code,inProgress,mapName,maxPlayers,mode,players,preset'
  && listed[0].players === 1 && listed[0].maxPlayers === 10 && typeof listed[0].mapName === 'string', listed[0]);
check('third_public_room_refused', connect('DDDD', true) === FULL_MSG);
check('private_room_still_allowed', isConn(connect('EEEE', false)));
check('lobby_info_flags_full', reg.lobbyInfo().canCreatePublic === false && reg.lobbyInfo().rooms.length === 2);
// total players: 4 now (> cap 3) → joining a public room is refused, private is fine
check('player_cap_blocks_public_join', reg.totalPlayers() === 4 && connect('AAAA', true) === FULL_MSG);
check('player_cap_allows_private_join', isConn(connect('BBBB', true)), 'existing private room keeps its flag');
// bandwidth cap → everything refused
reg.bytes.ws = 10e6;
check('bandwidth_cap_blocks_all', connect('BBBB', false) === BANDWIDTH_MSG && connect('ZZZZ', false) === BANDWIDTH_MSG);
reg.bytes.ws = 1e6; reg.bytes.http = 2e6;

// ---------- admin auth ----------
const TOKEN = 'release-test-token-not-a-secret';
const prod = adminEnv({ ADMIN_TOKEN: TOKEN, NODE_ENV: 'production' });
const req = (over: Partial<AdminReq>): AdminReq => ({ method: 'GET', path: '/api/admin/telemetry', remote: '203.0.113.9', host: 'game.example', ...over });
const post = (path: string, body: unknown, over: Partial<AdminReq> = {}) =>
  adminApi(reg, req({ method: 'POST', path: `/api/admin/${path}`, body: JSON.stringify(body), contentType: 'application/json', auth: `Bearer ${TOKEN}`, ...over }), prod);
check('admin_401_missing_token', adminApi(reg, req({}), prod).status === 401);
check('admin_401_wrong_token', adminApi(reg, req({ auth: 'Bearer nope' }), prod).status === 401
  && adminApi(reg, req({ auth: `Bearer ${TOKEN}x` }), prod).status === 401 && adminApi(reg, req({ auth: TOKEN }), prod).status === 401);
check('admin_401_never_echoes_token', !JSON.stringify(adminApi(reg, req({ auth: 'Bearer nope' }), prod)).includes(TOKEN));
const unset = adminEnv({ NODE_ENV: 'production' });
check('admin_prod_without_token_always_401', adminApi(reg, req({ remote: '127.0.0.1', host: 'localhost' }), unset).status === 401);
check('admin_render_env_counts_as_prod', adminEnv({ RENDER: 'true' }).production);
const dev = adminEnv({});
const local = { remote: '127.0.0.1', host: 'localhost:8787' };
const devOk = adminApi(reg, req(local), dev);
check('admin_dev_localhost_allowed_with_warning', devOk.status === 200 && devOk.body.warning === DEV_WARNING);
check('admin_dev_lan_refused', adminApi(reg, req({ remote: '192.168.1.40', host: 'localhost:8787' }), dev).status === 401);
check('admin_dev_proxied_lan_refused', adminApi(reg, req({ ...local, forwarded: '192.168.1.40' }), dev).status === 401);
check('admin_dev_dns_rebinding_refused', adminApi(reg, req({ remote: '127.0.0.1', host: 'evil.example:8787' }), dev).status === 401);
check('admin_post_needs_json_content_type', post('notice', { text: 'hi' }, { contentType: 'text/plain' }).status === 415);

// ---------- admin telemetry + controls ----------
const tel = adminApi(reg, req({ auth: `Bearer ${TOKEN}` }), prod);
const tb = tel.body as ReturnType<RoomRegistry['telemetry']>;
check('admin_telemetry', tel.status === 200 && tb.rooms.length === 4 && tb.totalPlayers === 5 && tb.publicRooms === 2
  && tb.mbSent.http === 2 && tb.mbSent.ws === 1 && tb.capUsedPct === 30 && tb.rooms.every((r) => r.smokeDiameter === 7.2) && typeof tb.uptimeS === 'number', tb);
check('admin_caps_update', post('caps', { maxPublicRooms: 3, maxTotalPlayers: 8 }).status === 200
  && reg.caps.maxPublicRooms === 3 && reg.caps.maxTotalPlayers === 8 && reg.caps.bandwidthCapMB === 10);
check('admin_caps_reject_bad', post('caps', { maxPublicRooms: -1 }).status === 400 && post('caps', { maxTotalPlayers: 'x' }).status === 400
  && reg.caps.maxPublicRooms === 3);
check('raised_caps_allow_public_room', isConn(connect('DDDD', true)));
const a = a1 as C;
const smoke = post('smoke', { code: 'aaaa', radius: 5 });
const synced = a.msgs.filter((m) => m.t === 'room_settings').at(-1) as Extract<ServerMsg, { t: 'room_settings' }> | undefined;
check('admin_room_smoke_live', smoke.status === 200 && reg.rooms.get('AAAA')!.settings.smokeRadius === 5 && synced?.s.smokeRadius === 5);
check('admin_smoke_out_of_range_400', post('smoke', { code: 'AAAA', radius: 6.5 }).status === 400 && post('smoke', { radius: 1 }).status === 400
  && reg.rooms.get('AAAA')!.settings.smokeRadius === 5);
check('admin_default_smoke_for_new_rooms', post('smoke', { radius: 2.5 }).status === 200 && isConn(connect('FFFF', false))
  && reg.rooms.get('FFFF')!.settings.smokeRadius === 2.5 && reg.rooms.get('CCCC')!.settings.smokeRadius === 3.6);
check('admin_notice_broadcast', post('notice', { text: 'Restart in 5 min\u0007' }).status === 200
  && (a.msgs.filter((m) => m.t === 'notice').at(-1) as { text: string } | undefined)?.text === 'Restart in 5 min' && reg.lobbyInfo().notice === 'Restart in 5 min');
const c = c1 as C;
const closed = post('close', { code: 'CCCC' });
check('admin_force_close_room', closed.status === 200 && c.closed === 4001 && c.msgs.some((m) => m.t === 'denied') && !reg.rooms.has('CCCC'));
check('admin_close_unknown_400', post('close', { code: 'QQQQ' }).status === 400);
check('admin_bad_json_400', post('caps', '[1]').status === 400 && adminApi(reg, req({ method: 'POST', path: '/api/admin/caps', body: '{', contentType: 'application/json', auth: `Bearer ${TOKEN}` }), prod).status === 400);
check('admin_unknown_route_404', post('reboot', {}).status === 404);
const m = post('maintenance', { on: true });
check('admin_maintenance_drains_idle_rooms', m.status === 200 && reg.maintenance && reg.rooms.size === 0 && a.closed === 4001, [...reg.rooms.keys()]);
check('maintenance_blocks_all_joins', connect('GGGG', false) === MAINTENANCE_MSG && connect('HHHH', true) === MAINTENANCE_MSG);
check('admin_maintenance_off', post('maintenance', { on: false }).status === 200 && isConn(connect('GGGG', true)));
check('admin_maintenance_bad_value_400', post('maintenance', { on: 'yes' }).status === 400);

for (const r of [...reg.rooms.values()]) r.dispose();
console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAIL` : 'ALL PASS');
process.exit(failed ? 1 : 0);
