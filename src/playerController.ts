/**
 * Fixed-timestep (60 Hz) CS-style player controller.
 * Pure math — no Three.js — so the same code can run server-side for
 * authoritative movement / reconciliation later.
 *
 * Collision: separate-axis AABB sweep (X, then Z, then Y) against static
 * map boxes. Touching faces never count as overlap (EPS), which is what
 * lets the player slide along walls and around corners without snagging.
 * Auto step-up: while grounded, a ledge ≤ stepHeight is climbed instead of
 * blocking (stairs); walking down steps snaps to the lower floor.
 */
import type { MapBox, SpawnPoint, Vec3 } from './mapData';
import { DEFAULT_SETTINGS, TAGGING, moveTuning, type MoveTuning } from './presets';
import { LAND_SLOW } from './tuning';

export interface MoveInput {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  walk: boolean;
  crouch: boolean;
  jump: boolean;
}

export const NO_INPUT: MoveInput = {
  forward: false, back: false, left: false, right: false, walk: false, crouch: false, jump: false,
};

export const PLAYER_CFG = {
  radius: 0.4, // half-width of the player's AABB on X/Z
  standHeight: 1.8,
  crouchHeight: 1.2,
  standEye: 1.65,
  crouchEye: 1.05,
  crouchLerp: 14, // eye-height smoothing rate (1/s)
  runSpeed: 6.4,
  walkSpeed: 3.456, // Shift: 0.54 × run, silent (presets.ts WALK_MULT)
  crouchSpeed: 2.2,
  groundAccel: 10,
  airAccel: 2,
  friction: 6,
  stopSpeed: 2.5, // below this speed, friction acts as a constant deceleration
  jumpVelocity: 7, // apex ≈ 1.22 m: clears 1 m cover
  gravity: 20,
  maxFall: 40,
  killY: -30,
  stepHeight: 0.35, // auto step-up: ledges up to this height are walked onto
} as const;

const C = PLAYER_CFG;
const EPS = 1e-5;
type Axis = 0 | 1 | 2;

export class PlayerController {
  readonly pos: Vec3 = [0, 0, 0]; // feet
  readonly prevPos: Vec3 = [0, 0, 0];
  readonly vel: Vec3 = [0, 0, 0];
  yaw = 0;
  pitch = 0;
  onGround = false;
  crouched = false;
  /** Weapon move-speed multiplier (knife 1.0, rifle 0.88, scoped AWP 0.4 …). */
  speedScale = 1;
  /** Preset movement (speeds, accel, friction, gravity); PLAYER_CFG holds the CS:GO defaults. */
  tune: MoveTuning = moveTuning(DEFAULT_SETTINGS);
  /** Seconds of Valorant bullet tagging left (speed capped to TAGGING.speedMult). */
  tagTime = 0;
  eyeHeight: number = C.standEye;
  prevEyeHeight: number = C.standEye;
  private jumpHeld = false;
  private jumped = false; // airborne from a jump (bunny-hop rule on landing)
  private airCap = Infinity; // bunny hop off: air control can't push past the take-off speed
  private spawnPoint: SpawnPoint | null = null;

  constructor(private boxes: readonly MapBox[]) {}

  /** Map change: collide against a different set of static boxes. */
  setBoxes(boxes: readonly MapBox[]): void {
    this.boxes = boxes;
  }

  spawn(s: SpawnPoint): void {
    this.spawnPoint = s;
    for (let i = 0; i < 3; i++) {
      this.pos[i] = this.prevPos[i] = s.pos[i];
      this.vel[i] = 0;
    }
    this.yaw = s.yaw;
    this.pitch = 0;
    this.crouched = false;
    this.tagTime = 0;
    this.eyeHeight = this.prevEyeHeight = C.standEye;
  }

  /** Server position fix (speed guard): move there, keep view and loadout. */
  teleport(p: Vec3): void {
    for (let i = 0; i < 3; i++) {
      this.pos[i] = this.prevPos[i] = p[i];
      this.vel[i] = 0;
    }
  }

  /** Took a hit under tagging rules: slowed for TAGGING.duration. */
  tag(): void {
    this.tagTime = TAGGING.duration;
  }

  get height(): number {
    return this.crouched ? C.crouchHeight : C.standHeight;
  }

  get horizontalSpeed(): number {
    return Math.hypot(this.vel[0], this.vel[2]);
  }

  /** Interpolated eye position for rendering (alpha in [0,1] between ticks). */
  eyePosition(alpha: number): Vec3 {
    const p = this.prevPos, c = this.pos;
    const eye = this.prevEyeHeight + (this.eyeHeight - this.prevEyeHeight) * alpha;
    return [p[0] + (c[0] - p[0]) * alpha, p[1] + (c[1] - p[1]) * alpha + eye, p[2] + (c[2] - p[2]) * alpha];
  }

  fixedUpdate(input: MoveInput, dt: number): void {
    for (let i = 0; i < 3; i++) this.prevPos[i] = this.pos[i];
    this.prevEyeHeight = this.eyeHeight;

    // Crouch: instant hitbox change, smooth camera. Only stand up if there's headroom.
    if (input.crouch) this.crouched = true;
    else if (this.crouched && this.fits(C.standHeight)) this.crouched = false;
    const targetEye = this.crouched ? C.crouchEye : C.standEye;
    this.eyeHeight += (targetEye - this.eyeHeight) * (1 - Math.exp(-C.crouchLerp * dt));

    // Wish direction from WASD relative to yaw (yaw 0 looks down -Z).
    const fwd = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
    const side = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    let wx = -sin * fwd + cos * side;
    let wz = -cos * fwd - sin * side;
    const len = Math.hypot(wx, wz);
    if (len > 0) { wx /= len; wz /= len; }
    const T = this.tune;
    const tagged = this.tagTime > 0;
    if (tagged) this.tagTime -= dt;
    const maxSpeed = (this.crouched ? T.crouchSpeed : input.walk ? T.walkSpeed : T.runSpeed) * this.speedScale * (tagged ? TAGGING.speedMult : 1);
    const wishSpeed = len > 0 ? maxSpeed : 0;

    // Jump on press (not hold) — no auto-bhop.
    if (input.jump && !this.jumpHeld && this.onGround) {
      this.vel[1] = C.jumpVelocity;
      this.onGround = false;
      this.jumped = true;
      this.airCap = Math.max(this.horizontalSpeed, 0.5);
    }
    this.jumpHeld = input.jump;

    if (this.onGround) {
      this.applyFriction(dt);
      this.accelerate(wx, wz, wishSpeed, T.groundAccel, dt);
      const sp = this.horizontalSpeed; // tagged: the slow bites at once
      if (tagged && sp > maxSpeed) { this.vel[0] *= maxSpeed / sp; this.vel[2] *= maxSpeed / sp; }
    } else {
      this.accelerate(wx, wz, T.bhop || !this.jumped ? wishSpeed : Math.min(wishSpeed, this.airCap), T.airAccel, dt);
    }
    this.vel[1] = Math.max(this.vel[1] - C.gravity * T.gravityScale * dt, -C.maxFall);

    const grounded = this.onGround;
    this.onGround = false;
    this.moveAxis(0, this.vel[0] * dt, grounded);
    this.moveAxis(2, this.vel[2] * dt, grounded);
    this.moveAxis(1, this.vel[1] * dt);
    if (grounded && !this.onGround && this.vel[1] <= 0) this.stepDown();
    if (!grounded && this.onGround && this.jumped) { // landed from a jump
      this.jumped = false;
      if (!T.bhop) { this.vel[0] *= LAND_SLOW; this.vel[2] *= LAND_SLOW; } // no bunny hop: every landing costs speed
    }

    if (this.pos[1] < C.killY && this.spawnPoint) this.spawn(this.spawnPoint);
  }

  /** Quake/Source-style friction: exponential at speed, linear near zero. */
  private applyFriction(dt: number): void {
    const speed = this.horizontalSpeed;
    if (speed < 0.05) {
      this.vel[0] = this.vel[2] = 0;
      return;
    }
    const drop = Math.max(speed, this.tune.stopSpeed) * this.tune.friction * dt;
    const scale = Math.max(speed - drop, 0) / speed;
    this.vel[0] *= scale;
    this.vel[2] *= scale;
  }

  /**
   * Source-style acceleration: only adds speed along wishdir up to wishSpeed.
   * Pressing the opposite key adds accel *on top of* friction, which gives the
   * crisp counter-strafe stop.
   */
  private accelerate(wx: number, wz: number, wishSpeed: number, accel: number, dt: number): void {
    if (wishSpeed <= 0) return;
    const current = this.vel[0] * wx + this.vel[2] * wz;
    const add = wishSpeed - current;
    if (add <= 0) return;
    const before = this.horizontalSpeed;
    const a = Math.min(accel * wishSpeed * dt, add);
    this.vel[0] += a * wx;
    this.vel[2] += a * wz;
    // Accel may steer but never push total speed past max(wishSpeed, previous speed):
    // no diagonal wall-hug speed gain, no air-strafe speed gain.
    const after = this.horizontalSpeed;
    const cap = Math.max(wishSpeed, before);
    if (after > cap) {
      this.vel[0] *= cap / after;
      this.vel[2] *= cap / after;
    }
  }

  private moveAxis(axis: Axis, delta: number, canStep = false): void {
    if (delta === 0) return;
    this.pos[axis] += delta;
    const h = this.height;
    if (canStep && this.tryStepUp(h)) return;
    for (const b of this.boxes) {
      if (!this.overlaps(b, h)) continue;
      if (axis === 1) {
        if (delta < 0) {
          this.pos[1] = b.max[1];
          this.onGround = true;
        } else {
          this.pos[1] = b.min[1] - h;
        }
      } else {
        this.pos[axis] = delta > 0 ? b.min[axis] - C.radius : b.max[axis] + C.radius;
      }
      this.vel[axis] = 0;
    }
  }

  /** Blocked sideways by a low ledge: stand on top of it if there's room. Camera rises smoothly. */
  private tryStepUp(h: number): boolean {
    let top = -Infinity;
    for (const b of this.boxes) if (this.overlaps(b, h)) top = Math.max(top, b.max[1]);
    const rise = top - this.pos[1];
    if (!(rise > 0 && rise <= C.stepHeight)) return false; // nothing hit, or a wall / tall ledge
    const y = this.pos[1];
    this.pos[1] = top;
    if (!this.fits(h)) {
      this.pos[1] = y;
      return false;
    }
    this.eyeHeight -= rise; // same eye height in the world this tick; the crouch-lerp eases it back up
    this.onGround = true;
    return true;
  }

  /** Was on the ground and walked off a ledge ≤ stepHeight: snap down onto it (no hop on stairs). */
  private stepDown(): void {
    const y = this.pos[1];
    this.moveAxis(1, -C.stepHeight);
    if (!this.onGround) this.pos[1] = y;
    else this.eyeHeight += y - this.pos[1];
  }

  private overlaps(b: MapBox, h: number): boolean {
    const [x, y, z] = this.pos;
    const r = C.radius;
    return (
      x - r < b.max[0] - EPS && x + r > b.min[0] + EPS &&
      y < b.max[1] - EPS && y + h > b.min[1] + EPS &&
      z - r < b.max[2] - EPS && z + r > b.min[2] + EPS
    );
  }

  private fits(h: number): boolean {
    for (const b of this.boxes) if (this.overlaps(b, h)) return false;
    return true;
  }
}
