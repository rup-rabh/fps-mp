/**
 * Keyboard + raw mouse (Pointer Lock) input. Mouse deltas are accumulated
 * and consumed once per rendered frame — no smoothing, no acceleration.
 */
import type { MoveInput } from './playerController';

const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight',
  'ControlLeft', 'ControlRight', 'KeyC', 'KeyR', 'KeyQ', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Tab', 'KeyE', 'KeyB',
]);

export class Input {
  locked = false;
  /** Chat box open: keys and mouse buttons don't reach the game (mouse look still does). */
  typing = false;
  mouseDown = false;
  rightDown = false;
  onPress: ((code: string) => void) | null = null;
  onLockChange: ((locked: boolean) => void) | null = null;
  private keys = new Set<string>();
  private dx = 0;
  private dy = 0;

  constructor(private readonly target: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (!this.locked || this.typing) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat && !this.keys.has(e.code)) this.onPress?.(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.clear());
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
    });
    addEventListener('mousedown', (e) => {
      if (!this.locked || this.typing) return;
      if (e.button === 0) this.mouseDown = true;
      if (e.button === 2) this.rightDown = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      if (e.button === 2) this.rightDown = false;
    });
    addEventListener('wheel', (e) => {
      if (this.locked && !this.typing && e.deltaY !== 0) this.onPress?.(e.deltaY > 0 ? 'WheelDown' : 'WheelUp');
    }, { passive: true });
    addEventListener('contextmenu', (e) => { if (this.locked) e.preventDefault(); });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.target;
      if (!this.locked) this.clear();
      this.onLockChange?.(this.locked);
    });
  }

  /** Must be called from a user gesture (click). Prefers raw, unaccelerated input. */
  requestLock(): void {
    const el = this.target as HTMLElement & {
      requestPointerLock(opts?: { unadjustedMovement?: boolean }): Promise<void> | void;
    };
    const quiet = (r: Promise<void> | void) => { if (r instanceof Promise) r.catch(() => { /* denied / not focusable */ }); };
    try {
      const p = el.requestPointerLock({ unadjustedMovement: true });
      if (p instanceof Promise) p.catch(() => quiet(el.requestPointerLock())); // unsupported → plain lock
    } catch {
      quiet(el.requestPointerLock());
    }
  }

  clear(): void {
    this.keys.clear();
    this.mouseDown = this.rightDown = false;
    this.dx = this.dy = 0;
  }

  isDown(code: string): boolean {
    return this.keys.has(code);
  }

  consumeMouse(): [number, number] {
    const d: [number, number] = [this.dx, this.dy];
    this.dx = this.dy = 0;
    return d;
  }

  move(): MoveInput {
    const k = this.keys;
    return {
      forward: k.has('KeyW'),
      back: k.has('KeyS'),
      left: k.has('KeyA'),
      right: k.has('KeyD'),
      walk: k.has('ShiftLeft') || k.has('ShiftRight'),
      crouch: k.has('ControlLeft') || k.has('ControlRight') || k.has('KeyC'),
      jump: k.has('Space'),
    };
  }
}
