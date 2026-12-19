/**
 * Bomb Defusal weapon drops (server-authoritative):
 *   G       throw the held droppable gun (AR-7, AWP, D-50 Deagle) forward in a short arc;
 *           never the knife or the starter P-12
 *   death   the victim's primary (else their Deagle) falls where they died
 *   walk    within 1.4 m: auto-pickup a primary if you have none, a Deagle if you only hold the P-12
 *   E       within 1.8 m: swap your gun in that slot for the floor one
 * Drops live in the round state (late joiners see them) and are cleared every new round.
 * Survivors keep what they hold into the next round (Defusal), with full mags (client refill).
 */
import type { Vec3 } from '../src/mapData';
import { stepGrenade, viewForward, type GrenadeState } from '../src/flashbang';
import { BUY_ORDER } from '../src/defusalRules';
import { PLAYER_CFG } from '../src/playerController';
import type { ClientMsg, DropInfo, DropWeapon } from '../src/protocol';
import type { Player, RoomCtx } from './combat';
import type { Defusal } from './defusal';

/** airMs: a tossed gun can't be walked over while in the air; ownerMs: the thrower can't walk it straight back up. */
export const DROP = { autoRange: 1.4, swapRange: 1.8, maxDrops: 24, tossSpeed: 4.5, tossLift: 2.2, settleS: 1.6, airMs: 550, ownerMs: 2000 } as const;

const isPrimary = (w: DropWeapon): w is 'rifle' | 'awp' => w === 'rifle' || w === 'awp';

/** Where a gun tossed from `eye` along `dir` comes to rest (grenade bounce rules, softer throw). */
export function tossLanding(eye: Vec3, dir: Vec3, world: Pick<RoomCtx['map'], 'boxes' | 'halfExtents'>): Vec3 {
  const g: GrenadeState = { p: [eye[0], eye[1] - 0.3, eye[2]], v: [dir[0] * DROP.tossSpeed, dir[1] * DROP.tossSpeed + DROP.tossLift, dir[2] * DROP.tossSpeed], t: 0 };
  for (let t = 0; t < DROP.settleS; t += 1 / 60) stepGrenade(g, world);
  return [Math.round(g.p[0] * 100) / 100, Math.round((g.p[1] - 0.06) * 100) / 100, Math.round(g.p[2] * 100) / 100];
}

export class Drops {
  list: DropInfo[] = [];
  private next = 1;
  private readonly thrownBy = new Map<number, string>(); // drop id → thrower (auto-pickup hold)

  constructor(
    private readonly room: RoomCtx,
    private readonly gearChanged: (p: Player) => void, // → sendLoadout
    private readonly changed: () => void, // → round state is dirty
  ) {}

  clear(): void {
    if (!this.list.length) return;
    this.list = [];
    this.thrownBy.clear();
    this.changed();
  }

  /** G: drop what you hold (if it is droppable). */
  drop(p: Player): void {
    if (!p.alive) return;
    const w: DropWeapon | null = p.w === p.primary && p.primary ? p.primary : p.w === 'deagle' && p.secondary === 'deagle' ? 'deagle' : null;
    if (!w) return;
    this.take(p, w);
    const eye: Vec3 = [p.p[0], p.p[1] + (p.c ? PLAYER_CFG.crouchEye : PLAYER_CFG.standEye), p.p[2]];
    this.thrownBy.set(this.add(w, tossLanding(eye, viewForward(p.yaw, Math.max(-0.6, p.pitch)), this.room.map), eye), p.id);
    this.event(p, 'drop', w);
  }

  /** Died in a live round: the best gun falls at the death spot (before the gear is stripped). */
  onDeath(p: Player): void {
    const w: DropWeapon | null = p.primary ?? (p.secondary === 'deagle' ? 'deagle' : null);
    if (w) this.add(w, [p.p[0], p.p[1], p.p[2]]);
  }

  /** E: swap the nearest floor gun (≤ 1.8 m) into its slot; your old one stays on the floor. */
  pickup(p: Player, id: unknown): void {
    if (!p.alive) return;
    const d = this.list.find((x) => x.id === id) ?? this.nearest(p, DROP.swapRange);
    if (!d || this.dist(p, d) > DROP.swapRange) return;
    const old: DropWeapon | null = isPrimary(d.w) ? p.primary : p.secondary === 'deagle' ? 'deagle' : null;
    this.remove(d);
    if (old) { this.take(p, old); this.add(old, [p.p[0], p.p[1], p.p[2]]); }
    this.give(p, d.w);
  }

  /** 20 Hz: walk over a gun for a slot you have nothing (better than the P-12) in. */
  tick(): void {
    if (!this.list.length) return;
    for (const p of this.room.players.values()) {
      if (!p.alive) continue;
      for (const d of [...this.list]) {
        const wants = isPrimary(d.w) ? !p.primary : p.secondary === 'pistol';
        if (wants && this.dist(p, d) <= DROP.autoRange && !this.held(d, p)) { this.remove(d); this.give(p, d.w); }
      }
    }
  }

  /** Still in the air, or its thrower walking over it right after the toss. */
  private held(d: DropInfo, p: Player): boolean {
    const age = d.at === undefined ? Infinity : this.room.now() - d.at;
    return age < DROP.airMs || (age < DROP.ownerMs && this.thrownBy.get(d.id) === p.id);
  }

  private give(p: Player, w: DropWeapon): void {
    if (isPrimary(w)) p.primary = w;
    else p.secondary = 'deagle';
    this.gearChanged(p);
    this.event(p, 'pick', w);
  }

  private take(p: Player, w: DropWeapon): void {
    if (isPrimary(w)) p.primary = null;
    else p.secondary = 'pistol';
    this.gearChanged(p);
  }

  private add(w: DropWeapon, p: Vec3, from?: Vec3): number {
    const id = this.next++;
    this.list.push({ id, w, p, o: from, at: from ? this.room.now() : undefined });
    if (this.list.length > DROP.maxDrops) this.thrownBy.delete(this.list.shift()!.id); // oldest disappears
    this.changed();
    return id;
  }

  private remove(d: DropInfo): void {
    this.list = this.list.filter((x) => x !== d);
    this.thrownBy.delete(d.id);
    this.changed();
  }

  private nearest(p: Player, range: number): DropInfo | undefined {
    let best: DropInfo | undefined, bd = range;
    for (const d of this.list) { const k = this.dist(p, d); if (k <= bd) { bd = k; best = d; } }
    return best;
  }

  private dist(p: Player, d: DropInfo): number {
    return Math.abs(p.p[1] - d.p[1]) > 1.5 ? Infinity : Math.hypot(p.p[0] - d.p[0], p.p[2] - d.p[2]);
  }

  private event(p: Player, kind: 'pick' | 'drop', w: DropWeapon): void {
    this.room.send(p, { t: 'dropev', kind, w });
  }
}

/** Defusal-only messages routed from GameRoom: buy, use (E: plant / defuse), drop (G), pickup (E). */
export function defusalAction(dz: Defusal, p: Player, m: Extract<ClientMsg, { t: 'buy' | 'use' | 'drop' | 'pickup' }>): void {
  if (m.t === 'buy') { if (BUY_ORDER.includes(m.item)) dz.buy(p, m.item); }
  else if (m.t === 'use') dz.use(p, m.on === true);
  else if (dz.warmup) return; // warmup: every gun is free, nothing to drop
  else if (m.t === 'drop') dz.drops.drop(p);
  else dz.drops.pickup(p, m.id);
}
