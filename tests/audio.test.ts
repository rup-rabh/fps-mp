/**
 * Spatial audio (npm run test:audio): computeSpatialMix pan / distance / tone / occlusion /
 * front-back, per-sound reach, footstep strides, silent Shift-walk, and the audio engine's
 * culling, 12-voice cap and node cleanup (against a tiny fake AudioContext — no browser needed).
 */
import { MAX_SPATIAL_VOICES } from '../src/synth';
import { NEAR_FIELD, OCCLUDED_HZ, REACH, computeSpatialMix } from '../src/spatialMath';
import { STEP, StepTracker } from '../src/footsteps';
import { NO_INPUT, PlayerController } from '../src/playerController';
import { DEFAULT_SETTINGS, moveTuning } from '../src/presets';
import { MAPS } from '../src/maps';
import type { MapBox, Vec3 } from '../src/mapData';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };

const ear: Vec3 = [0, 1.65, 0];
const none: MapBox[] = [];
const mix = (src: Vec3, yaw = 0, reach = 55, boxes = none) => computeSpatialMix(ear, yaw, src, reach, boxes);

// ---------- pan (yaw 0 looks down -Z, so +X is to the right) ----------
check('pan_right', mix([10, 1.65, 0]).pan > 0.8 && mix([10, 1.65, 0]).pan <= 0.92);
check('pan_left', mix([-10, 1.65, 0]).pan < -0.8 && mix([-10, 1.65, 0]).pan >= -0.92);
check('pan_ahead_and_behind_centred', Math.abs(mix([0, 1.65, -10]).pan) < 1e-9 && Math.abs(mix([0, 1.65, 10]).pan) < 1e-9);
check('pan_follows_yaw', mix([0, 1.65, -10], Math.PI / 2).pan > 0.8 && mix([0, 1.65, 10], Math.PI / 2).pan < -0.8); // turned left: ahead is now right

// ---------- distance: full up close, monotonic falloff of gain and tone, clean cull ----------
for (const [name, reach] of Object.entries(REACH)) {
  if (name === 'explosion') continue;
  let ok = true, prev = mix([0, 1.65, -0.5], 0, reach);
  for (let d = 1; d < reach; d += 0.5) {
    const m = mix([0, 1.65, -d], 0, reach);
    if (m.gain > prev.gain + 1e-12 || m.lowpassHz > prev.lowpassHz + 1e-9) ok = false;
    if (d > NEAR_FIELD && !(m.gain < prev.gain)) ok = false;
    prev = m;
  }
  const close = mix([0, 1.65, -2], 0, reach), edge = mix([0, 1.65, -(reach - 0.01)], 0, reach);
  const culled = [reach, reach + 0.01, reach * 3].every((d) => !mix([0, 1.65, -d], 0, reach).audible);
  check(`distance_${name}_${reach}m`, ok && close.gain === 1 && close.lowpassHz === 14000 && edge.gain < 0.01 && edge.lowpassHz < 1900 && culled,
    { close, edge, culled });
}
check('reach_table', REACH.awp === 75 && REACH.rifle === 55 && REACH.flash === 55 && REACH.pistol === 42 && REACH.c4Planted === 42
  && REACH.c4Defuse === 24 && REACH.keypad === 24 && REACH.footstep === 20 && REACH.knife === 20);
check('far_shot_deeper_not_just_quieter', mix([0, 1.65, -40], 0, REACH.awp).lowpassHz < 5000 && mix([0, 1.65, -40], 0, REACH.awp).gain > 0.05);

// ---------- front / back cue ----------
const front = mix([0, 1.65, -12]), back = mix([0, 1.65, 12]);
check('behind_is_darker', Math.abs(back.lowpassHz / front.lowpassHz - 0.85) < 1e-9 && back.gain === front.gain);

// ---------- 1-ray wall occlusion ----------
const wall: MapBox = { min: [-3, 0, -6.1], max: [3, 4, -5.9], mat: 'wall' };
const floor: MapBox = { min: [-50, -1, -50], max: [50, 0, 50], mat: 'floor' };
const open = mix([0, 1.65, -12], 0, 55, [floor]), shut = mix([0, 1.65, -12], 0, 55, [floor, wall]);
check('wall_occludes_and_muffles', !open.occluded && shut.occluded && Math.abs(shut.gain - open.gain * 0.55) < 1e-12 && shut.lowpassHz <= OCCLUDED_HZ,
  { open, shut });
check('source_on_floor_not_occluded_by_it', !mix([0, 0.1, -8], 0, 20, [floor]).occluded);
check('wall_beside_the_path_does_not_occlude', !mix([8, 1.65, -12], 0, 55, [floor, { min: [-3, 0, -6.1], max: [-1, 4, -5.9], mat: 'wall' }]).occluded);
for (const id of ['arena', 'sandstone', 'courtyard', 'alleyway'] as const) { // real maps: spawn to spawn goes through walls
  const M = MAPS[id], t = M.tSpawns[0].pos, c = M.ctSpawns[0].pos;
  const m = computeSpatialMix([t[0], t[1] + 1.65, t[2]], 0, [c[0], c[1] + 1.65, c[2]], 200, M.boxes);
  check(`${id}_spawns_hear_each_other_through_walls`, m.occluded && m.lowpassHz <= OCCLUDED_HZ);
}

// ---------- footsteps ----------
const walkSteps = (speed: number, secs: number, dy = 0, grounded = true) => {
  const s = new StepTracker();
  let n = 0;
  for (let i = 0; i <= secs * 60; i++) if (s.update('p', [speed * i / 60, dy * i / 60, 0], 1 / 60, grounded)) n++;
  return n;
};
check('run_steps_every_2_2m', walkSteps(5.6, 2) === Math.floor((5.6 * 2) / STEP.stride), walkSteps(5.6, 2));
check('walk_crouch_air_are_silent', walkSteps(3.4, 3) === 0 && walkSteps(2.2, 3) === 0 && walkSteps(5.6, 2, 0, false) === 0 && walkSteps(5.6, 2, 5) === 0);
const tp = new StepTracker();
tp.update('p', [0, 0, 0], 1 / 60);
check('teleport_starts_over', !tp.update('p', [30, 0, 0], 1 / 60) && !tp.update('p', [30.1, 0, 0], 1 / 60));
const walkTop = (preset: 'csgo' | 'valorant') => {
  const p = new PlayerController([{ min: [-200, -1, -200], max: [200, 0, 200], mat: 'floor' }]);
  p.tune = moveTuning({ ...DEFAULT_SETTINGS, preset });
  p.spawn({ pos: [0, 0, 0], yaw: 0 });
  for (let i = 0; i < 120; i++) p.fixedUpdate({ ...NO_INPUT, forward: true, walk: true }, 1 / 60);
  return p.horizontalSpeed;
};
check('shift_walk_055x_and_silent', [['csgo', 6.4], ['valorant', 5.7]].every(([k, run]) => {
  const v = walkTop(k as 'csgo');
  return v / (run as number) > 0.5 && v / (run as number) < 0.56 && v < STEP.runSpeed;
}), [walkTop('csgo'), walkTop('valorant')]);

// ---------- engine: culling, voice cap, cleanup (fake Web Audio) ----------
const made: Record<string, number> = {};
let live = 0;
const timers: (() => void)[] = [];
const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} });
const node = (kind: string) => {
  made[kind] = (made[kind] ?? 0) + 1;
  live++;
  return {
    gain: param(), frequency: param(), Q: param(), pan: param(), type: '', buffer: null,
    connect: (n: unknown) => n, disconnect: () => { live--; }, start() {}, stop() {},
  };
};
class FakeCtx {
  currentTime = 0; sampleRate = 8000; state = 'running'; destination = {};
  createGain() { return node('gain'); }
  createBiquadFilter() { return node('filter'); }
  createStereoPanner() { return node('panner'); }
  createBufferSource() { return node('source'); }
  createOscillator() { return node('osc'); }
  createBuffer() { return { getChannelData: () => new Float32Array(8) }; }
  resume() {}
}
Object.assign(globalThis, { AudioContext: FakeCtx, setTimeout: (fn: () => void) => { timers.push(fn); return 0; } });
const { Sfx } = await import('../src/audio');
const sfx = new Sfx();
sfx.unlock();
sfx.listen([0, 1.65, 0], 0);
const count = () => (made.panner ?? 0);
sfx.gunshotAt('rifle', [0, 1.65, -60]); // past 55 m
sfx.footstepAt([0, 0.1, -25]); // past 20 m
check('culled_sounds_allocate_no_nodes', count() === 0 && (made.source ?? 0) === 0 && (made.osc ?? 0) === 0, made);
for (let i = 0; i < 40; i++) sfx.gunshotAt('rifle', [i % 7, 1.65, -10]);
check('voice_cap_12', count() === MAX_SPATIAL_VOICES && sfx.activeVoices === MAX_SPATIAL_VOICES, { panners: count() });
const before = live;
for (const fn of timers.splice(0)) fn();
check('voices_disconnect_when_done', sfx.activeVoices === 0 && before - live === 3 * MAX_SPATIAL_VOICES);
sfx.world = false;
sfx.gunshotAt('awp', [0, 1.65, -5]);
const panners = count();
sfx.gunshot('awp'); // own shot: never spatial, plays with world sounds off too
check('sounds_off_mutes_world_only', panners === MAX_SPATIAL_VOICES && count() === MAX_SPATIAL_VOICES && (made.osc ?? 0) > 0);

console.log(JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
