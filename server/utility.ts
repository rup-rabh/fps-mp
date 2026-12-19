/**
 * Server-authoritative grenades: flashbang, smoke, HE.
 *
 * A throw is validated (alive, owns one, not frozen, rate limit, origin near the eye), the
 * landing spot and fuse are simulated at once (utilityRules.ts, deterministic: clients fly
 * the same arc), and the detonation is broadcast by tick():
 *   flash  → { t: 'flash', id, p }                        (clients compute their own blind)
 *   smoke  → { t: 'smoke', id, x, y, z, expiresAt }       (one compact event per cloud)
 *   HE     → { t: 'he', id, p } + the usual hit / kill messages for the AoE damage
 */
import type { Vec3 } from '../src/mapData';
import { WEAPONS, isGrenade, type GrenadeId } from '../src/weaponDefs';
import { SMOKE, heDamage, simulateUtility } from '../src/utilityRules';
import { encode, isVec3, type ClientMsg, type ServerMsg } from '../src/protocol';
import type { Player, RoomCtx } from './combat';
import { applyDamage, originOk, unit } from './actions';

export interface PendingUtility { id: string; kind: GrenadeId; at: number; p: Vec3 }

const COUNT: Record<GrenadeId, 'flashes' | 'smokes' | 'hes'> = { flash: 'flashes', smoke: 'smokes', he: 'hes' };

/** Grenades in flight, in fuse order. */
export class UtilityQueue {
  private pending: PendingUtility[] = [];

  get size(): number { return this.pending.length; }

  add(id: string, kind: GrenadeId, o: Vec3, d: Vec3, ctx: Pick<RoomCtx, 'map'>, now: number): PendingUtility {
    const { p, t } = simulateUtility(kind, o, d, ctx.map);
    const u = { id, kind, at: now + t * 1000, p };
    this.pending.push(u);
    return u;
  }

  /** Remove and return every grenade whose fuse has run out. */
  due(now: number): PendingUtility[] {
    if (!this.pending.length) return [];
    const ready = this.pending.filter((f) => f.at <= now);
    if (ready.length) this.pending = this.pending.filter((f) => f.at > now);
    return ready;
  }

  clear(): void { this.pending = []; }
}

/** FFA / TDM / warmup: every life starts with 2 flashbangs, a smoke and an HE. */
export function freeGrenades(p: Player): void {
  p.flashes = WEAPONS.flash.magSize;
  p.smokes = WEAPONS.smoke.magSize;
  p.hes = WEAPONS.he.magSize;
}

/** Grenades of a kind the player is carrying. */
export const grenadeCount = (p: Player, kind: GrenadeId): number => p[COUNT[kind]];

/** Client threw a grenade: validate, simulate, relay the throw to everyone else. */
export function onThrow(ctx: RoomCtx, q: UtilityQueue, s: Player, m: Extract<ClientMsg, { t: 'throw' }>): void {
  const kind: GrenadeId = m.g === undefined ? 'flash' : m.g;
  if (!isGrenade(kind) || !s.alive || grenadeCount(s, kind) <= 0 || ctx.defusal?.frozen || !isVec3(m.o) || !isVec3(m.d)) return;
  const d = unit(m.d);
  const now = ctx.now();
  if (!d || now - s.lastThrow < WEAPONS[kind].fireInterval * 500 || !originOk(s, m.o)) return;
  s.lastThrow = now;
  s[COUNT[kind]]--;
  q.add(s.id, kind, m.o, d, ctx, now);
  const msg = encode({ t: 'throw', id: s.id, o: m.o, d, g: kind === 'flash' ? undefined : kind } satisfies ServerMsg);
  for (const p of ctx.players.values()) if (p !== s) p.conn.send(msg);
}

/** A fuse ran out (GameRoom.tick). */
export function detonate(ctx: RoomCtx, u: PendingUtility): void {
  if (u.kind === 'flash') return ctx.broadcast({ t: 'flash', id: u.id, p: u.p });
  if (u.kind === 'smoke') {
    const r = (v: number) => Math.round(v * 100) / 100;
    return ctx.broadcast({ t: 'smoke', id: u.id, x: r(u.p[0]), y: r(u.p[1]), z: r(u.p[2]), expiresAt: Math.round(u.at + SMOKE.durationMs), r: ctx.settings.smokeRadius });
  }
  ctx.broadcast({ t: 'he', id: u.id, p: u.p });
  const thrower = ctx.players.get(u.id);
  for (const t of [...ctx.players.values()]) {
    if (!t.alive || t === thrower) continue;
    if (thrower && ctx.mode !== 'ffa' && t.team === thrower.team) continue; // no team damage (like bullets)
    const dmg = heDamage(u.p, t.p, ctx.map.boxes);
    if (dmg > 0 && thrower) applyDamage(ctx, thrower, t, dmg, WEAPONS.he, false, u.p);
  }
}
