/** DOM HUD + ESC pause menu + persisted settings. DOM writes are change-gated. */
import { GRENADES, SLOT_KEYS, isGrenade, type WeaponId } from './weaponDefs';
import type { Inventory } from './inventory';

export interface Settings {
  sensitivity: number; // CS-style: degrees per count = sensitivity * 0.022
  volume: number;
  fpsCap: boolean;
}

export type HitKind = 'predict' | 'hit' | 'head' | 'kill';
const LABEL: Partial<Record<WeaponId, string>> = { rifle: 'RIFLE', pistol: 'PISTOL', deagle: 'DEAGLE', knife: 'KNIFE', awp: 'AWP' };
const NADE_TAG = { flash: 'F', smoke: 'S', he: 'H' } as const;

const KEY = 'greybox-fps-settings';
const DEFAULTS: Settings = { sensitivity: 2, volume: 0.5, fpsCap: true };

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class Hud {
  private readonly hitEl = $('hitmarker');
  private readonly ammoEl = $('ammo');
  private readonly weaponEl = $('weaponName');
  private readonly reloadBar = $('reloadBar');
  private readonly reloadFill = $('reloadBar').firstElementChild as HTMLElement;
  private readonly perfEl = $('perf');
  private readonly statsEl = $('stats');
  private readonly logEl = $('log');
  private readonly menuEl = $('menu');
  private hitT = 0;
  private hitDur = 0.2;
  private hitKind: HitKind = 'hit';
  private readonly scopeEl = $('scope');
  private scoped = false;
  private readonly crossEl = $('crosshair');
  private readonly slotsEl = $('slots');
  private logLines: { text: string; cls: string; t: number }[] = [];
  private frames = 0;
  private fpsTime = 0;
  private worstFrame = 0;
  private cache = new Map<HTMLElement, string>();

  constructor(settings: Settings, onChange: (s: Settings) => void) {
    const sens = $<HTMLInputElement>('sens');
    const vol = $<HTMLInputElement>('vol');
    const cap = $<HTMLInputElement>('cap');
    const sync = () => {
      $('sensVal').textContent = settings.sensitivity.toFixed(2);
      $('volVal').textContent = Math.round(settings.volume * 100) + '%';
    };
    sens.value = String(settings.sensitivity);
    vol.value = String(settings.volume);
    cap.checked = settings.fpsCap;
    sync();
    const commit = () => { sync(); saveSettings(settings); onChange(settings); };
    sens.addEventListener('input', () => { settings.sensitivity = Number(sens.value); commit(); });
    vol.addEventListener('input', () => { settings.volume = Number(vol.value); commit(); });
    cap.addEventListener('change', () => { settings.fpsCap = cap.checked; commit(); });
  }

  showMenu(show: boolean): void {
    this.menuEl.style.display = show ? 'flex' : 'none';
  }

  /**
   * 'predict': subtle white marker the instant a local ray hits a rendered enemy.
   * 'hit' / 'head' / 'kill': server- (or offline-) confirmed; kill = bright red flash.
   */
  hitmarker(kind: HitKind): void {
    if (kind === 'predict' && this.hitT > 0 && this.hitKind !== 'predict') return; // never dim a confirm
    this.hitKind = kind;
    this.hitDur = kind === 'kill' ? 0.45 : kind === 'predict' ? 0.15 : 0.25;
    this.hitT = this.hitDur;
    this.hitEl.className = kind;
  }

  get lastHitmarker(): HitKind | null { return this.hitT > 0 ? this.hitKind : null; }

  /** Sniper scope overlay; the normal crosshair hides while scoped. */
  scope(on: boolean): void {
    if (on === this.scoped) return;
    this.scoped = on;
    this.scopeEl.style.display = on ? 'block' : 'none';
    this.crossEl.style.display = on ? 'none' : '';
  }

  /** Valorant rifle ADS: the crosshair tightens a little. */
  ads(on: boolean): void {
    if (on !== this.crossEl.classList.contains('ads')) this.crossEl.classList.toggle('ads', on);
  }

  /** Top-right gunplay preset badge (CS:GO / VALO). */
  badge(text: string): void {
    this.set($('presetBadge'), text);
  }

  /** Slot strip: 1 RIFLE · 2 DEAGLE / PISTOL · 3 KNIFE · 4 F×2 S×1 H×1 (held one lit) · 5 AWP. */
  slots(current: WeaponId, inv: Inventory): void {
    const html = SLOT_KEYS.map((group, i) => {
      let txt: string, owned: boolean;
      if (isGrenade(group[0])) {
        txt = GRENADES.map((g) => `<i class="${g === current ? 'on' : inv.count(g) ? '' : 'out'}">${NADE_TAG[g]}×${inv.count(g)}</i>`).join(' ');
        owned = GRENADES.some((g) => inv.count(g) > 0);
      } else {
        const id = group.find((w) => w === current) ?? group.find((w) => inv.owns(w)) ?? group[group.length - 1];
        txt = LABEL[id] ?? id;
        owned = inv.owns(id);
      }
      const cls = (group.includes(current) ? 'on' : '') + (!owned ? ' empty' : '');
      return `<span class="${cls}"><b>${i + 1}</b>${txt}</span>`;
    }).join('');
    this.set(this.slotsEl, html);
  }

  log(text: string, cls = ''): void {
    this.logLines.unshift({ text, cls, t: 4 });
    this.logLines.length = Math.min(this.logLines.length, 6);
    this.renderLog();
  }

  weapon(name: string, ammo: { text: string; low: boolean }, reload: number | null): void {
    this.set(this.weaponEl, name);
    this.set(this.ammoEl, ammo.text);
    this.ammoEl.classList.toggle('low', ammo.low);
    this.reloadBar.style.visibility = reload === null ? 'hidden' : 'visible';
    if (reload !== null) this.reloadFill.style.width = (reload * 100).toFixed(1) + '%';
  }

  stats(kills: number, shots: number, hits: number, heads: number): void {
    const acc = shots ? Math.round((hits / shots) * 100) : 0;
    const hs = hits ? Math.round((heads / hits) * 100) : 0;
    this.statsText(`KILLS ${kills} · ACC ${acc}% · HS ${hs}%`);
  }

  statsText(text: string): void {
    this.set(this.statsEl, text);
  }

  /** Per-frame: hitmarker fade, log expiry, perf readout. */
  frame(dt: number, speed: number, net: string): void {
    if (this.hitT > 0) {
      this.hitT = Math.max(0, this.hitT - dt);
      this.hitEl.style.opacity = String(this.hitT / this.hitDur);
    }
    let expired = false;
    for (const l of this.logLines) if ((l.t -= dt) <= 0) expired = true;
    if (expired) {
      this.logLines = this.logLines.filter((l) => l.t > 0);
      this.renderLog();
    }
    this.frames++;
    this.fpsTime += dt;
    this.worstFrame = Math.max(this.worstFrame, dt);
    if (this.fpsTime >= 0.5) {
      const fps = Math.round(this.frames / this.fpsTime);
      const worst = (this.worstFrame * 1000).toFixed(1);
      this.set(this.perfEl, `${fps} FPS · worst ${worst} ms · ${(speed * 39.37).toFixed(0)} u/s · ${net}`);
      this.frames = 0;
      this.fpsTime = 0;
      this.worstFrame = 0;
    }
  }

  private renderLog(): void {
    this.logEl.innerHTML = this.logLines.map((l) => `<div class="${l.cls}">${l.text}</div>`).join('');
  }

  private set(el: HTMLElement, html: string): void {
    if (this.cache.get(el) === html) return;
    this.cache.set(el, html);
    el.innerHTML = html;
  }
}
