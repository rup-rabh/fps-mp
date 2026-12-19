/**
 * Bomb Defusal HUD (DOM, change-gated writes): top-center `T score | clock or C4 | CT score`
 * with alive pips, center round banner, plant/defuse progress bar, money + C4/KIT
 * badges, an action hint line and the spectator banner. Builds its own elements.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const C4_ICON = '<svg viewBox="0 0 20 14" width="22" height="15"><rect x="1" y="2" width="18" height="10" rx="1" fill="#3b3b2e" stroke="#ff4a3a"/>'
  + '<rect x="4" y="5" width="7" height="4" fill="#9fd36b"/><circle cx="15" cy="7" r="1.8" fill="#ff3020"/></svg>';

export interface TopInfo {
  scoreT: number;
  scoreCT: number;
  clock: string; // "1:42", "0:31" … or '' when the C4 icon replaces it
  c4: boolean; // planted: show the bomb icon + countdown
  urgent: boolean; // red clock (< 10 s)
  aliveT: number;
  playersT: number;
  aliveCT: number;
  playersCT: number;
  label: string; // "ROUND 3", "WARMUP", "HALFTIME"…
}

export class DefusalHud {
  private readonly root = document.createElement('div');
  private readonly top = this.el('dfTop');
  private readonly banner = this.el('dfBanner');
  private readonly progress = this.el('dfProgress');
  private readonly money = this.el('dfMoney');
  private readonly hintEl = this.el('dfHint');
  private readonly spec = this.el('dfSpec');
  private readonly buyHint = this.el('dfBuyHint');
  private readonly toastEl = this.el('dfToast');
  private toastUntil = 0; // performance.now() ms
  private readonly cache = new Map<HTMLElement, string>();

  constructor() {
    this.root.id = 'defusalHud';
    this.root.append(this.top, this.banner, this.progress, this.money, this.hintEl, this.spec, this.buyHint, this.toastEl);
    this.buyHint.innerHTML = '<b>B</b> Press B to Buy';
    this.show(this.buyHint, false);
    this.show(this.toastEl, false);
    document.getElementById('hud')!.append(this.root);
  }

  dispose(): void {
    this.root.remove();
  }

  setTop(i: TopInfo): void {
    const pips = (alive: number, total: number) =>
      Array.from({ length: total }, (_, k) => `<i class="${k < alive ? 'on' : ''}"></i>`).join('');
    const mid = i.c4 ? `<span class="c4">${C4_ICON} ${i.clock}</span>` : `<span class="${i.urgent ? 'urgent' : ''}">${i.clock}</span>`;
    this.set(this.top, `<div class="side t"><div class="pips">${pips(i.aliveT, i.playersT)}</div><b>${i.scoreT}</b><small>T</small></div>
      <div class="mid"><div class="clock">${mid}</div><div class="lbl">${esc(i.label)}</div></div>
      <div class="side ct"><small>CT</small><b>${i.scoreCT}</b><div class="pips">${pips(i.aliveCT, i.playersCT)}</div></div>`);
  }

  /** Center banner, e.g. "TERRORISTS WIN" / "Target Bombed". null hides it. */
  setBanner(big: string | null, sub = '', cls = ''): void {
    this.show(this.banner, !!big);
    if (big) this.set(this.banner, `<div class="big ${cls}">${esc(big)}</div><div class="sub">${esc(sub)}</div>`);
  }

  /** Plant / defuse progress (0..1), null hides. */
  setProgress(label: string | null, frac = 0): void {
    this.show(this.progress, label !== null);
    if (label === null) return;
    this.set(this.progress, `<div class="lbl">${esc(label)}</div><div class="bar"><div style="width:${(Math.min(Math.max(frac, 0), 1) * 100).toFixed(1)}%"></div></div>`);
  }

  setMoney(money: number, badges: string[]): void {
    const b = badges.map((x) => `<span class="badge ${x.toLowerCase()}">${x}</span>`).join('');
    this.set(this.money, `<b>$${money}</b>${b}`);
  }

  setHint(text: string | null): void {
    this.show(this.hintEl, !!text);
    if (text) this.set(this.hintEl, esc(text));
  }

  /** Subtle bottom-left prompt while inside your buy zone during buy time. */
  setBuyHint(on: boolean): void {
    this.show(this.buyHint, on);
  }

  /** Short message (e.g. why B did nothing), hidden after `seconds`. */
  toast(text: string, seconds: number): void {
    this.toastEl.textContent = text;
    this.toastUntil = performance.now() + seconds * 1000;
    this.show(this.toastEl, true);
  }

  tick(): void {
    if (this.toastUntil && performance.now() >= this.toastUntil) {
      this.toastUntil = 0;
      this.show(this.toastEl, false);
    }
  }

  setSpectate(text: string | null): void {
    this.show(this.spec, !!text);
    if (text) this.set(this.spec, esc(text));
  }

  private el(id: string): HTMLElement {
    const e = document.createElement('div');
    e.id = id;
    return e;
  }

  private show(el: HTMLElement, on: boolean): void {
    const v = on ? '' : 'none';
    if (el.style.display !== v) el.style.display = v;
  }

  private set(el: HTMLElement, html: string): void {
    if (this.cache.get(el) === html) return;
    this.cache.set(el, html);
    el.innerHTML = html;
  }
}
