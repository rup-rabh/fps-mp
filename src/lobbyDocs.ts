/**
 * Guide modal (lobby + ESC menu), client-only, built on first open:
 *   Armory       8 weapon cards: design notes, exact stats, SVG recoil pattern (CS:GO / Valorant), tips
 *   How to Play  controls, Defusal economy, presets
 *   Maps         every map as a top-down blueprint from its collision boxes: callouts, sites, spawns
 *   Crosshair    colour / length / thickness / gap / dot, live preview, saved locally, applied to the HUD
 * Nothing here runs per frame; closed, it is a hidden div.
 */
import { ARMORY_ORDER, HOW_TO_PLAY, armoryCards, recoilSvg } from './armoryData';
import { DEFAULT_CROSSHAIR, LIMITS, applyCrosshair, loadCrosshair, saveCrosshair, type CrosshairConfig } from './crosshairConfig';
import { MAPS, MAP_IDS } from './maps';
import { CALLOUTS } from './maps/callouts';
import { drawMapLayer } from './radar';
import { WEAPONS } from './weaponDefs';
import type { GunplayPreset } from './presets';
import type { MapData, MapId } from './mapData';

type Tab = 'armory' | 'howto' | 'maps' | 'crosshair';
const TABS: [Tab, string][] = [['armory', 'ARMORY'], ['howto', 'HOW TO PLAY'], ['maps', 'CALLOUT MAPS'], ['crosshair', 'CROSSHAIR']];
const BP_PPM = 9; // blueprint pixels per metre (before CSS scaling)

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

export class LobbyDocs {
  private root: HTMLDivElement | null = null;
  private body!: HTMLDivElement;
  private tab: Tab = 'armory';
  private preset: GunplayPreset = 'csgo';
  private mapId: MapId = MAP_IDS[MAP_IDS.length - 1];
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Escape' || !this.isOpen) return;
    e.preventDefault();
    e.stopPropagation();
    this.close();
  };

  constructor() {
    applyCrosshair(loadCrosshair()); // the HUD crosshair, from the saved settings
  }

  get isOpen(): boolean { return !!this.root && this.root.style.display !== 'none'; }

  open(tab: Tab = this.tab): void {
    if (!this.root) this.build();
    this.root!.style.display = 'flex';
    window.addEventListener('keydown', this.onKey, true);
    this.show(tab);
  }

  close(): void {
    if (this.root) this.root.style.display = 'none';
    window.removeEventListener('keydown', this.onKey, true);
  }

  private build(): void {
    const root = h('div');
    root.id = 'guide';
    const panel = h('div', 'gPanel');
    const head = h('div', 'gHead', '<b>FIELD GUIDE</b>');
    for (const [id, label] of TABS) {
      const b = h('button', 'gTab', label);
      b.dataset.tab = id;
      b.addEventListener('click', () => this.show(id));
      head.append(b);
    }
    const x = h('button', 'gClose', '✕');
    x.title = 'Close (Esc)';
    x.addEventListener('click', () => this.close());
    head.append(x);
    this.body = h('div', 'gBody');
    panel.append(head, this.body);
    root.append(panel);
    root.addEventListener('mousedown', (e) => { if (e.target === root) this.close(); });
    document.body.append(root);
    this.root = root;
  }

  private show(tab: Tab): void {
    this.tab = tab;
    for (const b of this.root!.querySelectorAll<HTMLButtonElement>('.gTab')) b.classList.toggle('on', b.dataset.tab === tab);
    this.body.replaceChildren();
    this.body.scrollTop = 0;
    if (tab === 'armory') this.armory();
    else if (tab === 'howto') this.body.append(h('div', 'gHow', HOW_TO_PLAY));
    else if (tab === 'maps') this.maps();
    else this.crosshair();
  }

  // ---------- Armory ----------
  private armory(): void {
    const bar = h('div', 'gBar', 'Recoil pattern: ');
    for (const p of ['csgo', 'valorant'] as const) {
      const b = h('button', p === this.preset ? 'on' : '', p === 'csgo' ? 'CS:GO' : 'VALORANT');
      b.addEventListener('click', () => { this.preset = p; this.show('armory'); });
      bar.append(b);
    }
    const grid = h('div', 'gCards');
    for (const c of armoryCards()) {
      const card = h('div', 'gCard');
      const rows = c.stats.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
      card.innerHTML = `<div class="gName">${WEAPONS[c.id].name} <small>${c.role}</small></div>
        <div class="gRow"><table class="gStats">${rows}</table>${recoilSvg(c.id, this.preset)}</div>
        <p class="gLore">${c.lore}</p><ul class="gTips">${c.tips.map((t) => `<li>${t}</li>`).join('')}</ul>`;
      grid.append(card);
    }
    this.body.append(bar, grid, h('p', 'gNote', `${ARMORY_ORDER.length} items · numbers are read from the live weapon table.`));
  }

  // ---------- Maps ----------
  private maps(): void {
    const bar = h('div', 'gBar');
    for (const id of MAP_IDS) {
      const b = h('button', id === this.mapId ? 'on' : '', MAPS[id].name);
      b.addEventListener('click', () => { this.mapId = id; this.show('maps'); });
      bar.append(b);
    }
    const map = MAPS[this.mapId];
    const legend = h('div', 'gLegend', '<i class="t"></i>T spawn <i class="ct"></i>CT spawn <i class="s"></i>bomb site '
      + '<i class="w"></i>wall <i class="c"></i>low cover · north (CT side) is up');
    this.body.append(bar, blueprint(map), legend);
  }

  // ---------- Crosshair ----------
  private crosshair(): void {
    let cfg = loadCrosshair();
    const preview = h('div', 'gXPrev');
    const mark = h('div', 'xhair', '<i class="l"></i><i class="r"></i><i class="t"></i><i class="b"></i><i class="d"></i>');
    preview.append(mark);
    const form = h('div', 'gXForm');
    const set = (patch: Partial<CrosshairConfig>) => { cfg = saveCrosshair({ ...cfg, ...patch }); applyCrosshair(cfg, mark); };
    const color = h('input');
    color.type = 'color';
    color.value = cfg.color;
    color.addEventListener('input', () => set({ color: color.value }));
    form.append(label('Colour', color));
    for (const key of ['length', 'thickness', 'gap'] as const) {
      const r = h('input');
      r.type = 'range';
      [r.min, r.max] = LIMITS[key].map(String);
      r.value = String(cfg[key]);
      const val = h('span', 'gVal', `${cfg[key]} px`);
      r.addEventListener('input', () => { set({ [key]: Number(r.value) }); val.textContent = `${r.value} px`; });
      form.append(label(key[0].toUpperCase() + key.slice(1), r, val));
    }
    const dot = h('input');
    dot.type = 'checkbox';
    dot.checked = cfg.dot;
    dot.addEventListener('change', () => set({ dot: dot.checked }));
    form.append(label('Centre dot', dot));
    const reset = h('button', '', 'RESET TO DEFAULT');
    reset.addEventListener('click', () => { saveCrosshair({ ...DEFAULT_CROSSHAIR }); this.show('crosshair'); });
    form.append(reset, h('p', 'gNote', 'Saved in this browser and applied to the in-game crosshair at once.'));
    applyCrosshair(cfg, mark);
    this.body.append(h('div', 'gXWrap'));
    this.body.lastElementChild!.append(preview, form);
  }
}

function label(text: string, ...els: HTMLElement[]): HTMLLabelElement {
  const l = h('label', 'gField', `<span>${text}</span>`);
  l.append(...els);
  return l;
}

/** Map blueprint: the radar's box layer flipped so +Z (north, CT side) is up, plus callouts and spawns. */
export function blueprint(map: MapData): HTMLCanvasElement {
  const layer = drawMapLayer(document.createElement('canvas'), map, BP_PPM, false);
  const c = document.createElement('canvas');
  c.className = 'gBlueprint';
  c.width = layer.width;
  c.height = layer.height;
  const g = c.getContext('2d')!;
  g.fillStyle = '#131820';
  g.fillRect(0, 0, c.width, c.height);
  g.save();
  g.translate(0, c.height);
  g.scale(1, -1);
  g.drawImage(layer, 0, 0);
  g.restore();
  const { x: hx, z: hz } = map.halfExtents;
  const px = (x: number, z: number): [number, number] => [(x + hx) * BP_PPM, (hz - z) * BP_PPM];
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `600 ${Math.round(BP_PPM * 1.05)}px system-ui, sans-serif`;
  const named = new Set<string>(); // one label per name (the largest zone wins)
  const zones = [...CALLOUTS[map.id]].sort((a, b) => (b.maxX - b.minX) * (b.maxZ - b.minZ) - (a.maxX - a.minX) * (a.maxZ - a.minZ));
  for (const co of zones) {
    if (named.has(co.name)) continue;
    named.add(co.name);
    const [x, y] = px((co.minX + co.maxX) / 2, (co.minZ + co.maxZ) / 2);
    const name = co.name;
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(10,12,16,0.85)';
    g.strokeText(name, x, y);
    g.fillStyle = '#e8edf5';
    g.fillText(name, x, y);
  }
  for (const [list, fill] of [[map.tSpawns, '#ffa54a'], [map.ctSpawns, '#7fb2ff']] as const) {
    for (const s of list) {
      const [x, y] = px(s.pos[0], s.pos[2]);
      g.fillStyle = fill;
      g.beginPath();
      g.arc(x, y, BP_PPM * 0.45, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.font = `900 ${BP_PPM * 3}px system-ui, sans-serif`;
  for (const [name, z] of [['A', map.bombSites.A], ['B', map.bombSites.B]] as const) {
    const [x, y] = px(z.max[0] - 1.6, z.max[2] - 1.6);
    g.fillStyle = 'rgba(255,110,90,0.95)';
    g.fillText(name, x, y);
  }
  return c;
}
