/**
 * Web Audio synthesized SFX — no audio files. The AudioContext is created on
 * the first user gesture (browser autoplay policy).
 */
import type { WeaponId } from './weapons';

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private volume = 0.5;
  private ringOsc: OscillatorNode | null = null;

  unlock(): void {
    if (!this.ctx) {
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = this.volume;
      master.connect(ctx.destination);
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.ctx = ctx;
      this.master = master;
      this.noise = buf;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  /** `gain` < 1 for distant (remote) shots; distant shots are also duller. */
  gunshot(id: WeaponId, gain = 1): void {
    const t = this.now();
    if (t === null || gain < 0.02) return;
    const v = 0.9 + Math.random() * 0.2; // slight per-shot variation
    const dull = 0.35 + 0.65 * gain;
    if (id === 'knife') return this.swish(false, gain);
    if (id === 'awp') {
      this.noiseBurst(t, 0.45, 'lowpass', 3800 * v * dull, 300, 0.6, 1.0 * gain);
      this.noiseBurst(t, 0.05, 'highpass', 2000, 2000, 0.5, 0.5 * gain * gain); // supersonic crack
      this.tone(t, 'sine', 95 * v, 30, 0.3, 1.0 * gain); // boom
      this.bolt(gain, 0.45);
    } else if (id === 'rifle') {
      this.noiseBurst(t, 0.18, 'lowpass', 5000 * v * dull, 700, 0.7, 0.9 * gain);
      this.noiseBurst(t, 0.035, 'highpass', 2500, 2500, 0.5, 0.35 * gain * gain); // crack
      this.tone(t, 'sine', 150 * v, 40, 0.12, 0.9 * gain); // thump
    } else {
      this.noiseBurst(t, 0.11, 'bandpass', 2600 * v * dull, 1000, 0.8, 1.0 * gain);
      this.tone(t, 'triangle', 230 * v, 80, 0.07, 0.6 * gain);
    }
  }

  /** Bolt-action cycle: lift, pull, push, lock. */
  bolt(gain = 1, delay = 0): void {
    const t = this.now();
    if (t === null || gain < 0.05) return;
    const b = t + delay;
    this.click(b, 1600, gain);
    this.noiseBurst(b + 0.09, 0.09, 'bandpass', 900, 1500, 3, 0.35 * gain);
    this.noiseBurst(b + 0.24, 0.08, 'bandpass', 1500, 900, 3, 0.35 * gain);
    this.click(b + 0.33, 2600, gain);
  }

  /** Predicted local hit: tiny crisp tick (instant, before the server confirms). */
  tick(): void {
    const t = this.now();
    if (t !== null) this.tone(t, 'square', 2400, 2200, 0.018, 0.07);
  }

  /** Knife: air swish (slash is quick and high, stab is lower and heavier). */
  swish(heavy: boolean, gain = 1): void {
    const t = this.now();
    if (t === null || gain < 0.05) return;
    this.noiseBurst(t, heavy ? 0.2 : 0.13, 'bandpass', heavy ? 900 : 1800, heavy ? 2200 : 4200, 1.4, 0.5 * gain);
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

  bounce(gain = 1): void {
    const t = this.now();
    if (t !== null && gain > 0.05) this.tone(t, 'triangle', 2100, 1700, 0.05, 0.18 * gain);
  }

  /** Flashbang detonation: sharp bang, duller with distance. */
  bang(gain = 1): void {
    const t = this.now();
    if (t === null || gain < 0.02) return;
    this.noiseBurst(t, 0.5, 'lowpass', 2000 + 6000 * gain, 250, 0.5, 1.2 * gain);
    this.tone(t, 'sine', 70, 35, 0.35, 0.9 * gain);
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

  /** C4 / keypad beep (pure tone, no files). */
  beep(freq = 1800, dur = 0.08, gain = 0.3): void {
    const t = this.now();
    if (t !== null && gain > 0.02) this.tone(t, 'square', freq, freq, dur, gain);
  }

  /** Someone started defusing: wire-snip click + zip, audible to nearby players. */
  defuseStart(gain = 1): void {
    const t = this.now();
    if (t === null || gain < 0.03) return;
    this.click(t, 2800, gain);
    this.noiseBurst(t + 0.06, 0.35, 'bandpass', 1200, 3000, 2, 0.35 * gain);
  }

  /** C4 detonation: long rumbling boom. */
  explosion(gain = 1): void {
    const t = this.now();
    if (t === null) return;
    this.noiseBurst(t, 1.6, 'lowpass', 1200 + 3000 * gain, 120, 0.4, 1.4 * Math.max(gain, 0.25));
    this.tone(t, 'sine', 60, 25, 1.2, 1.1 * Math.max(gain, 0.25));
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

  private now(): number | null {
    return this.ctx && this.master ? this.ctx.currentTime : null;
  }

  private click(t: number, freq: number, gain = 1): void {
    this.noiseBurst(t, 0.03, 'bandpass', freq, freq, 4, 0.5 * gain);
  }

  private noiseBurst(
    t: number, dur: number, type: BiquadFilterType, f0: number, f1: number, q: number, peak: number,
  ): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random() * 0.5, dur + 0.02);
  }

  private tone(t: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master!);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
}
