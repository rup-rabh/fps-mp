/**
 * Office props shared by box-built office maps (ODC 2): chairs, pillars, frosted-glass rooms,
 * bench workstations and the LED drop ceiling. Each helper pushes solid boxes into `S` and
 * visual-only boxes into `D` (collision stays minimal: desks are one invisible 'clip' volume).
 */
import type { MapBox, MatId } from '../mapData';
import { box } from './boxKit';

export type Six = [number, number, number, number, number, number];

export class Builder {
  readonly solids: MapBox[] = [];
  readonly decor: MapBox[] = [];
  S = (c: Six, mat: MatId): void => { this.solids.push(box(...c, mat)); };
  D = (c: Six, mat: MatId): void => { this.decor.push(box(...c, mat)); };

  /** Black office chair (decor). The backrest sits on the +X side when bx = 1, -X when -1, ±Z via bz. */
  chair(x: number, z: number, bx: number, bz: number): void {
    const { D } = this;
    D([x - 0.25, 0.44, z - 0.25, x + 0.25, 0.52, z + 0.25], 'chair');
    if (bx) D([x + bx * 0.25, 0.55, z - 0.23, x + bx * 0.32, 1.1, z + 0.23], 'chair');
    else D([x - 0.23, 0.55, z + bz * 0.25, x + 0.23, 1.1, z + bz * 0.32], 'chair');
    D([x - 0.03, 0.1, z - 0.03, x + 0.03, 0.44, z + 0.03], 'chair');
    D([x - 0.3, 0.04, z - 0.04, x + 0.3, 0.1, z + 0.04], 'chair');
    D([x - 0.04, 0.04, z - 0.3, x + 0.04, 0.1, z + 0.3], 'chair');
  }

  /** White square structural pillar, floor to ceiling, with the wider capital of the real floor. */
  pillar(x: number, z: number, size: number, h: number): void {
    const r = size / 2;
    this.S([x - r, 0, z - r, x + r, h, z + r], 'pillar');
    this.D([x - r - 0.25, h - 0.4, z - r - 0.25, x + r + 0.25, h, z + r + 0.25], 'pillar');
  }

  /** Low divider wing (crouch cover) with a white cap: along X when `alongX`, else along Z. */
  lowWall(x: number, z: number, len: number, alongX: boolean, h = 1.15): void {
    const [hx, hz] = alongX ? [len / 2, 0.07] : [0.07, len / 2];
    this.S([x - hx, 0, z - hz, x + hx, h, z + hz], 'cubicleY');
    this.D([x - hx - 0.01, h, z - hz - 0.01, x + hx + 0.01, h + 0.04, z + hz + 0.01], 'frame');
  }

  /**
   * Open bench workstation pair along X (two desks back to back, 1.15 m privacy divider,
   * monitors and chairs). Footprint: x ± len/2, z ± 0.65. Low cover only.
   */
  bench(x: number, z: number, len: number, deskH = 0.75): void {
    const { S, D } = this, l = len / 2;
    S([x - l, 0, z - 0.65, x + l, deskH, z + 0.65], 'clip');
    S([x - l, 0, z - 0.06, x + l, 1.15, z + 0.06], 'cubicle');
    D([x - l, 1.15, z - 0.075, x + l, 1.19, z + 0.075], 'frame');
    for (const sz of [-1, 1]) {
      D([x - l, deskH - 0.04, z + sz * 0.06, x + l, deskH, z + sz * 0.65], 'desk');
      D([x - l + 0.1, 0, z + sz * 0.1, x - l + 0.6, deskH - 0.04, z + sz * 0.6], 'desk');
      for (let sx = x - l + 0.6; sx < x + l; sx += 1.1) {
        D([sx - 0.25, 0.86, z + sz * 0.1, sx + 0.25, 1.2, z + sz * 0.16], 'monitor');
        this.chair(sx, z + sz * 1.1, 0, sz);
      }
    }
  }

  /**
   * Frosted-glass room: glass walls (0.14 m, `glassH` tall) on the rectangle, a white bulkhead up to
   * the ceiling, white mullions, and doorway gaps given as [side, from, to] along that side.
   * `skip` lists sides that already have an outer wall (no glass there).
   */
  glassRoom(x0: number, z0: number, x1: number, z1: number, glassH: number, ceil: number, doors: ['N' | 'S' | 'E' | 'W', number, number][], skip = ''): void {
    const { S, D } = this, t = 0.07;
    const sides: ['N' | 'S' | 'E' | 'W', number, number, number][] = [['N', z0, x0, x1], ['S', z1, x0, x1], ['W', x0, z0, z1], ['E', x1, z0, z1]];
    for (const [side, at, a0, a1] of sides) {
      if (skip.includes(side)) continue;
      const gaps = doors.filter((d) => d[0] === side).sort((p, q) => p[1] - q[1]);
      let from = a0;
      const runs: [number, number][] = [];
      for (const [, g0, g1] of gaps) { runs.push([from, g0]); from = g1; }
      runs.push([from, a1]);
      const alongX = side === 'N' || side === 'S';
      const seg = (u0: number, u1: number, y0: number, y1: number, mat: MatId) =>
        S(alongX ? [u0, y0, at - t, u1, y1, at + t] : [at - t, y0, u0, at + t, y1, u1], mat);
      for (const [u0, u1] of runs) if (u1 - u0 > 0.01) seg(u0 - (u0 === a0 ? t : 0), u1 + (u1 === a1 ? t : 0), 0, glassH, 'glass');
      seg(a0 - t, a1 + t, glassH, ceil, 'officeWall'); // bulkhead over glass and doorways
      const posts = [a0, a1, ...gaps.flatMap((g) => [g[1], g[2]])];
      for (let u = a0 + 1.2; u < a1 - 0.3; u += 1.2) if (!gaps.some((g) => u > g[1] - 0.1 && u < g[2] + 0.1)) posts.push(u);
      for (const u of posts) {
        const c: Six = alongX ? [u - 0.05, 0, at - t - 0.02, u + 0.05, glassH, at + t + 0.02] : [at - t - 0.02, 0, u - 0.05, at + t + 0.02, glassH, u + 0.05];
        D(c, 'frame');
      }
    }
  }

  /** Drop-ceiling detail: grey acoustic bands along X at `bands`, flat LED panels on a grid elsewhere. */
  ceiling(hx: number, hz: number, h: number, bands: number[], pitch = 2.4): void {
    for (const z of bands) this.D([-hx, h - 0.012, z - 0.6, hx, h, z + 0.6], 'ceilingBand');
    for (let x = -hx + pitch / 2; x < hx; x += pitch) {
      for (let z = -hz + pitch / 2; z < hz; z += pitch) {
        if (!bands.some((b) => Math.abs(z - b) < 1.1)) this.D([x - 0.3, h - 0.02, z - 0.3, x + 0.3, h, z + 0.3], 'led');
      }
    }
  }

  /** Dark double door (decor) centred at x on a wall face at z (the wall is on the -inward side). */
  doubleDoor(x: number, zFace: number, inward: number): void {
    const zIn = zFace + inward * 0.03, w = 1.25;
    for (const leaf of [-1, 1]) this.D([x + leaf * 0.015, 0, zFace, x + leaf * (w + 0.015), 2.4, zIn], 'door');
    this.D([x - w - 0.15, 2.4, zFace, x + w + 0.15, 2.55, zIn], 'frame');
    for (const s of [-1, 1]) this.D([x + s * (w + 0.015), 0, zFace, x + s * (w + 0.15), 2.4, zIn], 'frame');
  }
}
