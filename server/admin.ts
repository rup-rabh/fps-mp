/**
 * Admin API (/api/admin/*), a pure request → response function so it is testable without HTTP.
 *
 * Auth:
 *   ADMIN_TOKEN set        → `Authorization: Bearer <token>` required (constant-time compare), else 401
 *   ADMIN_TOKEN unset, dev → loopback clients only (127.0.0.1 / ::1), every response carries a warning
 *   ADMIN_TOKEN unset, production (NODE_ENV=production or RENDER set) → always 401
 * The token is never logged or echoed.
 *
 * Routes: GET telemetry · POST caps {maxPublicRooms?, maxTotalPlayers?, bandwidthCapMB?}
 *         POST smoke {code?, radius} · POST close {code} · POST notice {text} · POST maintenance {on}
 *         POST tuning {code?, damage?, recoilRandom?, moveSpeed?, moveSpread?, bhop?} · POST hostperms {allow: {key: bool}}
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RoomRegistry } from './roomBrowser';

/** remote: socket address; forwarded: X-Forwarded-For (dev proxy) — both must be loopback when no token is set. */
export interface AdminReq { method: string; path: string; auth?: string; body?: string; remote?: string; forwarded?: string; contentType?: string; host?: string }
export interface AdminEnv { token?: string; production: boolean }
export interface AdminRes { status: number; body: Record<string, unknown> }

export const DEV_WARNING = 'ADMIN_TOKEN is not set: admin is open to localhost only. Set ADMIN_TOKEN before deploying.';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function adminEnv(env: Record<string, string | undefined>): AdminEnv {
  return { token: env.ADMIN_TOKEN || undefined, production: env.NODE_ENV === 'production' || !!env.RENDER };
}

/** Constant-time token check (hash both sides so lengths match). */
function tokenOk(auth: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(auth ?? '');
  if (!m) return false;
  const a = createHash('sha256').update(m[1]).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}

/** null = authorised; otherwise the 401 / 403 response. */
export function authorise(req: AdminReq, env: AdminEnv): AdminRes | null {
  if (env.token) return tokenOk(req.auth, env.token) ? null : { status: 401, body: { error: 'unauthorized' } };
  if (env.production) return { status: 401, body: { error: 'unauthorized (ADMIN_TOKEN not configured)' } };
  const hops = [req.remote ?? '', ...(req.forwarded ? req.forwarded.split(',').map((s) => s.trim()) : [])];
  const localName = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.host ?? ''); // DNS-rebinding guard
  return localName && hops.every((h) => LOOPBACK.has(h)) ? null : { status: 401, body: { error: 'unauthorized (localhost only without ADMIN_TOKEN)' } };
}

export function adminApi(reg: RoomRegistry, req: AdminReq, env: AdminEnv): AdminRes {
  const denied = authorise(req, env);
  if (denied) return denied;
  const res = route(reg, req);
  if (!env.token) res.body.warning = DEV_WARNING;
  return res;
}

function route(reg: RoomRegistry, req: AdminReq): AdminRes {
  const action = req.path.replace(/^\/api\/admin\/?/, '').replace(/\/$/, '');
  if (action === 'telemetry' && req.method === 'GET') return { status: 200, body: reg.telemetry() };
  if (req.method !== 'POST') return { status: 404, body: { error: 'not found' } };
  // JSON only: a cross-site form / text/plain POST (no CORS preflight) is refused — CSRF guard for token-less dev.
  if (!/^application\/json\b/i.test(req.contentType ?? '')) return { status: 415, body: { error: 'Content-Type must be application/json' } };
  let b: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(req.body || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    b = parsed as Record<string, unknown>;
  } catch {
    return { status: 400, body: { error: 'body must be a JSON object' } };
  }
  const code = typeof b.code === 'string' ? b.code.toUpperCase() : undefined;
  let err: string | null;
  switch (action) {
    case 'caps': err = reg.setCaps(b); break;
    case 'smoke': err = reg.setSmoke(code, b.radius); break;
    case 'tuning': err = reg.setTuning(code, b); break;
    case 'hostperms': err = reg.setHostAllow(b.allow); break;
    case 'close': err = code && reg.closeRoom(code) ? null : 'no such room'; break;
    case 'notice': err = reg.setNotice(b.text); break;
    case 'maintenance': err = reg.setMaintenance(b.on); break;
    default: return { status: 404, body: { error: 'not found' } };
  }
  return err ? { status: 400, body: { error: err } } : { status: 200, body: { ok: true, telemetry: reg.telemetry() } };
}
