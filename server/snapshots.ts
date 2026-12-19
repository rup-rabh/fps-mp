/**
 * 20 Hz binary snapshot for a room. Every player is resampled from their lag-comp
 * ring at one common time (`now − SNAP_LAG_MS`), so samples are evenly spaced even
 * though moves arrive unevenly; the encoder then leaves out anyone who didn't change.
 */
import { SLOTS } from '../src/weaponDefs';
import { SNAP_LAG_MS } from '../src/protocol';
import type { SnapEntry, SnapshotEncoder } from '../src/binaryProtocol';
import type { Player } from './combat';

export function buildSnapshot(players: Iterable<Player>, now: number, epoch: number, enc: SnapshotEncoder) {
  const at = now - SNAP_LAG_MS;
  const entries: SnapEntry[] = [];
  for (const p of players) {
    const s = p.alive ? p.lag.at(at) : null;
    entries.push({
      slot: p.slot, p: s?.p ?? p.p, yaw: p.yaw, pitch: p.pitch, alive: p.alive, crouched: s?.c ?? p.c,
      scoped: p.scoped, moving: p.moving, weapon: Math.max(0, SLOTS.indexOf(p.w)), hp: p.hp,
    });
  }
  return enc.build(at - epoch, entries);
}
