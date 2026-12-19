/**
 * ASCII grid → map geometry. Each character's TileDef says what the tile is
 * (solid block, raised floor, roof, spawn / site marker). Identical neighbouring
 * tiles are merged greedily (run right, then grow down) into large AABBs, so a
 * 25×20 grid becomes a few dozen boxes. Spawns, buy zones, bomb sites, FFA and
 * bot spots are all derived from the grid, so editing the ASCII is enough.
 *
 * Grid → world: column c → +X, centered on 0. Row 0 is the T side (-Z) when
 * `tSideTop`, otherwise the bottom row is (the T side is always -Z).
 */
import type { BotSpawn, MapBox, MatId, SpawnPoint, Vec3, Zone } from '../mapData';

export type Marker = 'T' | 'CT' | 'A' | 'B';

export interface TileDef {
  solid?: { h: number; mat: MatId }; // block from the tile's floor up to h (absolute)
  floor?: number; // walkable floor height (stairs, platforms; negative = sunken trench / underpass); 0 = ground
  floorMat?: MatId;
  roof?: { y: number; mat: MatId }; // slab over the tile (tunnels)
  marker?: Marker;
}

export interface GridSpec {
  rows: string[];
  tile: number; // meters per tile
  legend: Record<string, TileDef>;
  tSideTop: boolean;
  groundMat: MatId;
}

type Cell = [col: number, row: number];

export class Grid {
  readonly cols: number;
  readonly rowsN: number;
  readonly hx: number;
  readonly hz: number;

  constructor(readonly spec: GridSpec) {
    this.rowsN = spec.rows.length;
    this.cols = spec.rows[0].length;
    for (const [i, r] of spec.rows.entries()) {
      if (r.length !== this.cols) throw new Error(`grid row ${i} has ${r.length} columns, expected ${this.cols}`);
      for (const ch of r) if (!(ch in spec.legend)) throw new Error(`grid row ${i}: unknown tile '${ch}'`);
    }
    this.hx = (this.cols * spec.tile) / 2;
    this.hz = (this.rowsN * spec.tile) / 2;
  }

  def(c: number, r: number): TileDef {
    return this.spec.legend[this.spec.rows[r][c]];
  }

  floorAt(c: number, r: number): number {
    return this.def(c, r).floor ?? 0;
  }

  walkable(c: number, r: number): boolean {
    return c >= 0 && r >= 0 && c < this.cols && r < this.rowsN && !this.def(c, r).solid;
  }

  /** World-space min corner (x, z) of a tile. */
  corner(c: number, r: number): [number, number] {
    const t = this.spec.tile;
    const row = this.spec.tSideTop ? r : this.rowsN - 1 - r;
    return [-this.hx + c * t, -this.hz + row * t];
  }

  center(c: number, r: number): Vec3 {
    const [x, z] = this.corner(c, r);
    return [x + this.spec.tile / 2, this.floorAt(c, r), z + this.spec.tile / 2];
  }

  /** Solid geometry: ground slab (stepped down under sunken tiles) + merged raised floors, blocks and roofs. */
  boxes(): MapBox[] {
    const sunken = Object.values(this.spec.legend).some((d) => (d.floor ?? 0) < 0);
    const out: MapBox[] = sunken ? this.merge((d) => ({ y0: -4, y1: Math.min(d.floor ?? 0, 0), mat: this.spec.groundMat }))
      : [{ min: [-this.hx, -1, -this.hz], max: [this.hx, 0, this.hz], mat: this.spec.groundMat }];
    out.push(...this.merge((d) => (d.floor && d.floor > 0 ? { y0: 0, y1: d.floor, mat: d.floorMat ?? 'floor' } : null)));
    out.push(...this.merge((d) => (d.solid ? { y0: d.floor ?? 0, y1: d.solid.h, mat: d.solid.mat } : null)));
    out.push(...this.merge((d) => (d.roof ? { y0: d.roof.y, y1: d.roof.y + 0.4, mat: d.roof.mat } : null)));
    return out;
  }

  /** Greedy rectangle merge of tiles with the same layer signature. */
  merge(layer: (d: TileDef) => { y0: number; y1: number; mat: MatId } | null): MapBox[] {
    const key = (c: number, r: number) => {
      const l = layer(this.def(c, r));
      return l ? `${l.mat}|${l.y0}|${l.y1}` : '';
    };
    const used = new Set<number>();
    const out: MapBox[] = [];
    for (let r = 0; r < this.rowsN; r++) {
      for (let c = 0; c < this.cols; c++) {
        const k = key(c, r);
        if (!k || used.has(r * this.cols + c)) continue;
        let w = 1;
        while (c + w < this.cols && !used.has(r * this.cols + c + w) && key(c + w, r) === k) w++;
        let h = 1;
        const rowFits = (rr: number) => {
          for (let i = 0; i < w; i++) if (used.has(rr * this.cols + c + i) || key(c + i, rr) !== k) return false;
          return true;
        };
        while (r + h < this.rowsN && rowFits(r + h)) h++;
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) used.add((r + j) * this.cols + c + i);
        out.push(this.rect(c, r, w, h, layer(this.def(c, r))!));
      }
    }
    return out;
  }

  private rect(c: number, r: number, w: number, h: number, l: { y0: number; y1: number; mat: MatId }): MapBox {
    const a = this.corner(c, r), b = this.corner(c + w - 1, r + h - 1);
    const t = this.spec.tile;
    return {
      min: [Math.min(a[0], b[0]), l.y0, Math.min(a[1], b[1])],
      max: [Math.max(a[0], b[0]) + t, l.y1, Math.max(a[1], b[1]) + t], mat: l.mat,
    };
  }

  cells(marker: Marker): Cell[] {
    const out: Cell[] = [];
    for (let r = 0; r < this.rowsN; r++) for (let c = 0; c < this.cols; c++) if (this.def(c, r).marker === marker) out.push([c, r]);
    return out;
  }

  /** Bounding box of a marker's tiles, grown up to `grow` tiles per side over open, level floor. */
  zone(marker: Marker, grow: number): Zone {
    const cs = this.cells(marker);
    if (!cs.length) throw new Error(`grid has no '${marker}' tiles`);
    let c0 = Math.min(...cs.map((c) => c[0])), c1 = Math.max(...cs.map((c) => c[0]));
    let r0 = Math.min(...cs.map((c) => c[1])), r1 = Math.max(...cs.map((c) => c[1]));
    const y = this.floorAt(cs[0][0], cs[0][1]);
    const open = (ca: number, cb: number, ra: number, rb: number) => {
      for (let r = ra; r <= rb; r++) for (let c = ca; c <= cb; c++) if (!this.walkable(c, r) || this.floorAt(c, r) !== y) return false;
      return true;
    };
    for (let k = 0; k < grow; k++) {
      if (open(c0 - 1, c0 - 1, r0, r1)) c0--;
      if (open(c1 + 1, c1 + 1, r0, r1)) c1++;
      if (open(c0, c1, r0 - 1, r0 - 1)) r0--;
      if (open(c0, c1, r1 + 1, r1 + 1)) r1++;
    }
    const a = this.corner(c0, r0), b = this.corner(c1, r1), t = this.spec.tile;
    return {
      min: [Math.min(a[0], b[0]), y - 0.5, Math.min(a[1], b[1])],
      max: [Math.max(a[0], b[0]) + t, y + 3, Math.max(a[1], b[1]) + t],
    };
  }

  /** `count` spawns: the marker's tiles first, then nearest open level tiles (BFS), facing `look`. */
  spawns(marker: Marker, count: number, look: Vec3): SpawnPoint[] {
    const seen = new Set<string>();
    const queue: Cell[] = [...this.cells(marker)];
    const y = this.floorAt(queue[0][0], queue[0][1]);
    const picked: Cell[] = [];
    for (const c of queue) seen.add(c.join());
    while (queue.length && picked.length < count) {
      const [c, r] = queue.shift()!;
      picked.push([c, r]);
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n: Cell = [c + dc, r + dr];
        if (seen.has(n.join()) || !this.walkable(n[0], n[1]) || this.floorAt(n[0], n[1]) !== y) continue;
        seen.add(n.join());
        queue.push(n);
      }
    }
    return picked.map(([c, r]) => this.spawnAt(c, r, look));
  }

  /** Open tiles (all 8 neighbours open and level), spread out by farthest-point sampling. */
  spread(count: number, look: Vec3): SpawnPoint[] {
    const cand: Cell[] = [];
    for (let r = 1; r < this.rowsN - 1; r++) {
      for (let c = 1; c < this.cols - 1; c++) {
        const y = this.floorAt(c, r);
        let ok = this.walkable(c, r) && !this.def(c, r).roof;
        for (let dr = -1; dr <= 1 && ok; dr++) for (let dc = -1; dc <= 1 && ok; dc++) ok = this.walkable(c + dc, r + dr) && this.floorAt(c + dc, r + dr) === y;
        if (ok) cand.push([c, r]);
      }
    }
    const pts = cand.map(([c, r]) => this.center(c, r));
    const chosen: number[] = [];
    const d2 = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2;
    let next = pts.reduce((best, p, i) => (d2(p, [0, 0, 0]) < d2(pts[best], [0, 0, 0]) ? i : best), 0);
    while (chosen.length < Math.min(count, pts.length)) {
      chosen.push(next);
      let far = -1;
      pts.forEach((p, i) => {
        const near = Math.min(...chosen.map((j) => d2(p, pts[j])));
        if (near > far) { far = near; next = i; }
      });
    }
    return chosen.map((i) => this.spawnAt(cand[i][0], cand[i][1], look));
  }

  private spawnAt(c: number, r: number, look: Vec3): SpawnPoint {
    const p = this.center(c, r);
    return { pos: p, yaw: Math.atan2(-(look[0] - p[0]), -(look[2] - p[2])) };
  }
}

/** Stationary practice targets on the first spread spots (offline bots). */
export function botsFrom(spots: SpawnPoint[], n: number): BotSpawn[] {
  return spots.slice(0, n).map((s, i) => ({
    pos: s.pos, strafeAxis: i % 2 ? 'x' : null, strafeRange: i % 2 ? 1.2 : 0, strafeSpeed: 3,
  }));
}
