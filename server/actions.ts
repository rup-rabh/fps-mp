/**
 * Per-message gameplay handlers (move, shot, throw), shared by every mode.
 * Movement is client-authoritative but speed-checked (guards.ts) and frozen during
 * Defusal FREEZE; shots are rate-checked and re-validated against the target rewound
 * to what the shooter saw (lagComp.ts, capped at 200 ms).
 */
import type { Vec3 } from '../src/mapData';
import { SLOTS, WEAPONS, type WeaponId } from '../src/weaponDefs';
import type { MoveFrame } from '../src/binaryProtocol';
import { fireRateOk, moveOk, wantsFix } from './guards';
import { rewindTime } from './lagComp';
import { PLAYER_CFG } from '../src/playerController';
import { encode, isVec3, type ClientMsg, type ServerMsg } from '../src/protocol';
import { tagsOnHit } from '../src/presets';
import { resolveHit, shotEnd, type Player, type RoomCtx } from './combat';
import type { FlashQueue } from './combat';

const MAX_ORIGIN_ERROR = 1.5; // shot origin vs last known eye position (m)

/** Binary move (0x01). Only the low 5 bits of `life` travel: enough to drop pre-respawn stragglers. */
export function onMove(ctx: RoomCtx, p: Player, m: MoveFrame): void {
  if ((p.life & 31) !== m.life) return;
  p.scoped = m.scoped;
  p.moving = m.moving;
  applyMove(ctx, p, m.p, m.yaw, m.pitch, m.crouch, SLOTS[m.weapon] ?? 'rifle');
}

/** JSON twin of the binary move (tests and tools). */
export function onState(ctx: RoomCtx, p: Player, m: Extract<ClientMsg, { t: 'state' }>): void {
  if (m.life !== p.life || !isVec3(m.p)) return;
  applyMove(ctx, p, m.p, Number(m.y) || 0, Number(m.x) || 0, m.c === 1, m.w in WEAPONS ? m.w : 'rifle');
}

function applyMove(ctx: RoomCtx, p: Player, pos: Vec3, yaw: number, pitch: number, crouch: boolean, w: WeaponId): void {
  if (!p.alive) return;
  const { x: hx, z: hz } = ctx.map.halfExtents;
  if (Math.abs(pos[0]) > hx + 1 || Math.abs(pos[2]) > hz + 1 || pos[1] < -40 || pos[1] > 20) return;
  const now = ctx.now();
  if (ctx.defusal?.frozen) {
    p.guard.anchor.t = now; // FREEZE: only the view may change; the server keeps you on your spawn
  } else if (ctx.trustMoves || moveOk(p.guard, pos, now)) {
    p.p = [pos[0], pos[1], pos[2]];
  } else if (wantsFix(p.guard, now)) {
    ctx.send(p, { t: 'pos', p: p.p, life: p.life }); // too fast (teleport / speed hack): snap back
  }
  p.yaw = yaw;
  p.pitch = pitch;
  p.c = crouch;
  p.w = w;
  p.stateAt = now;
  p.lag.record(now, p.p, p.c);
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
  if (!originOk(s, m.o) || !fireRateOk(s.guard, def, heavy, now)) return; // rapid-fire is dropped

  const t = m.hit ? ctx.players.get(m.hit.id) : undefined;
  const valid = t && t.alive && t.id !== s.id && !(ctx.mode !== 'ffa' && t.team === s.team);
  const rewindAt = rewindTime(now, s.ping, s.interp);
  const res = valid ? resolveHit(s, t, m.o, d, def, m.hit!.part === 'head' ? 'head' : 'body', heavy, ctx.map.boxes, rewindAt) : null;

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
