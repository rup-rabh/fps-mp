/**
 * Server fairness guards (pure, no sockets).
 *
 * Fire rate: a virtual shot clock per player. A shot is accepted if it is no earlier than
 * the previous accepted shot + 0.88 × that weapon's cooldown, with up to FIRE_JITTER_MS of
 * slack for packets bunched by network jitter or a client frame hitch. A modified client
 * therefore never sustains more than ~1.14× the real fire rate, and can't double-tap an AWP.
 *
 * Movement: each horizontal move must stay within maxSpeed × 1.3 × dt + 0.6 m of the last
 * accepted position. Spawns (incl. round resets and map changes) re-anchor the player and
 * trust the client for SPAWN_TRUST_MS so the switch to the new position never snags.
 */
import type { Vec3 } from '../src/mapData';
import { PLAYER_CFG } from '../src/playerController';
import { meleeInterval, type WeaponDef } from '../src/weaponDefs';

export const FIRE_TOLERANCE = 0.88;
export const FIRE_JITTER_MS = 150;
export const MAX_MOVE_SPEED = PLAYER_CFG.runSpeed; // fastest legal ground speed (knife, CS:GO preset)
export const SPEED_SLACK = 1.3;
export const MOVE_SLACK_M = 0.6;
export const SPAWN_TRUST_MS = 1000;
const FIX_EVERY_MS = 300; // at most this often: tell a rejected client where the server has them

export interface GuardState {
  nextShotAt: number; // virtual time the next shot is due
  anchor: { p: Vec3; t: number }; // last accepted position
  trustUntil: number;
  lastFix: number;
}

export function newGuardState(): GuardState {
  return { nextShotAt: -Infinity, anchor: { p: [0, 0, 0], t: 0 }, trustUntil: 0, lastFix: -Infinity };
}

export function cooldownMs(def: WeaponDef, heavy: boolean): number {
  return (def.kind === 'melee' ? meleeInterval(heavy) : def.fireInterval) * 1000;
}

/** Accept (and account for) a shot / swing at `now`, or reject it as too fast. */
export function fireRateOk(g: GuardState, def: WeaponDef, heavy: boolean, now: number): boolean {
  const at = Math.max(g.nextShotAt, now - FIRE_JITTER_MS);
  if (at > now) return false;
  g.nextShotAt = at + cooldownMs(def, heavy) * FIRE_TOLERANCE;
  return true;
}

/** (Re)spawn, round reset or map change: start a fresh, trusted path at `p`. */
export function anchorAt(g: GuardState, p: Vec3, now: number): void {
  g.anchor = { p: [p[0], p[1], p[2]], t: now };
  g.trustUntil = now + SPAWN_TRUST_MS;
}

/** Is a reported position reachable from the last accepted one? Accepting moves the anchor. */
export function moveOk(g: GuardState, p: Vec3, now: number, speedMult = 1): boolean {
  const a = g.anchor;
  const dt = Math.max(0, now - a.t) / 1000;
  const ok = now <= g.trustUntil || Math.hypot(p[0] - a.p[0], p[2] - a.p[2]) <= MAX_MOVE_SPEED * Math.max(1, speedMult) * SPEED_SLACK * dt + MOVE_SLACK_M;
  if (ok) g.anchor = { p: [p[0], p[1], p[2]], t: now };
  return ok;
}

/** After a rejected move: should the server send a position fix now (throttled)? */
export function wantsFix(g: GuardState, now: number): boolean {
  if (now - g.lastFix < FIX_EVERY_MS) return false;
  g.lastFix = now;
  return true;
}
