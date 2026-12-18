/**
 * Single Node.js process: serves the built Vite client from dist/ (SPA
 * fallback), GET /health for Render, and WebSocket rooms at /ws/<ROOM>.
 * Rooms live in memory and are deleted (timers cleared) when the last socket closes.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { GameRoom, type Connection } from './gameRoom';
import { ROOM_CODE_RE } from '../src/protocol';

const PORT = Number(process.env.PORT) || 8787;
const HOST = '0.0.0.0';
const DIST = resolve(process.env.DIST_DIR ?? join(process.cwd(), 'dist'));
const MAX_ROOMS = 200; // hard cap so a flood of room codes can't exhaust 512 MB
const HEARTBEAT_MS = 30_000; // terminate sockets that stop answering pings
const MAX_BUFFERED = 256 * 1024; // skip sends to clients that can't keep up

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json',
};

const rooms = new Map<string, GameRoom>();

// ---------- HTTP: health + static ----------

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  let file = normalize(join(DIST, urlPath));
  if (!file.startsWith(DIST + sep) && file !== DIST) { res.writeHead(403).end(); return; } // path traversal
  let stat = safeStat(file);
  if (stat?.isDirectory()) { file = join(file, 'index.html'); stat = safeStat(file); }
  if (!stat?.isFile()) {
    if (extname(urlPath)) { res.writeHead(404).end('Not found'); return; } // missing asset
    file = join(DIST, 'index.html'); // SPA fallback (e.g. /?room=KOLA deep links)
    stat = safeStat(file);
    if (!stat) { res.writeHead(503).end('Client not built. Run `npm run build`.'); return; }
  }
  const immutable = urlPath.startsWith('/assets/'); // Vite hashed filenames
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).pipe(res);
}

function safeStat(path: string) {
  try { return statSync(path); } catch { return null; }
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  if (req.url === '/health' || req.url?.startsWith('/health?')) {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('OK');
    return;
  }
  serveStatic(req, res);
});

// ---------- WebSocket rooms ----------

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
  ws.on('message', (data, isBinary) => { if (!isBinary) r.onMessage(conn, data.toString()); });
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
