/**
 * Client view of the server clock + adaptive interpolation delay.
 *
 * Snapshots carry the server time of their (resampled) samples. The clock offset follows
 * the least-delayed packets. The interpolation delay adapts to measured jitter:
 * clamp(jitter × 2 + 25, 50, 140) ms, eased in gently so remote players never stutter —
 * a stable connection settles near 50–65 ms instead of a fixed 120 ms.
 */
import { INTERP_MAX_MS, INTERP_MIN_MS, SNAPSHOT_HZ, SNAP_LAG_MS, type RosterEntry, type SnapPlayer } from './protocol';
import { SnapshotDecoder } from './binaryProtocol';
import { SLOTS } from './weaponDefs';

const SNAP_INTERVAL_MS = 1000 / SNAPSHOT_HZ;
const JITTER_EASE = 0.1; // per snapshot
const DELAY_EASE = 0.05; // per snapshot (~1 s to settle)

export function targetDelay(jitterMs: number): number {
  return Math.max(INTERP_MIN_MS, Math.min(INTERP_MAX_MS, jitterMs * 2 + 25));
}

export class NetClock {
  private offset: number | null = null; // server ms − local ms
  private lastArrival: number | null = null;
  /** Smoothed |inter-arrival − 50 ms|. */
  jitter = 0;
  /** Adaptive interpolation delay (ms) on top of the server's SNAP_LAG_MS resample. */
  delay = 100;

  get ready(): boolean { return this.offset !== null; }

  /** A snapshot whose samples are at server time `sampleTime` arrived at local time `arrival`. */
  onSnapshot(sampleTime: number, arrival: number): void {
    const sample = sampleTime + SNAP_LAG_MS - arrival; // ≈ server "now" when it was sent
    // Track the fastest-arriving packets (least delayed), drift slowly otherwise.
    if (this.offset === null) this.offset = sample;
    else this.offset += (sample - this.offset) * (sample > this.offset ? 0.3 : 0.02);
    if (this.lastArrival !== null) {
      const dev = Math.abs(arrival - this.lastArrival - SNAP_INTERVAL_MS);
      this.jitter += (Math.min(dev, 500) - this.jitter) * JITTER_EASE;
      this.delay += (targetDelay(this.jitter) - this.delay) * DELAY_EASE;
    }
    this.lastArrival = arrival;
  }

  serverNow(local: number): number {
    return local + (this.offset ?? 0);
  }

  /** Server time remote players are drawn at. */
  renderTime(local: number): number {
    return this.serverNow(local) - SNAP_LAG_MS - this.delay;
  }

  /** How old what we draw is, end to end on the server clock (reported for lag compensation). */
  get totalDelay(): number {
    return SNAP_LAG_MS + this.delay;
  }
}

/** Binary snapshot intake: delta decoding, slot → player id, clock + jitter tracking. */
export class SnapFeed {
  readonly clock = new NetClock();
  private readonly dec = new SnapshotDecoder();
  private ids = new Map<number, string>();
  private epoch = 0; // server ms at snapshot time 0 (welcome)

  setEpoch(epoch: number): void { this.epoch = epoch; }

  setRoster(roster: readonly RosterEntry[]): void {
    this.ids = new Map(roster.map((r) => [r.slot, r.id]));
    this.dec.retain(new Set(this.ids.keys()));
  }

  /** Decode one frame into interpolation samples (server clock), or null if malformed. */
  onFrame(buf: ArrayBuffer, arrival: number): { time: number; players: SnapPlayer[] } | null {
    const f = this.dec.apply(buf);
    if (!f) return null;
    const time = this.epoch + f.time;
    this.clock.onSnapshot(time, arrival);
    const players: SnapPlayer[] = [];
    for (const e of f.entries) {
      const id = this.ids.get(e.slot);
      if (!id) continue; // roster not here yet
      players.push({ id, p: e.p, y: e.yaw, x: e.pitch, c: e.crouched ? 1 : 0, w: SLOTS[e.weapon] ?? 'rifle', a: e.alive ? 1 : 0, t: time });
    }
    return { time, players };
  }
}
