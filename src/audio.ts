/**
 * Synthesized SFX recipes (no audio files). Your own gun, hitmarkers and HUD
 * clicks play centred and crisp; every world sound has an `…At(pos)` variant
 * that goes through a spatial voice (pan, distance rolloff + muffling, 1-ray wall
 * occlusion — see synth.ts / spatialMath.ts).
 */
import type { Vec3 } from './mapData';
import type { WeaponId } from './weapons';
import { REACH } from './spatialMath';
import { Synth } from './synth';

const SHOT_REACH: Record<WeaponId, number> = {
  awp: REACH.awp, rifle: REACH.rifle, pistol: REACH.pistol, knife: REACH.knife, flash: REACH.flash,
  deagle: REACH.deagle, smoke: REACH.flash, he: REACH.flash,
};

export class Sfx extends Synth {
  private ringOsc: OscillatorNode | null = null;

  /** Your own shot: centred, full volume. */
  gunshot(id: WeaponId): void {
    const t = this.now();
    if (t !== null) this.shot(t, id, false);
  }

  /** Someone else's shot at `pos` (their eye). Distant AWPs keep a deep boom; rifles lose their crack. */
  gunshotAt(id: WeaponId, pos: Vec3): void {
    this.spatial(pos, SHOT_REACH[id], (t) => this.shot(t, id, true));
  }

  private shot(t: number, id: WeaponId, remote: boolean): number {
    const v = 0.9 + Math.random() * 0.2; // slight per-shot variation
    if (id === 'knife') return this.swishSound(t, false);
    if (id === 'awp') {
      this.noiseBurst(t, 0.45, 'lowpass', 3800 * v, 300, 0.6, 1.0);
      this.noiseBurst(t, 0.05, 'highpass', 2000, 2000, 0.5, 0.5); // supersonic crack
      this.tone(t, 'sine', 95 * v, 30, 0.3, 1.0); // boom
      if (remote) this.tone(t, 'sine', 62 * v, 26, 0.9, 0.7); // rolling far-off thunder
      this.bolt(t + 0.45);
      return remote ? 0.95 : 0.85;
    }
    if (id === 'deagle') { // big-bore handgun: loud deep boom + sharp crack, long tail
      this.noiseBurst(t, 0.3, 'lowpass', 3200 * v, 260, 0.6, 1.25);
      this.noiseBurst(t, 0.04, 'highpass', 1800, 1800, 0.6, 0.6); // crack
      this.tone(t, 'sine', 82 * v, 32, 0.32, 1.2); // chest thump
      if (remote) this.tone(t, 'sine', 58 * v, 28, 0.6, 0.5); // far-off rumble
      return remote ? 0.65 : 0.35;
    }
    if (id === 'rifle') {
      this.noiseBurst(t, 0.18, 'lowpass', 5000 * v, 700, 0.7, 0.9);
      this.noiseBurst(t, 0.035, 'highpass', 2500, 2500, 0.5, 0.35); // crack
      this.tone(t, 'sine', 150 * v, 40, 0.12, 0.9); // thump
      return 0.2;
    }
    this.noiseBurst(t, 0.11, 'bandpass', 2600 * v, 1000, 0.8, 1.0);
    this.tone(t, 'triangle', 230 * v, 80, 0.07, 0.6);
    return 0.12;
  }

  /** Bolt-action cycle: lift, pull, push, lock. */
  private bolt(b: number): void {
    this.click(b, 1600);
    this.noiseBurst(b + 0.09, 0.09, 'bandpass', 900, 1500, 3, 0.35);
    this.noiseBurst(b + 0.24, 0.08, 'bandpass', 1500, 900, 3, 0.35);
    this.click(b + 0.33, 2600);
  }

  /** Predicted local hit: tiny crisp tick (instant, before the server confirms). */
  tick(): void {
    const t = this.now();
    if (t !== null) this.tone(t, 'square', 2400, 2200, 0.018, 0.07);
  }

  /** Knife: air swish (slash is quick and high, stab is lower and heavier). */
  swish(heavy: boolean): void {
    const t = this.now();
    if (t !== null) this.swishSound(t, heavy);
  }

  swishAt(heavy: boolean, pos: Vec3): void {
    this.spatial(pos, REACH.knife, (t) => this.swishSound(t, heavy));
  }

  private swishSound(t: number, heavy: boolean): number {
    this.noiseBurst(t, heavy ? 0.2 : 0.13, 'bandpass', heavy ? 900 : 1800, heavy ? 2200 : 4200, 1.4, 0.5);
    return 0.2;
  }

  knifeHit(): void {
    const t = this.now();
    if (t === null) return;
    this.tone(t, 'sine', 180, 70, 0.1, 0.6);
    this.noiseBurst(t, 0.06, 'lowpass', 1500, 400, 1, 0.5);
  }

  throwGrenade(): void {
    const t = this.now();
    if (t === null) return;
    this.click(t, 3400); // spoon
    this.noiseBurst(t + 0.05, 0.18, 'bandpass', 700, 1600, 1.2, 0.3);
  }

  /** Grenade clink off a wall / floor. */
  bounceAt(pos: Vec3): void {
    this.spatial(pos, REACH.bounce, (t) => { this.tone(t, 'triangle', 2100, 1700, 0.05, 0.25); return 0.06; });
  }

  /** Flashbang detonation: sharp bang (the voice's lowpass dulls it with distance and walls). */
  bangAt(pos: Vec3): void {
    this.spatial(pos, REACH.flash, (t) => {
      this.noiseBurst(t, 0.5, 'lowpass', 8000, 250, 0.5, 1.2);
      this.tone(t, 'sine', 70, 35, 0.35, 0.9);
      return 0.5;
    });
  }

  /** HE grenade: low punchy boom (shorter than the C4). */
  heAt(pos: Vec3): void {
    this.spatial(pos, REACH.he, (t) => {
      this.noiseBurst(t, 0.8, 'lowpass', 2600, 90, 0.5, 1.5);
      this.tone(t, 'sine', 55, 22, 0.7, 1.3);
      this.noiseBurst(t, 0.06, 'highpass', 1600, 1600, 0.5, 0.5);
      return 0.9;
    });
  }

  /** Smoke grenade pops: soft hiss that tails off. */
  smokeAt(pos: Vec3): void {
    this.spatial(pos, REACH.smoke, (t) => { this.noiseBurst(t, 2.2, 'bandpass', 3200, 1400, 0.8, 0.35); return 2.2; });
  }

  /** Headshot on a helmet-less target: metallic dink (Light tier and up). */
  dink(): void {
    const t = this.now();
    if (t === null) return;
    this.tone(t, 'triangle', 2900, 2700, 0.09, 0.28);
    this.tone(t, 'sine', 5200, 5000, 0.05, 0.12);
  }

  /** Footstep: soft heel thump + scuff. Your own play centred and quiet (and obey the sounds rule too). */
  footstep(): void {
    const t = this.now();
    if (t !== null && this.world) this.step(t, 0.45);
  }

  footstepAt(pos: Vec3): void {
    this.spatial(pos, REACH.footstep, (t) => this.step(t, 1));
  }

  private step(t: number, k: number): number {
    const v = 0.85 + Math.random() * 0.3;
    this.noiseBurst(t, 0.07, 'lowpass', 650 * v, 220, 0.9, 0.45 * k);
    this.noiseBurst(t + 0.012, 0.045, 'bandpass', 2300 * v, 1500, 1.3, 0.1 * k);
    return 0.1;
  }

  /** Blinded: high-pitched tinnitus ring that fades out over `dur` seconds. */
  ring(dur: number, gain = 1): void {
    const t = this.now();
    if (t === null || dur <= 0) return;
    this.stopRing();
    const osc = this.ctx!.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(3600, t);
    osc.frequency.linearRampToValueAtTime(3300, t + dur);
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16 * gain, t + 0.05);
    g.gain.setValueAtTime(0.16 * gain, t + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master!);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    this.ringOsc = osc;
  }

  stopRing(): void {
    try { this.ringOsc?.stop(); } catch { /* already stopped */ }
    this.ringOsc = null;
  }

  /** UI beep (round / defuse confirmations): centred. */
  beep(freq = 1800, dur = 0.08, gain = 0.3): void {
    const t = this.now();
    if (t !== null && gain > 0.02) this.tone(t, 'square', freq, freq, dur, gain);
  }

  /** C4 / keypad beep coming from the bomb (or the planter's hands). */
  beepAt(pos: Vec3, reach: number, freq: number, dur: number, gain: number): void {
    this.spatial(pos, reach, (t) => { this.tone(t, 'square', freq, freq, dur, gain); return dur; });
  }

  /** Someone started defusing: wire-snip click + zip. */
  defuseStartAt(pos: Vec3): void {
    this.spatial(pos, REACH.c4Defuse, (t) => {
      this.click(t, 2800, 1.4);
      this.noiseBurst(t + 0.06, 0.35, 'bandpass', 1200, 3000, 2, 0.5);
      return 0.45;
    });
  }

  /** C4 detonation: long rumbling boom, heard across the map. */
  explosionAt(pos: Vec3): void {
    this.spatial(pos, REACH.explosion, (t) => {
      this.noiseBurst(t, 1.6, 'lowpass', 4200, 120, 0.4, 1.6);
      this.tone(t, 'sine', 60, 25, 1.2, 1.3);
      return 1.6;
    });
  }

  /** Round over: rising (win) or falling (loss) two-note sting. */
  roundEnd(won: boolean): void {
    const t = this.now();
    if (t === null) return;
    const [a, b] = won ? [660, 990] : [520, 350];
    this.tone(t, 'triangle', a, a, 0.18, 0.22);
    this.tone(t + 0.18, 'triangle', b, b, 0.35, 0.22);
  }

  /** Taking damage: low body thud. */
  hurt(): void {
    const t = this.now();
    if (t === null) return;
    this.tone(t, 'sine', 110, 55, 0.18, 0.7);
    this.noiseBurst(t, 0.08, 'lowpass', 900, 300, 0.7, 0.4);
  }

  hit(head: boolean): void {
    const t = this.now();
    if (t === null) return;
    if (head) {
      this.tone(t, 'triangle', 1500, 1500, 0.22, 0.35);
      this.tone(t, 'sine', 3000, 2900, 0.12, 0.2);
    } else {
      this.tone(t, 'square', 950, 700, 0.045, 0.1);
    }
  }

  kill(): void {
    const t = this.now();
    if (t === null) return;
    this.tone(t + 0.05, 'triangle', 880, 880, 0.08, 0.25);
    this.tone(t + 0.13, 'triangle', 1320, 1320, 0.16, 0.25);
  }

  reload(duration: number): void {
    const t = this.now();
    if (t === null) return;
    this.click(t + 0.15, 1800); // mag out
    this.click(t + duration * 0.6, 1400); // mag in
    this.click(t + duration - 0.15, 2400); // bolt / slide
  }

  dryFire(): void {
    const t = this.now();
    if (t !== null) this.click(t, 3000);
  }

  switchWeapon(): void {
    const t = this.now();
    if (t !== null) this.click(t, 1200);
  }
}
