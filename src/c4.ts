/**
 * The C4 in the world: a small blocky charge with an unlit red LED. Dropped →
 * a soft additive glow box so Ts can find it; planted → the LED blinks with
 * each beep, and the beep tempo speeds up as detonation approaches. No lights.
 */
import * as THREE from 'three';
import type { Vec3 } from './mapData';
import type { Sfx } from './audio';
import { DEFUSAL } from './defusalRules';

const bodyMat = new THREE.MeshLambertMaterial({ color: 0x3b3b2e });
const padMat = new THREE.MeshLambertMaterial({ color: 0x9fd36b });
const ledOn = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
const ledOff = new THREE.MeshBasicMaterial({ color: 0x401010 });
const glowMat = new THREE.MeshBasicMaterial({
  color: 0xffb030, transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending,
});

/** Seconds between beeps for `left` ms of fuse: 1 s at the start → 0.1 s at the end. */
export function beepInterval(leftMs: number): number {
  const k = Math.min(Math.max(leftMs / DEFUSAL.fuseMs, 0), 1);
  return 0.1 + 0.9 * k * k;
}

export class C4Model {
  private readonly group = new THREE.Group();
  private readonly led: THREE.Mesh;
  private readonly glow: THREE.Mesh;
  private nextBeep = 0;
  private blink = 0;
  private t = 0;

  constructor(private readonly scene: THREE.Scene, private readonly sfx: Sfx) {
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      this.group.add(mesh);
      return mesh;
    };
    add(0.42, 0.12, 0.28, 0, 0.06, 0, bodyMat); // charge
    add(0.16, 0.02, 0.12, -0.07, 0.13, 0, padMat); // keypad
    this.led = add(0.04, 0.03, 0.04, 0.12, 0.135, 0.05, ledOff);
    this.glow = add(0.9, 0.5, 0.8, 0, 0.25, 0, glowMat);
    this.group.visible = false;
    scene.add(this.group);
  }

  get visible(): boolean { return this.group.visible; }

  /** `mode`: hidden / dropped (glow) / planted (blinking + beeping). */
  update(dt: number, mode: 'hidden' | 'dropped' | 'planted', p: Vec3 | undefined, leftMs: number, listener: Vec3): void {
    this.t += dt;
    this.group.visible = mode !== 'hidden' && !!p;
    if (!this.group.visible || !p) return;
    this.group.position.set(p[0], p[1], p[2]);
    this.glow.visible = mode === 'dropped';
    if (mode === 'dropped') {
      (this.glow.material as THREE.MeshBasicMaterial).opacity = 0.18 + 0.12 * Math.sin(this.t * 4);
      this.led.material = ledOff;
      this.nextBeep = 0;
      return;
    }
    this.blink = Math.max(0, this.blink - dt);
    this.nextBeep -= dt;
    if (this.nextBeep <= 0 && leftMs > 0) {
      this.nextBeep = beepInterval(leftMs);
      this.blink = 0.07;
      const d = Math.hypot(p[0] - listener[0], p[1] - listener[1], p[2] - listener[2]);
      this.sfx.beep(leftMs < 3000 ? 2600 : 2100, 0.06, 0.35 / (1 + d / 10));
    }
    this.led.material = this.blink > 0 ? ledOn : ledOff;
  }

  dispose(): void {
    this.scene.remove(this.group);
  }
}
