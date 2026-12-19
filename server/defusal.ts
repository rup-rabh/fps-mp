/**
 * Bomb Defusal round loop (server-authoritative): warmup → FREEZE (5 s) →
 * LIVE (1:55, no respawns) → ROUND_END (4 s) → … first to roundsToWin (5 / 7 / 13), sides
 * swap after roundsToWin − 1 rounds, match-end board for 6 s, then a fresh match. Owns the C4 (bomb.ts),
 * the economy and the buy menu validation. Driven by GameRoom.tick(now).
 */
import { RESPAWN_MS, type RoundState, type ServerMsg } from '../src/protocol';
import {
  DEFUSAL, PRICES, buyReason, inBuyZone, lossReward, other, sideOf, stripGear, type BuyItem, type Side,
} from '../src/defusalRules';
import type { WeaponDef, WeaponId } from '../src/weaponDefs';
import { Bomb, type BombEvent } from './bomb';
import { MatchStats } from './matchStats';
import { Drops } from './drops';
import type { Player, RoomCtx } from './combat';

const BROADCAST_EVERY_MS = 1000;
const gearOf = (p: Player) => ({ primary: p.primary, secondary: p.secondary, flashes: p.flashes, smokes: p.smokes, hes: p.hes, kit: p.kit });

export class Defusal {
  phase: RoundState['phase'] = 'warmup';
  endsAt = 0;
  liveAt = 0;
  round = 0;
  score: Record<Side, number> = { T: 0, CT: 0 };
  solo = false;
  readonly bomb = new Bomb(() => this.room.map);
  private streak: Record<Side, number> = { T: 0, CT: 0 };
  private win: RoundState['win'] = null;
  private matchWinner: Side | null = null;
  private toWin = 7; // locked per match from the room's roundsToWin (a change restarts it)
  private readonly stats = new MatchStats(); // MVP banner
  readonly drops: Drops; // guns on the floor (G / death / E)
  private had: Record<Side, boolean> = { T: false, CT: false };
  private dirty = true;
  private lastSent = 0;

  constructor(private readonly room: RoomCtx) {
    this.toWin = room.settings.roundsToWin;
    this.drops = new Drops(room, (p) => this.sendLoadout(p), () => { this.dirty = true; });
    for (const p of room.players.values()) this.resetEconomy(p);
  }

  get warmup(): boolean { return this.phase === 'warmup'; }
  /** Mid-round deaths wait for the next round (warmup behaves like TDM). */
  respawnDelay(): number { return this.warmup ? RESPAWN_MS : Infinity; }
  /** FREEZE: movement + shooting locked (looking around and buying are fine). */
  get frozen(): boolean { return this.phase === 'freeze'; }

  owns(p: Player, w: WeaponId): boolean {
    if (this.warmup || w === 'knife' || w === 'pistol') return true; // grenades are counted in utility.ts
    return w === 'deagle' ? p.secondary === 'deagle' : p.primary === w;
  }

  /** A player who joins mid-match sits out (spectates) until the next round. */
  onJoin(p: Player): void {
    this.resetEconomy(p);
    if (!this.warmup) {
      p.alive = false;
      p.respawnAt = Infinity;
    }
    this.dirty = true;
  }

  onDeath(p: Player): void {
    const ev = this.bomb.drop(p);
    if (ev) this.c4(ev);
    if (!this.warmup) { this.drops.onDeath(p); stripGear(p); }
    this.dirty = true;
  }

  onKill(killer: Player, victim: Player, def: WeaponDef): void {
    if (this.phase !== 'live' || killer === victim || sideOf(killer.team) === sideOf(victim.team)) return;
    this.stats.kill(killer.id, victim.id);
    this.addMoney(killer, def.kind === 'melee' ? DEFUSAL.knifeKillReward : DEFUSAL.killReward);
    this.sendLoadout(killer);
  }

  onLeave(p: Player): void {
    const ev = this.bomb.drop(p);
    if (ev) this.c4(ev);
    this.dirty = true;
  }

  use(p: Player, on: boolean): void {
    if (this.phase !== 'live') return;
    const ev = this.bomb.use(p, on, this.room.now(), this.solo);
    if (ev) { this.c4(ev); this.dirty = true; }
  }

  buy(p: Player, item: BuyItem): void {
    const side = sideOf(p.team);
    const reason = buyReason(item, {
      side, phase: this.phase, now: this.room.now(), liveAt: this.liveAt, alive: p.alive,
      inZone: inBuyZone(this.room.map, p.p, side), ...gearOf(p), money: p.money,
    });
    if (reason) return this.room.send(p, { t: 'buyres', item, ok: false, reason });
    p.money -= PRICES[item];
    if (item === 'rifle' || item === 'awp') p.primary = item;
    else if (item === 'deagle') p.secondary = 'deagle'; // replaces the P-12
    else if (item === 'kit') p.kit = true;
    else p[item === 'flash' ? 'flashes' : item === 'smoke' ? 'smokes' : 'hes']++;
    this.room.send(p, { t: 'buyres', item, ok: true });
    this.sendLoadout(p);
  }

  setSolo(on: boolean): void {
    this.solo = on;
    this.dirty = true;
  }

  tick(now: number): void {
    const n = this.counts();
    const ready = (n.players.T > 0 && n.players.CT > 0) || (this.solo && n.players.T + n.players.CT > 0);
    if (this.warmup) {
      if (ready) this.startMatch(now);
    } else if (!ready) {
      this.toWarmup(now);
    } else if (this.phase === 'freeze') {
      if (now >= this.endsAt) this.setPhase('live', now + DEFUSAL.liveMs, now);
    } else if (this.phase === 'live') {
      this.tickLive(now);
    } else if (this.phase === 'end') {
      if (now >= this.endsAt) {
        if (this.matchWinner) this.setPhase('matchEnd', now + DEFUSAL.matchEndMs);
        else this.startRound(now);
      }
    } else if (now >= this.endsAt) {
      this.startMatch(now); // match-end board shown → fresh match
    }
    if (!this.warmup) this.drops.tick(); // walk-over pickups
    if (this.dirty || now - this.lastSent >= BROADCAST_EVERY_MS) {
      this.dirty = false;
      this.lastSent = now;
      const r = this.state();
      for (const p of this.room.players.values()) this.room.send(p, { t: 'round', r: this.stateFor(p, r) });
    }
  }

  /** What one player may see: CTs never learn who carries the bomb (enemy loadout stays private). */
  stateFor(p: Player, r: RoundState = this.state()): RoundState {
    return sideOf(p.team) === 'CT' && r.bomb.id ? { ...r, bomb: { ...r.bomb, id: undefined } } : r;
  }

  state(): RoundState {
    const n = this.counts();
    return {
      phase: this.phase, endsAt: this.endsAt, liveAt: this.liveAt, round: this.round, score: { ...this.score },
      alive: n.alive, players: n.players, bomb: this.bomb.state(), act: this.bomb.actState(), win: this.win,
      matchWinner: this.matchWinner, solo: this.solo, toWin: this.toWin, drops: this.drops.list,
      mvp: this.matchWinner ? this.stats.summary(new Map([...this.room.players.values()].map((p) => [p.id, p.name]))) ?? undefined : undefined,
    };
  }

  sendLoadout(p: Player): void {
    this.room.send(p, {
      t: 'loadout',
      l: {
        money: p.money, ...gearOf(p), free: this.warmup,
        bomb: this.bomb.s === 'carried' && this.bomb.carrier === p.id,
      },
    });
  }

  // ---------- round flow ----------

  private tickLive(now: number): void {
    for (const e of this.bomb.tick(now, this.room.players)) {
      this.c4(e);
      this.dirty = true;
      if (e.ev === 'planted') {
        const planter = this.room.players.get(e.id);
        if (planter) { this.addMoney(planter, DEFUSAL.plantReward); this.sendLoadout(planter); this.stats.plant(planter.id); }
        this.endsAt = this.bomb.explodeAt; // the round clock becomes the C4 countdown
      } else if (e.ev === 'picked') {
        const p = this.room.players.get(e.id);
        if (p) this.sendLoadout(p);
      } else if (e.ev === 'exploded') return this.endRound('T', 'Target Bombed', now);
      else if (e.ev === 'defused') return this.endRound('CT', 'Bomb Defused', now);
    }
    const { alive } = this.counts();
    if (this.had.CT && alive.CT === 0) return this.endRound('T', 'Counter-Terrorists Eliminated', now);
    if (this.had.T && alive.T === 0 && !this.bomb.planted) return this.endRound('CT', 'Terrorists Eliminated', now);
    if (!this.bomb.planted && now >= this.endsAt) this.endRound('CT', 'Time Ran Out', now);
  }

  private startMatch(now: number): void {
    this.score = { T: 0, CT: 0 };
    this.streak = { T: 0, CT: 0 };
    this.round = 0;
    this.stats.reset();
    this.matchWinner = null;
    this.toWin = this.room.settings.roundsToWin;
    for (const p of this.room.players.values()) this.resetEconomy(p);
    this.startRound(now);
  }

  private startRound(now: number): void {
    this.round++;
    if (this.round === this.toWin) this.halftime(); // after toWin − 1 rounds played
    this.setPhase('freeze', now + DEFUSAL.freezeMs, 0); // before respawns: they read the phase
    this.bomb.reset();
    this.drops.clear(); // a new round starts with a clean floor
    this.win = null;
    const players = [...this.room.players.values()];
    for (const p of players) {
      if (!p.alive) stripGear(p); // dead last round: P-12 + knife
      this.sendLoadout(p); // before the spawn message, so the client equips the right weapon
    }
    for (const p of players) this.room.respawn(p, true); // strict team spawns
    const ts = players.filter((p) => sideOf(p.team) === 'T');
    if (ts.length) {
      const carrier = ts[Math.floor(Math.random() * ts.length)];
      this.bomb.give(carrier.id);
      this.sendLoadout(carrier);
    }
    const n = this.counts();
    this.had = { T: n.players.T > 0, CT: n.players.CT > 0 };
  }

  /** After toWin − 1 rounds (6 in FT7): everyone swaps sides, scores follow the players, economy resets. */
  private halftime(): void {
    for (const p of this.room.players.values()) {
      p.team = p.team === 'red' ? 'blue' : 'red';
      this.resetEconomy(p);
    }
    this.score = { T: this.score.CT, CT: this.score.T };
    this.streak = { T: 0, CT: 0 };
    this.room.rosterChanged();
  }

  private endRound(side: Side, reason: string, now: number): void {
    this.bomb.act = null;
    this.score[side]++;
    const loser = other(side);
    this.streak[loser]++;
    this.streak[side] = 0;
    for (const p of this.room.players.values()) {
      this.addMoney(p, sideOf(p.team) === side ? DEFUSAL.winReward : lossReward(this.streak[loser]));
      this.sendLoadout(p);
    }
    if (this.score[side] >= this.toWin) this.matchWinner = side;
    this.win = { side, reason };
    this.setPhase('end', now + DEFUSAL.endMs);
  }

  private toWarmup(now: number): void {
    this.bomb.reset();
    this.win = null;
    this.matchWinner = null;
    this.round = 0;
    this.score = { T: 0, CT: 0 };
    for (const p of this.room.players.values()) if (!p.alive) p.respawnAt = now + RESPAWN_MS;
    this.setPhase('warmup', 0, 0);
    for (const p of this.room.players.values()) this.sendLoadout(p);
  }

  private setPhase(phase: RoundState['phase'], endsAt: number, liveAt = this.liveAt): void {
    this.phase = phase;
    this.endsAt = endsAt;
    this.liveAt = liveAt;
    this.dirty = true;
  }

  // ---------- helpers ----------

  private resetEconomy(p: Player): void {
    p.money = DEFUSAL.startMoney;
    stripGear(p);
  }

  private addMoney(p: Player, amount: number): void {
    p.money = Math.min(DEFUSAL.maxMoney, p.money + amount);
  }

  private c4(e: BombEvent): void {
    const m: ServerMsg = { t: 'c4', ev: e.ev, id: e.id, p: e.p };
    if (e.ev !== 'picked' && e.ev !== 'dropped') return this.room.broadcast(m);
    const anon: ServerMsg = { ...m, id: '' }; // who picked up / dropped the C4 is T-side knowledge
    for (const p of this.room.players.values()) this.room.send(p, sideOf(p.team) === 'CT' ? anon : m);
  }

  private counts(): { players: Record<Side, number>; alive: Record<Side, number> } {
    const players = { T: 0, CT: 0 }, alive = { T: 0, CT: 0 };
    for (const p of this.room.players.values()) {
      const s = sideOf(p.team);
      players[s]++;
      if (p.alive) alive[s]++;
    }
    return { players, alive };
  }
}
