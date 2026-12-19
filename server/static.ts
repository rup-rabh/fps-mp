/**
 * Static client (dist/) with an SPA fallback. Text assets (.js .css .html .svg) are
 * gzipped once, in memory, at startup (node:zlib, no runtime dependency) and sent with
 * `Content-Encoding: gzip` to clients that accept it. Vite's hashed `/assets/*` files are
 * cached for a year (`immutable`); index.html is always revalidated (`no-cache`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json',
};
const GZIP_EXT = new Set(['.js', '.css', '.html', '.svg']);
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** Gzip every compressible file under `dir` (absolute path → bytes). */
function pregzip(dir: string, out = new Map<string, Buffer>()): Map<string, Buffer> {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    const file = join(dir, name);
    const st = safeStat(file);
    if (st?.isDirectory()) pregzip(file, out);
    else if (st?.isFile() && GZIP_EXT.has(extname(file))) out.set(file, gzipSync(readFileSync(file), { level: 9 }));
  }
  return out;
}

function safeStat(path: string) {
  try { return statSync(path); } catch { return null; }
}

export function createStaticHandler(dist: string): (req: IncomingMessage, res: ServerResponse) => void {
  const gz = pregzip(dist);
  return (req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    let file = normalize(join(dist, urlPath));
    if (!file.startsWith(dist + sep) && file !== dist) { res.writeHead(403).end(); return; } // path traversal
    let stat = safeStat(file);
    if (stat?.isDirectory()) { file = join(file, 'index.html'); stat = safeStat(file); }
    if (!stat?.isFile()) {
      if (extname(urlPath)) { res.writeHead(404).end('Not found'); return; } // missing asset
      file = join(dist, 'index.html'); // SPA fallback (e.g. /?room=KOLA deep links)
      stat = safeStat(file);
      if (!stat) { res.writeHead(503).end('Client not built. Run `npm run build`.'); return; }
    }
    const packed = gz.get(file);
    const useGzip = !!packed && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    const headers: Record<string, string | number> = {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Content-Length': useGzip ? packed!.length : stat.size,
      'Cache-Control': urlPath.startsWith('/assets/') ? IMMUTABLE : 'no-cache', // Vite hashed filenames
    };
    if (packed) headers.Vary = 'Accept-Encoding';
    if (useGzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else if (useGzip) res.end(packed);
    else createReadStream(file).pipe(res);
  };
}
