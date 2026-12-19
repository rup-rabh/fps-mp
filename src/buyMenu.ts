/**
 * Defusal buy menu (B). Opens WITHOUT leaving pointer lock: while locked, the
 * game's Input routes B / 1–4 here (via DefusalClient.onKey), so there is no
 * cursor banner and no ESC menu. If the cursor gets unlocked (Esc while open),
 * the panel stays up with clickable buttons; B / Esc / CLOSE close it again.
 * Keys are handled by exactly one listener: Input when locked, ours when unlocked.
 * The server re-validates every purchase (defusalRules.buyReason).
 */
import { BUY_LABELS, BUY_ORDER, PRICES, buyReason, type BuyContext, type BuyItem } from './defusalRules';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class BuyMenu {
  private readonly el = document.createElement('div');
  private isOpen = false;
  private key = '';
  private flash = '';
  private flashT = 0;

  /** `onClose(gesture)` runs after closing; gesture = closed by a key / click, so re-locking is allowed. */
  constructor(private readonly onBuy: (item: BuyItem) => void, private readonly onClose: (gesture: boolean) => void) {
    this.el.id = 'buyMenu';
    this.el.style.display = 'none';
    document.body.append(this.el);
    this.el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b || b.dataset.close) return this.close(true); // CLOSE button or the dimmed backdrop
      this.onBuy(b.dataset.item as BuyItem);
    });
    addEventListener('keydown', this.onUnlockedKey);
  }

  get open(): boolean { return this.isOpen; }

  show(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.key = '';
    this.el.style.display = 'flex';
  }

  close(gesture: boolean): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.style.display = 'none';
    this.onClose(gesture);
  }

  /** Keys while pointer-locked (from the game's Input). True = consumed (no weapon switch). */
  handleKey(code: string): boolean {
    if (!this.isOpen) return false;
    const n = /^Digit([1-7])$/.exec(code);
    if (n) this.onBuy(BUY_ORDER[Number(n[1]) - 1]);
    else if (code === 'KeyB') this.close(true);
    else return /^Digit\d$/.test(code); // no slot switching while shopping
    return true;
  }

  /** Purchase result from the server: brief ✓ / reason line. */
  result(ok: boolean, item: BuyItem, reason?: string): void {
    this.flash = ok ? `✓ ${BUY_LABELS[item]}` : `✗ ${reason ?? 'Refused'}`;
    this.flashT = 1.6;
    this.key = '';
  }

  /** Per frame while open: grey out what you can't buy (same rule the server uses). */
  frame(dt: number, c: BuyContext): void {
    if (!this.isOpen) return;
    this.flashT = Math.max(0, this.flashT - dt);
    const locked = !!document.pointerLockElement;
    const rows = BUY_ORDER.map((item, i) => {
      const why = buyReason(item, c);
      return `<button data-item="${item}" class="${why ? 'no' : ''}" title="${esc(why ?? '')}">
        <b>${i + 1}</b><span>${BUY_LABELS[item]}</span><em>$${PRICES[item]}</em><small>${esc(why ?? '')}</small></button>`;
    }).join('');
    const msg = this.flashT > 0 ? `<div class="msg">${esc(this.flash)}</div>` : '';
    const foot = locked ? 'B · Esc shows cursor' : 'B / Esc';
    const html = `<div class="panel${locked ? ' locked' : ''}"><div class="head">BUY MENU <span>$${c.money}</span></div>${rows}${msg}
      <button data-close="1" class="closeBtn">CLOSE (${foot})</button></div>`;
    if (html === this.key) return;
    this.key = html;
    this.el.innerHTML = html;
  }

  dispose(): void {
    removeEventListener('keydown', this.onUnlockedKey);
    this.el.remove();
  }

  /** Cursor unlocked (the game's Input ignores keys then): the keyboard still works here. */
  private readonly onUnlockedKey = (e: KeyboardEvent): void => {
    if (!this.isOpen || e.repeat || document.pointerLockElement) return;
    const n = /^Digit([1-7])$/.exec(e.code);
    if (n) {
      e.preventDefault();
      this.onBuy(BUY_ORDER[Number(n[1]) - 1]);
    } else if (e.code === 'KeyB' || e.code === 'Escape') {
      e.preventDefault();
      this.close(true);
    }
  };
}
