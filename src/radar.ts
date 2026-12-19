/**
 * 2D radar (168 × 168 canvas, top-left) + the local callout underneath.
 *
 * The map's static boxes are baked ONCE per map onto an offscreen canvas (walls, low cover,
 * raised floor, glass, bomb-site outlines); each frame is one rotated blit plus a few dots
 * (~0.1 ms). The view turns with the player: forward is always up.
 *
 * Strictly fair: the radar only shows what you could know. Teammates always; enemies only
 * while they are in your direct line of sight or for 1.2 s after they fire; the planted C4
 * to everyone (blinking); a carried / dropped C4 only to Terrorists, or to a CT who can
 * see the dropped bomb. Carrier identity never reaches CTs at all (server privacy).
 */
import type { MapData, Vec3 } from './mapData';
import type { Team } from './protocol';
import { castRay } from './hitscan';
import { calloutAt } from './maps/callouts';
import { smokeBlocks, type SmokeCloud } from './utilityRules';

export const RADAR_PX = 168;
export const SHOT_REVEAL_MS = 1200;
const VIEW_PPM = 3.4; // pixels per meter on screen (≈ 49 m across)
const BAKE_PPM = 6; // pixels per meter in the baked image
const LOS_EVERY_MS = 100; // line-of-sight checks are cached this long
const EYE = 1.6;

export interface RadarBlip { id: string; p: Vec3; mate: boolean; shotAt: number }
export interface RadarInfo {
  blips: RadarBlip[]; // alive players other than you
  bomb: { p: Vec3; s: 'planted' | 'dropped' | 'carried' } | null;
  side: 'T' | 'CT' | null; // Defusal side (C4 rules), null otherwise
  team: Team | null; // your team (dot colors), null in FFA / offline
}

/** Pure visibility rules (also used by tests). `los(p)` = clear line of sight from your eye. */
export function visibleBlips(info: RadarInfo, now: number, los: (id: string, p: Vec3) => boolean): RadarBlip[] {
  return info.blips.filter((b) => b.mate || now - b.shotAt <= SHOT_REVEAL_MS || los(b.id, b.p));
}

export function bombVisible(info: RadarInfo, los: (id: string, p: Vec3) => boolean): boolean {
  const b = info.bomb;
  if (!b) return false;
  if (b.s === 'planted' || info.side === 'T') return true;
  return b.s === 'dropped' && los('c4', b.p);
}

/** Clear line of sight between two eye-level points (one AABB ray). */
/** Radar line of sight: no wall and no live smoke in the way. */
export function radarLos(from: Vec3, to: Vec3, boxes: MapData['boxes'], smokes: readonly SmokeCloud[], now: number): boolean {
  return !smokeBlocks(from, to, smokes, now) && clearLine(from, to, boxes);
}

export function clearLine(from: Vec3, to: Vec3, boxes: MapData['boxes']): boolean {
  const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-3) return true;
  return !castRay(from, [d[0] / len, d[1] / len, d[2] / len], len, boxes, []);
}

const COLOR: Record<Team, string> = { red: '#ff9a3c', blue: '#4fa3ff' };

export class Radar {
  private readonly wrap = document.createElement('div');
  private readonly canvas = document.createElement('canvas');
  private readonly label = document.createElement('div');
  private readonly ctx: CanvasRenderingContext2D;
  private baked: HTMLCanvasElement | null = null;
  private bakedMap: MapData | null = null;
  private shown = true;
  private callout = '';
  private readonly losCache = new Map<string, { at: number; ok: boolean }>();

  constructor(parent: HTMLElement) {
    this.wrap.className = 'radar';
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = this.canvas.height = Math.round(RADAR_PX * dpr);
    this.canvas.style.width = this.canvas.style.height = `${RADAR_PX}px`;
    this.label.className = 'radarCallout';
    this.wrap.append(this.canvas, this.label);
    parent.append(this.wrap);
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.scale(dpr, dpr);
  }

  setVisible(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.wrap.style.display = on ? '' : 'none';
  }

  frame(now: number, me: Vec3, yaw: number, map: MapData, info: RadarInfo | null, smokes: readonly SmokeCloud[] = []): void {
    if (!this.shown) return;
    if (map !== this.bakedMap) this.bake(map);
    const name = calloutAt(map.id, me);
    if (name !== this.callout) this.label.textContent = this.callout = name;

    const g = this.ctx, half = RADAR_PX / 2;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const toScreen = (p: Vec3): [number, number] => {
      const dx = (p[0] - me[0]) * VIEW_PPM, dy = (p[2] - me[2]) * VIEW_PPM;
      return [half + dx * cos - dy * sin, half + dx * sin + dy * cos];
    };
    g.clearRect(0, 0, RADAR_PX, RADAR_PX);
    g.save();
    g.translate(half, half);
    g.rotate(yaw);
    const k = VIEW_PPM / BAKE_PPM;
    g.drawImage(this.baked!, (-map.halfExtents.x - me[0]) * VIEW_PPM, (-map.halfExtents.z - me[2]) * VIEW_PPM,
      this.baked!.width * k, this.baked!.height * k);
    g.restore();

    // View cone + local arrow (fixed: forward is up).
    const cone = g.createRadialGradient(half, half, 4, half, half, 70);
    cone.addColorStop(0, 'rgba(255,255,255,0.16)');
    cone.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = cone;
    g.beginPath(); g.moveTo(half, half); g.arc(half, half, 70, -Math.PI / 2 - 0.7, -Math.PI / 2 + 0.7); g.closePath(); g.fill();

    if (info) {
      const eye: Vec3 = [me[0], me[1] + EYE, me[2]];
      const los = (id: string, p: Vec3) => {
        const c = this.losCache.get(id);
        if (c && now - c.at < LOS_EVERY_MS) return c.ok;
        const ok = radarLos(eye, [p[0], p[1] + (id === 'c4' ? 0.2 : 1.2), p[2]], map.boxes, smokes, now);
        this.losCache.set(id, { at: now, ok });
        return ok;
      };
      if (bombVisible(info, los)) {
        const b = info.bomb!;
        if (b.s !== 'planted' || now % 700 < 420) this.dot(clampEdge(toScreen(b.p)), 4.5, '#ff3b30', '#fff');
      }
      for (const b of visibleBlips(info, now, los)) {
        const s = toScreen(b.p);
        if (b.mate) this.dot(clampEdge(s), 3.6, info.team ? COLOR[info.team] : '#4fa3ff', 'rgba(0,0,0,0.6)');
        else if (inside(s)) this.dot(s, 3.8, '#ff4646', '#ffffff');
      }
    }
    g.fillStyle = '#ffffff';
    g.strokeStyle = 'rgba(0,0,0,0.7)';
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(half, half - 7); g.lineTo(half + 5, half + 5); g.lineTo(half, half + 2.5); g.lineTo(half - 5, half + 5); g.closePath();
    g.stroke(); g.fill();
  }

  private dot([x, y]: [number, number], r: number, fill: string, ring: string): void {
    const g = this.ctx;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = fill; g.fill();
    g.lineWidth = 1.2; g.strokeStyle = ring; g.stroke();
  }

  /** Static layer, drawn once per map. */
  private bake(map: MapData): void {
    this.bakedMap = map;
    this.losCache.clear();
    this.baked = drawMapLayer(this.baked ?? document.createElement('canvas'), map, BAKE_PPM, true);
  }
}

/** Top-down map layer (+Z down): floor, sites, walls / cover / steps. Shared with the Guide blueprints. */
export function drawMapLayer(c: HTMLCanvasElement, map: MapData, ppm: number, siteLetters: boolean): HTMLCanvasElement {
  const { x: hx, z: hz } = map.halfExtents;
  c.width = Math.ceil(hx * 2 * ppm);
  c.height = Math.ceil(hz * 2 * ppm);
  const g = c.getContext('2d')!;
  const rect = (min: Vec3, max: Vec3) =>
    [(min[0] + hx) * ppm, (min[2] + hz) * ppm, (max[0] - min[0]) * ppm, (max[2] - min[2]) * ppm] as const;
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = 'rgba(150,165,185,0.16)'; // walkable floor
  g.fillRect(0, 0, c.width, c.height);
  for (const z of [map.bombSites.A, map.bombSites.B]) {
    g.fillStyle = 'rgba(255,80,60,0.18)';
    g.fillRect(...rect(z.min, z.max));
  }
  for (const b of map.boxes) {
    const top = b.max[1];
    if (top <= 0.05 || b.min[1] >= 2.4) continue; // floor slab, ceilings and roofs
    g.fillStyle = b.mat === 'glass' ? 'rgba(150,215,255,0.55)'
      : top <= 0.95 ? 'rgba(170,180,195,0.22)' // raised floor / steps
        : top < 1.9 ? 'rgba(120,135,155,0.75)' // low cover (crouch peeks)
          : 'rgba(205,214,226,0.9)'; // walls
    g.fillRect(...rect(b.min, b.max));
  }
  g.font = `bold ${3 * ppm}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const [name, z] of [['A', map.bombSites.A], ['B', map.bombSites.B]] as const) {
    const [x, y, w, h] = rect(z.min, z.max);
    g.setLineDash([ppm, ppm * 0.7]);
    g.lineWidth = 2;
    g.strokeStyle = 'rgba(255,95,75,0.95)';
    g.strokeRect(x, y, w, h);
    g.fillStyle = 'rgba(255,120,100,0.95)';
    if (siteLetters) g.fillText(name, x + w / 2, y + h / 2);
  }
  g.setLineDash([]);
  return c;
}

const inside = ([x, y]: [number, number]) => x >= 0 && y >= 0 && x <= RADAR_PX && y <= RADAR_PX;
const clampEdge = ([x, y]: [number, number]): [number, number] =>
  [Math.max(5, Math.min(RADAR_PX - 5, x)), Math.max(5, Math.min(RADAR_PX - 5, y))];
