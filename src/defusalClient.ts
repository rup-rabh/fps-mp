/**
 * Client side of Bomb Defusal: follows the server's round state, drives the
 * C4 model / beeps, the Defusal HUD, the buy menu (B), plant/defuse (hold E),
 * freeze-time / planting movement lock and dead-player spectating.
 * The server decides everything; this only presents it and sends intents.
 */
import type { Game } from './game';
import type { RemotePlayers } from './remotePlayers';
import type { ClientMsg, Loadout, RosterEntry, RoundState, ServerMsg } from './protocol';
import { DEFUSAL, SIDE_NAME, buyWindowReason, inBuyZone, sideOf, siteAt, type BuyContext, type Side } from './defusalRules';
import type { Vec3 } from './mapData';
import { DefusalHud } from './hudDefusal';
import { C4Model } from './c4';
import { REACH } from './spatialMath';
import { BuyMenu } from './buyMenu';
import { MvpBanner } from './mvpBanner';
import { DROP_NAMES, DropsVisuals } from './dropsVisuals';
import { RoundCues } from './roundCues';
import { Spectator, type CamPose } from './spectate';
import { buildBombsites, animateBombsites } from './bombsites';
import type * as THREE from 'three';

export interface DefusalHost {
  readonly game: Game;
  readonly remotes: RemotePlayers;
  readonly localId: string;
  readonly roster: RosterEntry[];
  readonly alive: boolean;
  send(m: ClientMsg): void;
  serverNow(): number;
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export class DefusalClient {
  r: RoundState | null = null;
  l: Loadout = {
    money: DEFUSAL.startMoney, primary: null, secondary: 'pistol', flashes: 0, smokes: 0, hes: 0, kit: false, bomb: false, free: true,
  };
  private readonly hud = new DefusalHud();
  private readonly mvp = new MvpBanner();
  private readonly drops: DropsVisuals; // guns on the floor (G / E)
  private readonly cues: RoundCues; // round-start / halftime / bomb banners
  private readonly c4: C4Model;
  private readonly buy: BuyMenu;
  private readonly spec: Spectator;
  private readonly hp = new Map<string, number>();
  private usingE = false;
  private keypad = 0;
  private lastWinKey = '';
  private sites: THREE.Group;
  private sitesMap = '';
  private t = 0;

  constructor(private readonly host: DefusalHost) {
    const g = host.game;
    this.c4 = new C4Model(g.scene, g.sfx);
    this.buy = new BuyMenu((item) => host.send({ t: 'buy', item }), (gesture) => this.afterBuyClose(gesture));
    this.spec = new Spectator(host.remotes);
    this.drops = new DropsVisuals(g.scene);
    this.cues = new RoundCues(g.sfx);
    this.sites = this.buildSites();
  }

  get side(): Side { return sideOf(this.host.roster.find((e) => e.id === this.host.localId)?.team ?? 'red'); }
  get warmup(): boolean { return !this.r || this.r.phase === 'warmup'; }
  get spectating(): boolean { return !this.host.alive && !this.warmup; }
  get menuOpen(): boolean { return this.buy.open; }

  /** Movement + firing locked: FREEZE, or while planting / defusing (optimistic while E is held). */
  get frozen(): boolean {
    const r = this.r;
    if (!r) return false;
    return r.phase === 'freeze' || r.act?.id === this.host.localId || (this.usingE && this.canUseHere());
  }

  handle(m: ServerMsg): boolean {
    const g = this.host.game;
    switch (m.t) {
      case 'round': {
        this.r = m.r;
        const key = m.r.win ? `${m.r.round}${m.r.win.side}` : '';
        if (key && key !== this.lastWinKey) g.sfx.roundEnd(m.r.win!.side === this.side);
        this.lastWinKey = key;
        if (m.r.phase !== 'freeze' && m.r.phase !== 'live') this.buy.close(false);
        this.drops.sync(m.r.drops ?? []);
        this.cues.round(m.r, this.side);
        return true;
      }
      case 'loadout':
        this.l = m.l;
        g.weapons.setLoadout(m.l.free ? null : m.l);
        return true;
      case 'dropev':
        this.hud.toast(`${m.kind === 'pick' ? 'Picked up' : 'Dropped'} ${DROP_NAMES[m.w]}`, 1.6);
        g.sfx.switchWeapon();
        return true;
      case 'buyres':
        this.buy.result(m.ok, m.item, m.reason);
        if (m.ok) g.sfx.switchWeapon();
        return true;
      case 'c4': {
        // World sounds come from the bomb itself (panned, muffled by distance and walls); confirmations are UI.
        if (m.ev === 'defuseStart' && m.p) g.sfx.defuseStartAt(m.p);
        else if (m.ev === 'planted' && m.p) g.sfx.beepAt(m.p, REACH.c4Planted, 2400, 0.25, 0.5);
        else if (m.ev === 'defused') { g.sfx.beep(1200, 0.12, 0.3); g.sfx.beep(1800, 0.2, 0.3); }
        else if (m.ev === 'exploded' && m.p) { g.sfx.explosionAt(m.p); g.effects.flashBurst(m.p); }
        this.cues.c4(m.ev, m.p ? siteAt(g.map, m.p) : null);
        return true;
      }
      case 'hit':
        this.hp.set(m.target, m.hp);
        return false;
      case 'spawn':
        this.hp.set(m.id, 100);
        return false;
      default:
        return false;
    }
  }

  /** 60 Hz: E-key intent and spectator target cycling. */
  tick(): void {
    const inp = this.host.game.input;
    const want = this.host.alive && inp.locked && inp.isDown('KeyE') && this.r?.phase === 'live';
    if (want !== this.usingE) {
      this.usingE = want;
      this.host.send({ t: 'use', on: want });
    }
    if (!this.spectating) return this.spec.stop();
    const myTeam = this.host.roster.find((e) => e.id === this.host.localId)?.team;
    const mates = this.host.roster
      .filter((e) => e.id !== this.host.localId && e.team === myTeam && this.host.remotes.view(e.id)?.alive)
      .map((e) => e.id);
    this.spec.update(mates, inp.mouseDown, inp.rightDown);
  }

  camera(): CamPose | null {
    return this.spectating ? this.spec.camera() : null;
  }

  /** Keys while pointer-locked. B opens the menu in place (pointer stays locked) or explains why not. */
  onKey(code: string): boolean {
    if (this.buy.handleKey(code)) return true;
    if (code === 'KeyG' && !this.warmup) { this.host.send({ t: 'drop' }); return true; }
    if (code === 'KeyE' && this.drops.near && this.r && !this.canUseHere()) this.host.send({ t: 'pickup', id: this.drops.near.id }); // the C4 comes first
    if (code !== 'KeyB') return false;
    const why = this.buyBlocked();
    if (why) this.hud.toast(why, 2);
    else this.buy.show();
    return true;
  }

  /** Player-facing reason B can't open the menu right now, or null. */
  private buyBlocked(): string | null {
    if (this.warmup) return 'Buying opens when the round starts';
    const w = buyWindowReason(this.buyCtx());
    if (w === 'Not in your buy zone') return 'Move to your spawn buy zone to buy';
    if (w === 'Buy time is over') return 'Buy time expired';
    return w;
  }

  private buyCtx(): BuyContext {
    const r = this.r!;
    return {
      side: this.side, phase: r.phase, now: this.host.serverNow(), liveAt: r.liveAt, alive: this.host.alive,
      inZone: inBuyZone(this.host.game.map, this.host.game.player.pos, this.side),
      money: this.l.money, primary: this.l.primary, secondary: this.l.secondary, flashes: this.l.flashes,
      smokes: this.l.smokes, hes: this.l.hes, kit: this.l.kit,
    };
  }

  /** Menu closed. Locked: nothing to do. Unlocked: re-lock only on a user gesture, else show the ESC menu. */
  private afterBuyClose(gesture: boolean): void {
    const g = this.host.game;
    if (g.input.locked || g.mode === null) return;
    if (!gesture) return g.hud.showMenu(true);
    g.lockPointer();
    setTimeout(() => { if (!g.input.locked && g.mode) g.hud.showMenu(true); }, 400); // refused (Esc cooldown)
  }

  frame(dt: number): void {
    const r = this.r;
    const g = this.host.game;
    const now = this.host.serverNow();
    const me = g.player.pos;
    if (this.sitesMap !== g.map.id) { g.scene.remove(this.sites); this.sites = this.buildSites(); } // map changed
    animateBombsites(this.sites, (this.t += dt));
    const planted = r?.bomb.s === 'planted';
    this.c4.update(dt, planted ? 'planted' : r?.bomb.s === 'dropped' ? 'dropped' : 'hidden', r?.bomb.p, (r?.bomb.at ?? 0) - now);
    if (!r) return;

    const left = (planted ? r.bomb.at! : r.endsAt) - now;
    const half = r.round === r.toWin && r.phase === 'freeze';
    const label = r.phase === 'warmup' ? 'WARMUP' : r.phase === 'matchEnd' ? 'MATCH OVER'
      : `ROUND ${r.round}${half ? ' · SIDES SWAPPED' : r.phase === 'freeze' ? ' · BUY TIME' : ''}${r.solo ? ' · SOLO TEST' : ''}`;
    this.hud.setTop({
      scoreT: r.score.T, scoreCT: r.score.CT, clock: r.phase === 'warmup' ? '—' : fmt(left), c4: planted,
      urgent: r.phase === 'live' && left < 10_000, aliveT: r.alive.T, playersT: r.players.T,
      aliveCT: r.alive.CT, playersCT: r.players.CT, label,
    });

    this.mvp.update(r);
    if (r.phase === 'matchEnd' && r.matchWinner && r.mvp) this.hud.setBanner(null); // the MVP banner says it all
    else if (r.phase === 'matchEnd' && r.matchWinner) this.hud.setBanner(`${SIDE_NAME[r.matchWinner]} WIN THE MATCH`, `${r.score.T} – ${r.score.CT} · new match soon`, r.matchWinner.toLowerCase());
    else if (r.phase === 'end' && r.win) this.hud.setBanner(`${SIDE_NAME[r.win.side]} WIN`, r.win.reason, r.win.side.toLowerCase());
    else this.hud.setBanner(null);

    // Plant / defuse progress: for whoever is acting, and for anyone spectating them.
    const watching = this.spec.target ?? this.host.localId;
    if (r.act && r.act.id === watching) {
      const kit = r.act.kind === 'defuse' && r.act.end - r.act.start <= DEFUSAL.kitDefuseMs;
      this.hud.setProgress(r.act.kind === 'plant' ? 'PLANTING C4' : `DEFUSING${kit ? ' (KIT)' : ''}`, (now - r.act.start) / (r.act.end - r.act.start));
    } else this.hud.setProgress(null);
    if (r.act?.kind === 'plant' && (this.keypad -= dt) <= 0) { // keypad beeps while the C4 is armed
      this.keypad = 0.4;
      const p = r.act.id === this.host.localId ? me : this.host.remotes.view(r.act.id)?.p;
      if (p) g.sfx.beepAt([p[0], p[1] + 1, p[2]], REACH.keypad, 1500 + Math.random() * 600, 0.05, 0.3); // at the planter's hands
    }

    const badges = [...(this.l.bomb ? ['C4'] : []), ...(this.l.kit ? ['KIT'] : [])];
    this.hud.setMoney(this.l.money, badges);
    this.hud.setHint(this.hint());

    const t = this.spec.target ? this.host.roster.find((e) => e.id === this.spec.target) : null;
    this.hud.setSpectate(!this.spectating ? null : t
      ? `SPECTATING: ${t.name} · ${this.hp.get(t.id) ?? 100} HP · LMB/RMB to switch`
      : 'No teammates alive — waiting for the next round');

    const ctx = this.buyCtx();
    const canBuy = r.phase !== 'warmup' && buyWindowReason(ctx) === null;
    if (this.buy.open && !canBuy) this.buy.close(false); // time up, left the zone or died
    this.buy.frame(dt, ctx);
    const holds = (w: string) => (w === 'deagle' ? this.l.secondary === 'deagle' : !!this.l.primary);
    this.drops.frame(me, now, this.host.alive && !this.buy.open, holds);
    this.hud.setBuyHint(canBuy && !this.buy.open);
    this.hud.tick();
  }

  dispose(): void {
    const g = this.host.game;
    if (this.usingE) this.host.send({ t: 'use', on: false });
    this.spec.stop();
    this.buy.dispose();
    this.c4.dispose();
    g.scene.remove(this.sites);
    this.hud.dispose();
    this.mvp.hide();
    this.drops.dispose();
    this.cues.dispose();
    g.weapons.setLoadout(null);
  }

  // ---------- helpers ----------

  private buildSites(): THREE.Group {
    const g = this.host.game;
    const s = buildBombsites(g.scene, g.map);
    s.visible = true;
    this.sitesMap = g.map.id;
    return s;
  }

  private canUseHere(): boolean {
    const r = this.r!, me = this.host.game.player.pos;
    if (this.l.bomb && r.bomb.s === 'carried') return !!siteAt(this.host.game.map, me);
    return r.bomb.s === 'planted' && (this.side === 'CT' || r.solo) && !!r.bomb.p && dist(me, r.bomb.p) <= DEFUSAL.defuseRange;
  }

  private hint(): string | null {
    const r = this.r!;
    if (r.phase === 'warmup') return r.solo ? null : 'WARMUP — waiting for at least 1 T and 1 CT (or host: Start 1-Player Test in ESC)';
    if (!this.host.alive) return null;
    if (r.phase === 'freeze') return null;
    if (r.phase !== 'live' || r.act?.id === this.host.localId) return null;
    if (this.canUseHere()) return r.bomb.s === 'planted' ? 'Hold E to defuse' : 'Hold E to plant the C4';
    if (this.l.bomb) return 'You have the C4 — plant it at site A or B';
    return null;
  }
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
