/**
 * Single Node.js process: serves the built Vite client from dist/ (static.ts: SPA
 * fallback, in-memory gzip, immutable hashed assets), GET /health for Render, and
 * WebSocket rooms at /ws/<ROOM> (JSON control messages + binary 20 Hz moves / snapshots).
 * Rooms live in memory and are deleted (timers cleared) when the last socket closes.
 */
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { GameRoom, type Connection } from './gameRoom';
import { ROOM_CODE_RE } from '../src/protocol';
import { createStaticHandler } from './static';

const PORT = Number(process.env.PORT) || 8787;
const HOST = '0.0.0.0';
const DIST = resolve(process.env.DIST_DIR ?? join(process.cwd(), 'dist'));
const MAX_ROOMS = 200; // hard cap so a flood of room codes can't exhaust 512 MB
const HEARTBEAT_MS = 30_000; // terminate sockets that stop answering pings
const MAX_BUFFERED = 256 * 1024; // skip sends to clients that can't keep up

const rooms = new Map<string, GameRoom>();

// ---------- HTTP: health + static (pre-gzipped, immutable /assets) ----------

const serveStatic = createStaticHandler(DIST);

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  if (req.url === '/health' || req.url?.startsWith('/health?')) {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('OK');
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
  if (!ROOM_CODE_RE.test(code) || (!rooms.has(code) && rooms.size >= MAX_ROOMS)) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  (socket as Socket).setNoDelay?.(true); // TCP_NODELAY: no Nagle batching (20–40 ms spikes) on small frames
  wss.handleUpgrade(req, socket, head, (ws) => attach(ws, code, url.searchParams.get('id')));
});

function attach(ws: WebSocket, code: string, requestedId: string | null): void {
  let room = rooms.get(code);
  if (!room) {
    room = new GameRoom(code, (r) => { if (rooms.get(r.code) === r) rooms.delete(r.code); });
    rooms.set(code, room);
  }
  // A stable client id lets a reconnecting player keep their team / score.
  const id = requestedId && /^[\w-]{8,40}$/.test(requestedId) ? requestedId : randomUUID();
  const conn: Connection = {
    id,
    send(data) {
      if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_BUFFERED) ws.send(data);
    },
    close(c, reason) { ws.close(c, reason); },
  };
  const r = room;
  alive.set(ws, true);
  r.onConnect(conn);
  ws.on('pong', () => alive.set(ws, true));
  ws.on('message', (data, isBinary) => {
    if (!isBinary) r.onMessage(conn, data.toString());
    else if (Buffer.isBuffer(data)) r.onBinary(conn, data); // 13-byte moves
  });
  ws.on('close', () => r.onClose(conn));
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
  if (rooms.size) console.log(`rooms=${rooms.size} sockets=${wss.clients.size} rss=${Math.round(process.memoryUsage().rss / 1e6)}MB`);
}, 60_000).unref();
