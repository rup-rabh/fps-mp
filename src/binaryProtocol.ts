/**
 * Binary hot path (DataView, little-endian). Everything else stays JSON (protocol.ts).
 *
 *   0x01 client move  13 B: op · x y z Int16 (cm) · yaw pitch Int16 (rad × 10⁴) · flags · weapon slot
 *        flags: bit0 crouch · bit1 scoped/ADS · bit2 moving · bits3–7 life & 31 (drops stale packets after a respawn)
 *   0x02 snapshot     6 B header: op · time Uint32 (ms since the room's epoch) · count
 *                    + 13 B per player: slot · x y z · yaw pitch · flags · hp
 *        flags: bit0 alive · bit1 crouched · bit2 scoped · bit3 moving · bits4–6 weapon slot
 *
 * Delta skipping: SnapshotEncoder leaves out players whose quantized state did not change
 * since the last frame (a dead player is sent once, then left out), with a full keyframe every
 * KEYFRAME_EVERY frames and on demand (join / respawn). SnapshotDecoder holds left-out players
 * at their last state, so every frame still yields the whole room.
 */
import type { Vec3 } from './mapData';

export const OP_MOVE = 0x01;
export const OP_SNAP = 0x02;
export const MOVE_BYTES = 13;
export const SNAP_HEADER = 6;
export const SNAP_ENTRY = 13;
export const KEYFRAME_EVERY = 20; // frames (1 s at 20 Hz)
export const MAX_SLOTS = 16;

export interface MoveFrame {
  p: Vec3;
  yaw: number;
  pitch: number;
  crouch: boolean;
  scoped: boolean;
  moving: boolean;
  weapon: number; // index into SLOTS
  life: number; // only the low 5 bits survive
}

export interface SnapEntry {
  slot: number;
  p: Vec3;
  yaw: number;
  pitch: number;
  alive: boolean;
  crouched: boolean;
  scoped: boolean;
  moving: boolean;
  weapon: number;
  hp: number;
}

const I16 = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v)));
const cm = (v: number) => I16(v * 100);
/** Wrap to (-π, π] first: the client's yaw accumulates past ±π. */
const ang = (r: number) => I16(Math.atan2(Math.sin(r), Math.cos(r)) * 10000);

function view(buf: ArrayBuffer | ArrayBufferView): DataView {
  return buf instanceof ArrayBuffer ? new DataView(buf) : new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function encodeMove(m: MoveFrame): ArrayBuffer {
  const out = new ArrayBuffer(MOVE_BYTES);
  const v = new DataView(out);
  v.setUint8(0, OP_MOVE);
  v.setInt16(1, cm(m.p[0]), true); v.setInt16(3, cm(m.p[1]), true); v.setInt16(5, cm(m.p[2]), true);
  v.setInt16(7, ang(m.yaw), true); v.setInt16(9, ang(m.pitch), true);
  v.setUint8(11, (m.crouch ? 1 : 0) | (m.scoped ? 2 : 0) | (m.moving ? 4 : 0) | ((m.life & 31) << 3));
  v.setUint8(12, m.weapon & 255);
  return out;
}

export function decodeMove(buf: ArrayBuffer | ArrayBufferView): MoveFrame | null {
  const v = view(buf);
  if (v.byteLength !== MOVE_BYTES || v.getUint8(0) !== OP_MOVE) return null;
  const f = v.getUint8(11);
  return {
    p: [v.getInt16(1, true) / 100, v.getInt16(3, true) / 100, v.getInt16(5, true) / 100],
    yaw: v.getInt16(7, true) / 10000, pitch: v.getInt16(9, true) / 10000,
    crouch: (f & 1) !== 0, scoped: (f & 2) !== 0, moving: (f & 4) !== 0, life: f >> 3, weapon: v.getUint8(12),
  };
}

/** Quantized fields of one entry (what the wire carries, so equal keys = nothing to send). */
function quantize(e: SnapEntry): number[] {
  const flags = (e.alive ? 1 : 0) | (e.crouched ? 2 : 0) | (e.scoped ? 4 : 0) | (e.moving ? 8 : 0) | ((e.weapon & 7) << 4);
  return [cm(e.p[0]), cm(e.p[1]), cm(e.p[2]), ang(e.yaw), ang(e.pitch), flags, Math.max(0, Math.min(255, Math.round(e.hp)))];
}

export function encodeSnapshot(time: number, entries: readonly SnapEntry[]): ArrayBuffer {
  const out = new ArrayBuffer(SNAP_HEADER + SNAP_ENTRY * entries.length);
  const v = new DataView(out);
  v.setUint8(0, OP_SNAP);
  v.setUint32(1, Math.max(0, Math.round(time)) >>> 0, true);
  v.setUint8(5, entries.length);
  entries.forEach((e, i) => {
    const o = SNAP_HEADER + i * SNAP_ENTRY;
    const [x, y, z, yaw, pitch, flags, hp] = quantize(e);
    v.setUint8(o, e.slot);
    v.setInt16(o + 1, x, true); v.setInt16(o + 3, y, true); v.setInt16(o + 5, z, true);
    v.setInt16(o + 7, yaw, true); v.setInt16(o + 9, pitch, true);
    v.setUint8(o + 11, flags);
    v.setUint8(o + 12, hp);
  });
  return out;
}

export function decodeSnapshot(buf: ArrayBuffer | ArrayBufferView): { time: number; entries: SnapEntry[] } | null {
  const v = view(buf);
  if (v.byteLength < SNAP_HEADER || v.getUint8(0) !== OP_SNAP) return null;
  const n = v.getUint8(5);
  if (v.byteLength !== SNAP_HEADER + n * SNAP_ENTRY) return null;
  const entries: SnapEntry[] = [];
  for (let i = 0; i < n; i++) {
    const o = SNAP_HEADER + i * SNAP_ENTRY;
    const f = v.getUint8(o + 11);
    entries.push({
      slot: v.getUint8(o),
      p: [v.getInt16(o + 1, true) / 100, v.getInt16(o + 3, true) / 100, v.getInt16(o + 5, true) / 100],
      yaw: v.getInt16(o + 7, true) / 10000, pitch: v.getInt16(o + 9, true) / 10000,
      alive: (f & 1) !== 0, crouched: (f & 2) !== 0, scoped: (f & 4) !== 0, moving: (f & 8) !== 0,
      weapon: (f >> 4) & 7, hp: v.getUint8(o + 12),
    });
  }
  return { time: v.getUint32(1, true), entries };
}

/** Server side: one per room. Remembers what each slot last broadcast. */
export class SnapshotEncoder {
  private readonly last = new Map<number, string>();
  private frames = 0;
  private keyPending = true;

  /** Next frame carries everyone (a player joined or respawned). */
  forceKeyframe(): void {
    this.keyPending = true;
  }

  /** Frame for this tick: changed players only, or everyone on a keyframe. */
  build(time: number, all: readonly SnapEntry[]): { buf: ArrayBuffer; keyframe: boolean; sent: number } {
    const keyframe = this.keyPending || this.frames % KEYFRAME_EVERY === 0;
    this.frames++;
    this.keyPending = false;
    const present = new Set<number>();
    const out: SnapEntry[] = [];
    for (const e of all) {
      present.add(e.slot);
      const key = quantize(e).join();
      if (keyframe || this.last.get(e.slot) !== key) out.push(e);
      this.last.set(e.slot, key);
    }
    for (const s of this.last.keys()) if (!present.has(s)) this.last.delete(s);
    return { buf: encodeSnapshot(time, out), keyframe, sent: out.length };
  }
}

/** Client side: rebuilds the whole room from delta frames (left-out players hold still). */
export class SnapshotDecoder {
  private readonly known = new Map<number, SnapEntry>();

  apply(buf: ArrayBuffer | ArrayBufferView): { time: number; entries: SnapEntry[]; changed: number } | null {
    const f = decodeSnapshot(buf);
    if (!f) return null;
    for (const e of f.entries) this.known.set(e.slot, e);
    return { time: f.time, entries: [...this.known.values()], changed: f.entries.length };
  }

  /** Slot freed (player left): stop holding them. */
  retain(slots: ReadonlySet<number>): void {
    for (const s of this.known.keys()) if (!slots.has(s)) this.known.delete(s);
  }
}
