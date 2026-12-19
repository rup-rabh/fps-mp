/** Multiplayer HUD: killfeed, TAB scoreboard, health, damage vignette + direction, death overlay, net banner. */
import { accentHex } from './teamColors';
import type { MatchMode, RosterEntry, Team } from './protocol';

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HS_ICON =
  '<svg class="hs" viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
  '<path d="M8 0v4M8 10v6M1 7h4M11 7h4" stroke="currentColor" stroke-width="1.6"/></svg>';
const KILLFEED_MAX = 4;
const KILLFEED_TTL = 5;

export interface KillInfo {
  killer: string;
  killerTeam: Team | null;
  victim: string;
  victimTeam: Team | null;
  weapon: string;
  head: boolean;
  mine: boolean; // local player involved
}

export class MultiHud {
  private readonly hpEl = $('hp');
  private readonly hpVal = $('hp').querySelector('b') as HTMLElement;
  private readonly feedEl = $('killfeed');
  private readonly vignette = $('vignette');
  private readonly dmgDir = $('dmgDir');
  private readonly deathEl = $('deathOverlay');
  private readonly deathBy = $('deathBy');
  private readonly deathTimer = $('deathTimer');
  private readonly board = $('scoreboard');
  private readonly banner = $('netBanner');
  private feed: { el: HTMLElement; t: number }[] = [];
  private hurt = 0;
  private deathLeft = 0;
  private boardKey = '';

  show(on: boolean): void {
    for (const el of [this.hpEl, this.feedEl]) el.style.display = on ? '' : 'none';
    if (!on) {
      this.feedEl.innerHTML = '';
      this.feed = [];
      this.scoreboard(false);
      this.alive();
      this.status(null);
    }
  }

  health(hp: number): void {
    this.hpVal.textContent = String(hp);
    this.hpEl.classList.toggle('low', hp <= 30);
  }

  kill(k: KillInfo): void {
    const name = (n: string, t: Team | null) => `<span class="${t ?? 'ffa'}">${esc(n)}</span>`;
    const el = document.createElement('div');
    el.className = 'kf' + (k.mine ? ' mine' : '');
    el.innerHTML = `${name(k.killer, k.killerTeam)} <i>${esc(k.weapon)}</i>${k.head ? HS_ICON : ''} ${name(k.victim, k.victimTeam)}`;
    this.feedEl.prepend(el);
    this.feed.unshift({ el, t: KILLFEED_TTL });
    while (this.feed.length > KILLFEED_MAX) this.feed.pop()!.el.remove();
  }

  /** `angle`: attacker direction relative to view, radians, 0 = straight ahead, + = left. */
  damage(angle: number): void {
    this.hurt = 1;
    this.dmgDir.style.transform = `rotate(${-angle}rad)`;
  }

  death(killer: string, ms: number): void {
    this.deathLeft = ms / 1000;
    this.deathBy.textContent = killer ? `killed by ${killer}` : '';
    this.deathEl.style.display = 'flex';
  }

  alive(): void {
    this.deathLeft = 0;
    this.deathEl.style.display = 'none';
  }

  status(text: string | null): void {
    this.banner.textContent = text ?? '';
    this.banner.style.display = text ? 'block' : 'none';
  }

  scoreboard(visible: boolean, roster: RosterEntry[] = [], mode: MatchMode = 'ffa', localId = '', room = ''): void {
    this.board.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    const sorted = [...roster].sort((a, b) =>
      mode !== 'ffa' && a.team !== b.team ? (a.team === 'red' ? -1 : 1) : b.kills - a.kills || a.deaths - b.deaths);
    const key = JSON.stringify([sorted, mode, localId]);
    if (key === this.boardKey) return;
    this.boardKey = key;
    const teamScore = (t: Team) => roster.filter((r) => r.team === t).reduce((s, r) => s + r.kills, 0);
    const label = (t: Team) => (mode === 'defusal' ? (t === 'red' ? 'T' : 'CT') : t.toUpperCase());
    const head = mode === 'defusal' ? 'BOMB DEFUSAL'
      : mode === 'tdm' ? `<span class="red">RED ${teamScore('red')}</span> · <span class="blue">${teamScore('blue')} BLUE</span>`
      : 'FREE-FOR-ALL';
    const rows = sorted.map((r) => `<tr class="${r.id === localId ? 'me' : ''}">
      <td class="${mode !== 'ffa' ? r.team : 'ffa'}"><i class="swatch" style="background:#${accentHex(r.accent).toString(16).padStart(6, '0')}"></i>${esc(r.name)}</td><td>${mode !== 'ffa' ? label(r.team) : '—'}</td>
      <td>${r.kills}</td><td>${r.deaths}</td><td>${r.ping}</td></tr>`).join('');
    this.board.innerHTML = `<div class="sbHead">ROOM ${esc(room)} · ${head} · ${roster.length}/10</div>
      <table><tr><th>NAME</th><th>TEAM</th><th>K</th><th>D</th><th>PING</th></tr>${rows}</table>`;
  }

  frame(dt: number): void {
    for (const f of this.feed) {
      f.t -= dt;
      f.el.style.opacity = String(Math.min(1, Math.max(0, f.t / 0.6)));
    }
    while (this.feed.length && this.feed[this.feed.length - 1].t <= 0) this.feed.pop()!.el.remove();
    if (this.hurt > 0) {
      this.hurt = Math.max(0, this.hurt - dt * 1.6);
      this.vignette.style.opacity = String(this.hurt * 0.85);
      this.dmgDir.style.opacity = String(Math.min(1, this.hurt * 1.5));
    }
    if (this.deathLeft > 0) {
      this.deathLeft = Math.max(0, this.deathLeft - dt);
      this.deathTimer.textContent = `respawning in ${this.deathLeft.toFixed(1)}s`;
    }
  }
}
