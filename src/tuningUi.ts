/**
 * ESC-menu "Movement & Gunplay" block under Match Settings: bunny hop, recoil randomness,
 * movement speed, movement inaccuracy and per-weapon damage. Built here (no index.html markup).
 * Each control is greyed out for non-hosts, and for hosts when the server admin has locked it.
 */
import type { MatchSettingsHost } from './matchSettingsUi';
import { DAMAGE_WEAPONS, TUNING_LIMITS, type HostKey } from './tuning';

type Slider = 'recoilRandom' | 'moveSpeed' | 'moveSpread';
const SLIDERS: [Slider, string][] = [['recoilRandom', 'Recoil randomness'], ['moveSpeed', 'Movement speed'], ['moveSpread', 'Movement inaccuracy']];
const WEAPON_LABEL: Record<string, string> = { rifle: 'AR-7', deagle: 'D-50', pistol: 'P-12', awp: 'AWP', knife: 'Knife', he: 'HE' };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

export class TuningPanel {
  private readonly bhop: [HTMLButtonElement, HTMLButtonElement];
  private readonly sliders = new Map<Slider, { input: HTMLInputElement; val: HTMLElement }>();
  private readonly dmg = new Map<string, HTMLInputElement>();
  private readonly lockNote = el('em', 'tuLock');

  constructor(private readonly host: MatchSettingsHost, parent: HTMLElement, before: Element | null) {
    const box = el('div', 'tuning');
    const head = el('div', 'msHead', 'MOVEMENT & GUNPLAY ');
    head.append(this.lockNote);
    const row = el('div', 'row2 ms');
    this.bhop = [el('button', '', 'BUNNY HOP OFF'), el('button', '', 'BUNNY HOP ON')];
    this.bhop.forEach((b, i) => b.addEventListener('click', () => this.set('bhop', { bhop: i === 1 })));
    row.append(...this.bhop);
    box.append(head, row);
    for (const [key, label] of SLIDERS) {
      const [lo, hi] = TUNING_LIMITS[key];
      const wrap = el('label', 'tuSlider', `${label} `);
      const val = el('span', 'tuVal');
      const input = el('input');
      input.type = 'range';
      input.min = String(lo * 100);
      input.max = String(hi * 100);
      input.step = '5';
      input.addEventListener('input', () => { val.textContent = `${input.value}%`; });
      input.addEventListener('change', () => this.set(key, { [key]: Number(input.value) / 100 }));
      wrap.append(val, input);
      box.append(wrap);
      this.sliders.set(key, { input, val });
    }
    box.append(el('div', 'msHead', 'WEAPON DAMAGE %'));
    const grid = el('div', 'tuDmg');
    for (const w of DAMAGE_WEAPONS) {
      const l = el('label', '', `${WEAPON_LABEL[w]} `);
      const input = el('input');
      input.type = 'number';
      input.min = String(TUNING_LIMITS.damage[0] * 100);
      input.max = String(TUNING_LIMITS.damage[1] * 100);
      input.step = '5';
      input.addEventListener('change', () => {
        const v = Number(input.value) / 100;
        const [lo, hi] = TUNING_LIMITS.damage;
        if (!(v >= lo && v <= hi)) return this.refresh();
        this.set('damage', { damage: { ...this.host.rules().damage, [w]: v } });
      });
      l.append(input);
      grid.append(l);
      this.dmg.set(w, input);
    }
    box.append(grid);
    parent.insertBefore(box, before);
  }

  private can(key: HostKey): boolean {
    return this.host.editable() && !this.host.locked().includes(key);
  }

  private set(key: HostKey, patch: Parameters<MatchSettingsHost['change']>[0]): void {
    if (this.can(key)) this.host.change(patch);
    else this.refresh();
  }

  refresh(): void {
    const r = this.host.rules();
    this.bhop.forEach((b, i) => { b.classList.toggle('active', r.bhop === (i === 1)); b.disabled = !this.can('bhop'); });
    for (const [key, s] of this.sliders) {
      s.input.value = String(Math.round(r[key] * 100));
      s.val.textContent = `${s.input.value}%`;
      s.input.disabled = !this.can(key);
    }
    for (const [w, input] of this.dmg) {
      if (document.activeElement !== input) input.value = String(Math.round(r.damage[w as keyof typeof r.damage] * 100));
      input.disabled = !this.can('damage');
    }
    const locked = this.host.locked();
    this.lockNote.textContent = this.host.editable() && locked.length ? '(greyed = locked by the server admin)' : '';
  }
}
