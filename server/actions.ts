/**
 * Per-message gameplay handlers (state, shot, throw), shared by every mode.
 * Movement is client-authoritative but sanity-checked (and frozen during
 * Defusal FREEZE); shots are re-validated with lag compensation (combat.ts).
 */
import type { Vec3 } from '../src/mapData';
import { WEAPONS } from '../src/weaponDefs';
import { PLAYER_CFG } from '../src/playerController';
import { encode, isVec3, type ClientMsg, type ServerMsg } from '../src/protocol';
import { tagsOnHit } from '../src/presets';
import { HISTORY_MS, minShotGap, resolveHit, shotEnd, type Player, type RoomCtx } from './combat';
import type { FlashQueue } from './combat';

const MAX_ORIGIN_ERROR = 1.5; // shot origin vs last known eye position (m)

export function onState(ctx: RoomCtx, p: Player, m: Extract<ClientMsg, { t: 'state' }>): void {
  if (!p.alive || m.life !== p.life || !isVec3(m.p)) return;
  const { x: hx, z: hz } = ctx.map.halfExtents;
  if (Math.abs(m.p[0]) > hx + 1 || Math.abs(m.p[2]) > hz + 1 || m.p[1] < -40 || m.p[1] > 20) return;
  // FREEZE time: only the view may change; the server keeps you on your spawn.
  if (!ctx.defusal?.frozen) p.p = m.p;
  p.yaw = Number(m.y) || 0;
  p.pitch = Number(m.x) || 0;
  p.c = m.c === 1;
  p.w = m.w in WEAPONS ? m.w : 'rifle';
  const now = ctx.now();
  p.stateAt = now;
  p.history.push({ t: now, p: p.p, c: p.c });
  while (p.history.length && p.history[0].t < now - HISTORY_MS) p.history.shift();
}

function originOk(s: Player, o: Vec3): boolean {
  const eyeY = s.p[1] + (s.c ? PLAYER_CFG.crouchEye : PLAYER_CFG.standEye);
  return Math.hypot(o[0] - s.p[0], o[1] - eyeY, o[2] - s.p[2]) <= MAX_ORIGIN_ERROR;
}

const unit = (d: Vec3): Vec3 | null => {
  const len = Math.hypot(d[0], d[1], d[2]);
  return len < 0.5 || len > 1.5 ? null : [d[0] / len, d[1] / len, d[2] / len];
};

export function onShot(ctx: RoomCtx, s: Player, m: Extract<ClientMsg, { t: 'shot' }>): void {
  const def = WEAPONS[m.w];
  if (!s.alive || !def || def.kind === 'grenade' || !isVec3(m.o) || !isVec3(m.d)) return;
  const dz = ctx.defusal;
  if (dz && (dz.frozen || !dz.owns(s, def.id))) return; // no shooting in FREEZE / unbought guns
  const d = unit(m.d);
  if (!d) return;
  const heavy = def.kind === 'melee' && m.h === 1;
  const now = ctx.now();
  if (now - s.lastShot < minShotGap(def, heavy)) return;
  s.lastShot = now;
  if (!originOk(s, m.o)) return;

  const t = m.hit ? ctx.players.get(m.hit.id) : undefined;
  const valid = t && t.alive && t.id !== s.id && !(ctx.mode !== 'ffa' && t.team === s.team);
  const res = valid ? resolveHit(s, t, m.o, d, def, m.hit!.part === 'head' ? 'head' : 'body', heavy, ctx.map.boxes) : null;

  const e = shotEnd(m.o, d, def.range, res?.t ?? null, ctx.map.boxes);
  const shot = encode({ t: 'shot', id: s.id, o: m.o, d, w: def.id, e, h: heavy ? 1 : undefined } satisfies ServerMsg);
  for (const p of ctx.players.values()) if (p !== s) p.conn.send(shot);
  if (!t || !res) return;

  const head = res.part === 'head' && def.kind !== 'melee';
  t.hp = Math.max(0, t.hp - res.dmg);
  const tag = tagsOnHit(ctx.settings) && t.hp > 0 ? 1 : undefined; // Valorant: the server decides who is slowed
  ctx.broadcast({ t: 'hit', shooter: s.id, target: t.id, dmg: res.dmg, head, hp: t.hp, from: m.o, tag });
  if (t.hp <= 0) {
    ctx.kill(t);
    s.kills++;
    ctx.broadcast({ t: 'kill', killer: s.id, victim: t.id, w: def.id, head });
    dz?.onKill(s, t, def);
    ctx.rosterChanged();
  }
}

/** Flashbang: limited count, rate-limited; landing spot simulated now, detonation broadcast in tick(). */
export function onThrow(ctx: RoomCtx, flashes: FlashQueue, s: Player, m: Extract<ClientMsg, { t: 'throw' }>): void {
  if (!s.alive || s.flashes <= 0 || ctx.defusal?.frozen || !isVec3(m.o) || !isVec3(m.d)) return;
  const d = unit(m.d);
  const now = ctx.now();
  if (!d || now - s.lastThrow < WEAPONS.flash.fireInterval * 500 || !originOk(s, m.o)) return;
  s.lastThrow = now;
  s.flashes--;
  flashes.add(s.id, m.o, d, ctx.map, now);
  const msg = encode({ t: 'throw', id: s.id, o: m.o, d } satisfies ServerMsg);
  for (const p of ctx.players.values()) if (p !== s) p.conn.send(msg);
}
