/**
 * Server-authoritative C4: carried → (dropped ↔ picked up) → planting (3.2 s)
 * → planted (40 s fuse) → defusing (10 s / 5 s with kit) → defused | exploded.
 * Pure state machine; the round loop (defusal.ts) owns it and turns events
 * into round wins, money and broadcasts.
 */
import type { Vec3 } from '../src/mapData';
import { DEFUSAL, siteAt, sideOf, type BombStatus, type SiteId } from '../src/defusalRules';
import type { C4Event, RoundState } from '../src/protocol';
import type { Player } from './combat';
import type { MapData } from '../src/mapData';

const PLANT_MOVE_TOLERANCE = 0.4; // m of drift allowed while planting (network jitter)

export interface BombEvent { ev: C4Event; id: string; p?: Vec3 }

interface Act { kind: 'plant' | 'defuse'; id: string; start: number; end: number; from: Vec3 }

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export class Bomb {
  /** `map()`: the room's active map (bomb sites). */
  constructor(private readonly map: () => MapData) {}

  s: BombStatus = 'none';
  carrier = '';
  p: Vec3 | null = null;
  site: SiteId | null = null;
  explodeAt = 0;
  act: Act | null = null;

  reset(): void {
    this.s = 'none';
    this.carrier = '';
    this.p = null;
    this.site = null;
    this.explodeAt = 0;
    this.act = null;
  }

  give(id: string): void {
    this.reset();
    this.s = 'carried';
    this.carrier = id;
  }

  get planted(): boolean { return this.s === 'planted'; }

  /** Carrier died / left: the C4 falls where they stood. */
  drop(p: Player): BombEvent | null {
    if (this.s !== 'carried' || this.carrier !== p.id) return null;
    this.s = 'dropped';
    this.carrier = '';
    this.p = [p.p[0], Math.max(0, p.p[1]), p.p[2]];
    if (this.act?.id === p.id) this.act = null;
    return { ev: 'dropped', id: p.id, p: this.p };
  }

  /**
   * E pressed / released. `solo` lets anyone defuse (1-player test rounds).
   * Returns the event to broadcast (start / cancel) or null.
   */
  use(p: Player, on: boolean, now: number, solo: boolean): BombEvent | null {
    if (!on) {
      if (this.act?.id !== p.id) return null;
      this.act = null;
      return { ev: 'cancel', id: p.id };
    }
    if (this.act || !p.alive) return null;
    const side = sideOf(p.team);
    if (this.s === 'carried' && this.carrier === p.id && side === 'T' && siteAt(this.map(), p.p)) {
      this.act = { kind: 'plant', id: p.id, start: now, end: now + DEFUSAL.plantMs, from: [...p.p] };
      return { ev: 'plantStart', id: p.id, p: [...p.p] };
    }
    if (this.s === 'planted' && (side === 'CT' || solo) && this.p && dist(p.p, this.p) <= DEFUSAL.defuseRange) {
      const ms = p.kit ? DEFUSAL.kitDefuseMs : DEFUSAL.defuseMs;
      this.act = { kind: 'defuse', id: p.id, start: now, end: now + ms, from: [...p.p] };
      return { ev: 'defuseStart', id: p.id, p: [...this.p] };
    }
    return null;
  }

  /** Advance timers; returns events in order (pickup, cancel, planted, defused, exploded). */
  tick(now: number, players: Map<string, Player>): BombEvent[] {
    const out: BombEvent[] = [];
    if (this.s === 'dropped' && this.p) {
      for (const pl of players.values()) {
        if (!pl.alive || sideOf(pl.team) !== 'T' || Math.hypot(pl.p[0] - this.p[0], pl.p[2] - this.p[2]) > DEFUSAL.pickupRange) continue;
        this.s = 'carried';
        this.carrier = pl.id;
        this.p = null;
        out.push({ ev: 'picked', id: pl.id });
        break;
      }
    }
    const a = this.act;
    if (a) {
      const actor = players.get(a.id);
      const ok = !!actor && actor.alive && (a.kind === 'plant'
        ? this.s === 'carried' && this.carrier === a.id && dist(actor.p, a.from) <= PLANT_MOVE_TOLERANCE && !!siteAt(this.map(), actor.p)
        : this.s === 'planted' && !!this.p && dist(actor.p, this.p) <= DEFUSAL.defuseRange);
      if (!ok) {
        this.act = null;
        out.push({ ev: 'cancel', id: a.id });
      } else if (now >= a.end) {
        this.act = null;
        if (a.kind === 'plant') {
          this.s = 'planted';
          this.carrier = '';
          this.p = [actor!.p[0], Math.max(0, actor!.p[1]), actor!.p[2]];
          this.site = siteAt(this.map(), actor!.p);
          this.explodeAt = now + DEFUSAL.fuseMs;
          out.push({ ev: 'planted', id: a.id, p: this.p });
        } else if (a.end <= this.explodeAt) { // finished before the fuse ran out (even if this tick is late)
          this.s = 'defused';
          out.push({ ev: 'defused', id: a.id, p: this.p ?? undefined });
        }
      }
    }
    if (this.s === 'planted' && now >= this.explodeAt) {
      this.s = 'exploded';
      this.act = null;
      out.push({ ev: 'exploded', id: '', p: this.p ?? undefined });
    }
    return out;
  }

  state(): RoundState['bomb'] {
    return {
      s: this.s,
      id: this.carrier || undefined,
      p: this.p ?? undefined,
      site: this.site ?? undefined,
      at: this.s === 'planted' ? this.explodeAt : undefined,
    };
  }

  actState(): RoundState['act'] {
    const a = this.act;
    return a ? { kind: a.kind, id: a.id, start: a.start, end: a.end } : null;
  }
}
