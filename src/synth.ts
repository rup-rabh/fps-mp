/**
 * Web Audio building blocks (no audio files): noise bursts, tones, clicks, and
 * lightweight spatial voices. A spatial voice is one Biquad(lowpass) →
 * StereoPanner → Gain chain into master, sized by computeSpatialMix, culled
 * before any node exists when out of reach, capped at MAX_SPATIAL_VOICES, and
 * disconnected when its sound has finished. The AudioContext is created on the
 * first user gesture (browser autoplay policy).
 */
import type { MapBox, Vec3 } from './mapData';
import { computeSpatialMix } from './spatialMath';

export const MAX_SPATIAL_VOICES = 12;

export class Synth {
  protected ctx: AudioContext | null = null;
  protected master: GainNode | null = null;
  /** Where recipes connect: master, or a spatial voice's input while that voice is being built. */
  private out: AudioNode | null = null;
  private noise: AudioBuffer | null = null;
  private volume = 0.5;
  /** World (spatial) sounds + footsteps on/off: the room's "Spatial Sounds" rule. */
  world = true;
  private readonly ear: Vec3 = [0, 0, 0];
  private earYaw = 0;
  private boxes: readonly MapBox[] = [];
  private voices = 0;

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
      this.master = this.out = master;
      this.noise = buf;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  /** Per frame: where the ears are (camera position) and which way they face. */
  listen(ear: Vec3, yaw: number): void {
    this.ear[0] = ear[0]; this.ear[1] = ear[1]; this.ear[2] = ear[2];
    this.earYaw = yaw;
  }

  /** Map change: the occlusion ray tests these boxes. */
  setBoxes(boxes: readonly MapBox[]): void {
    this.boxes = boxes;
  }

  get activeVoices(): number { return this.voices; }

  /**
   * Play the sound `build` makes (it returns its length in seconds) at world position `pos`.
   * Returns false when culled (too far, sounds off, voice cap) — nothing was allocated then.
   */
  protected spatial(pos: Vec3, maxDist: number, build: (t: number) => number): boolean {
    const t = this.now();
    if (t === null || !this.world || this.voices >= MAX_SPATIAL_VOICES) return false;
    const mix = computeSpatialMix(this.ear, this.earYaw, pos, maxDist, this.boxes);
    if (!mix.audible) return false;
    const ctx = this.ctx!;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = mix.lowpassHz;
    const pan = ctx.createStereoPanner();
    pan.pan.value = mix.pan;
    const g = ctx.createGain();
    g.gain.value = mix.gain;
    lp.connect(pan).connect(g).connect(this.master!);
    const prev = this.out;
    this.out = lp;
    let dur = 1;
    try { dur = build(t); } finally { this.out = prev; }
    this.voices++;
    setTimeout(() => {
      lp.disconnect();
      pan.disconnect();
      g.disconnect();
      this.voices--;
    }, (dur + 0.15) * 1000);
    return true;
  }

  protected now(): number | null {
    return this.ctx && this.master ? this.ctx.currentTime : null;
  }

  protected click(t: number, freq: number, gain = 1): void {
    this.noiseBurst(t, 0.03, 'bandpass', freq, freq, 4, 0.5 * gain);
  }

  protected noiseBurst(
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
    src.connect(f).connect(g).connect(this.out!);
    src.start(t, Math.random() * 0.5, dur + 0.02);
  }

  protected tone(t: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.out!);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
}
