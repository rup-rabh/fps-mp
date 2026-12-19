/**
 * Single Node.js process: serves the built Vite client from dist/ (static.ts: SPA
 * fallback, in-memory gzip, immutable hashed assets), GET /health for Render, and
 * WebSocket rooms at /ws/<ROOM> (JSON control messages + binary 20 Hz moves / snapshots).
 * Rooms live in memory and are deleted (timers cleared) when the last socket closes.
 * GET /api/rooms lists open public rooms (roomBrowser.ts); /admin + /api/admin/* (admin.ts) need ADMIN_TOKEN.
 */
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GameRoom, type Connection } from './gameRoom';
import { ROOM_CODE_RE, encode, type ServerMsg } from '../src/protocol';
import { createStaticHandler } from './static';
import { RoomRegistry } from './roomBrowser';
import { adminApi, adminEnv } from './admin';
import { ADMIN_CSP, ADMIN_HTML } from './adminPage';

const PORT = Number(process.env.PORT) || 8787;
const HOST = '0.0.0.0';
const DIST = resolve(process.env.DIST_DIR ?? join(process.cwd(), 'dist'));
const HEARTBEAT_MS = 30_000; // terminate sockets that stop answering pings
const MAX_BUFFERED = 256 * 1024; // skip sends to clients that can't keep up

const reg = new RoomRegistry(process.env); // rooms + caps + telemetry (MAX_PUBLIC_ROOMS, MAX_TOTAL_PLAYERS, SESSION_BANDWIDTH_MB_CAP)
const ADMIN = adminEnv(process.env);
if (!ADMIN.token) console.warn(ADMIN.production ? 'ADMIN_TOKEN not set: /api/admin is disabled.' : 'ADMIN_TOKEN not set: /admin open to localhost only.');

// ---------- HTTP: health, room list, admin, static (pre-gzipped, immutable /assets) ----------

const serveStatic = createStaticHandler(DIST);
const json = (res: ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

function readBody(req: IncomingMessage, max = 4096): Promise<string | null> {
  return new Promise((done) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => { s += c; if (s.length > max) { done(null); req.destroy(); } });
    req.on('end', () => done(s));
    req.on('error', () => done(null));
  });
}

const server = createServer((req, res) => {
  const sock = req.socket, start = sock.bytesWritten; // outbound HTTP bytes for the bandwidth cap
  res.on('finish', () => { reg.bytes.http += Math.max(0, sock.bytesWritten - start); });
  const path = (req.url ?? '/').split('?')[0];
  if (path.startsWith('/api/admin/')) {
    if (req.method !== 'GET' && req.method !== 'POST') return void res.writeHead(405).end();
    void readBody(req).then((body) => {
      if (body === null) return json(res, 413, { error: 'body too large' });
      const out = adminApi(reg, { method: req.method!, path, auth: req.headers.authorization, body,
        remote: sock.remoteAddress, forwarded: String(req.headers['x-forwarded-for'] ?? '') || undefined, contentType: req.headers['content-type'], host: req.headers.host }, ADMIN);
      json(res, out.status, out.body);
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  if (path === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('OK');
    return;
  }
  if (path === '/api/rooms') return json(res, 200, reg.lobbyInfo());
  if (path === '/admin' || path === '/admin/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': ADMIN_CSP,
      'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }).end(ADMIN_HTML);
    return;
  }
  serveStatic(req, res);
});

// ---------- WebSocket rooms ----------

// No permessage-deflate: frames are tiny (13-byte moves, delta snapshots) and Render's shared CPU is better spent elsewhere.
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
const alive = new WeakMap<WebSocket, boolean>();

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const match = /^\/ws\/([A-Za-z]{4})\/?$/.exec(url.pathname);
  const code = match?.[1].toUpperCase() ?? '';
  if (!ROOM_CODE_RE.test(code)) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  (socket as Socket).setNoDelay?.(true); // TCP_NODELAY: no Nagle batching (20–40 ms spikes) on small frames
  const pub = url.searchParams.get('pub') !== '0'; // only used when this join creates the room
  const refused = reg.admit(code, pub);
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (!refused) return attach(ws, code, url.searchParams.get('id'), pub);
    ws.send(encode({ t: 'denied', reason: refused } satisfies ServerMsg)); // shown in the lobby; the client does not retry
    ws.close(4003, 'denied');
  });
});

function attach(ws: WebSocket, code: string, requestedId: string | null, pub: boolean): void {
  let room = reg.rooms.get(code);
  if (!room) {
    room = new GameRoom(code, (r) => reg.remove(r));
    reg.add(code, room, pub);
  }
  // A stable client id lets a reconnecting player keep their team / score.
  const id = requestedId && /^[\w-]{8,40}$/.test(requestedId) ? requestedId : randomUUID();
  const conn: Connection = {
    id,
    send(data) {
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount >= MAX_BUFFERED) return;
      ws.send(data);
      reg.bytes.ws += (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength) + 4; // + frame header
    },
    close(c, reason) { ws.close(c, reason); },
  };
  const r = room;
  alive.set(ws, true);
  const untrack = reg.track(code, conn);
  r.onConnect(conn);
  ws.on('pong', () => alive.set(ws, true));
  ws.on('message', (data, isBinary) => {
    if (!isBinary) r.onMessage(conn, data.toString());
    else if (Buffer.isBuffer(data)) r.onBinary(conn, data); // 13-byte moves
  });
  ws.on('close', () => { untrack(); r.onClose(conn); });
  ws.on('error', () => ws.terminate());
}

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) { ws.terminate(); continue; }
    alive.set(ws, false);
    ws.ping();
  }
}, HEARTBEAT_MS);

server.listen(PORT, HOST, () => {
  console.log(`greybox-fps server on http://${HOST}:${PORT} (static: ${DIST})`);
});

function shutdown(): void {
  clearInterval(heartbeat);
  for (const ws of wss.clients) ws.close(1001, 'server restarting');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// Expose room count for logs / debugging.
setInterval(() => {
  if (reg.rooms.size) console.log(`rooms=${reg.rooms.size} players=${reg.totalPlayers()} mb=${reg.mbSent.toFixed(1)} sockets=${wss.clients.size} rss=${Math.round(process.memoryUsage().rss / 1e6)}MB`);
}, 60_000).unref();
