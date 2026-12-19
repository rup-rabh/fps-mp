/**
 * Lightweight spatial-audio math (pure, no Web Audio): stereo pan, distance
 * rolloff, distance lowpass, a front/back cue and 1-ray wall occlusion.
 * Feeds a Biquad(lowpass) → StereoPanner → Gain chain; no HRTF, no reverb.
 */
import type { MapBox, Vec3 } from './mapData';
import { castRay } from './hitscan';

/** How far each world sound carries (m). Past this it is culled before any audio node exists. */
export const REACH = {
  awp: 75,
  rifle: 55,
  flash: 55,
  pistol: 42,
  deagle: 60,
  he: 90,
  smoke: 30,
  c4Planted: 42,
  c4Defuse: 24,
  keypad: 24,
  bounce: 24,
  footstep: 20,
  knife: 20,
  explosion: 160,
} as const;

export const NEAR_FIELD = 3; // full volume inside this (m)
const ROLLOFF = 8; // inverse-rolloff reference distance (m)
const PAN_LIMIT = 0.92;
const HZ_NEAR = 14000;
const HZ_FAR = 1800;
const BEHIND_HZ = 0.85;
export const OCCLUDED_GAIN = 0.55;
export const OCCLUDED_HZ = 1100;

export interface SpatialMix {
  pan: number; // -1 left … +1 right
  gain: number; // 0..1
  lowpassHz: number;
  occluded: boolean;
  audible: boolean;
}

const SILENT: SpatialMix = Object.freeze({ pan: 0, gain: 0, lowpassHz: HZ_FAR, occluded: false, audible: false });

/**
 * Mix for a sound at `source` heard from `listener` (ear position) looking along `yaw`
 * (yaw 0 looks down -Z, +yaw turns left, as everywhere in the game).
 */
export function computeSpatialMix(
  listener: Vec3, yaw: number, source: Vec3, maxDist: number, boxes: readonly MapBox[],
): SpatialMix {
  const dx = source[0] - listener[0], dy = source[1] - listener[1], dz = source[2] - listener[2];
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist < maxDist)) return SILENT;

  // Pan: horizontal direction onto the listener's right vector.
  const h = Math.hypot(dx, dz);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw); // right of forward (-sin yaw, -cos yaw)
  const side = h > 1e-6 ? (dx * rx + dz * rz) / h : 0;
  const pan = Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, side));

  // Distance: full inside the near field, inverse rolloff × a smooth fade that reaches 0 at maxDist.
  const span = Math.max(maxDist - NEAR_FIELD, 1e-6);
  const x = Math.min(Math.max((dist - NEAR_FIELD) / span, 0), 1);
  let gain = (1 / (1 + Math.max(dist - NEAR_FIELD, 0) / ROLLOFF)) * (1 - x * x);
  let lowpassHz = HZ_FAR * Math.pow(HZ_NEAR / HZ_FAR, 1 - x); // exponential sweep: deeper with distance

  // Behind you: a touch darker, so front and back are easier to tell apart.
  const ahead = h > 1e-6 ? (-dx * Math.sin(yaw) - dz * Math.cos(yaw)) / h : 1;
  if (ahead < 0) lowpassHz *= BEHIND_HZ;

  // One ray, listener → source: any solid map box in between muffles it.
  let occluded = false;
  if (dist > 0.2) {
    const reach = dist - 0.15; // stop just short: a source resting on a floor or crate doesn't count
    occluded = castRay(listener, [dx / dist, dy / dist, dz / dist], reach, boxes, []) !== null;
  }
  if (occluded) {
    gain *= OCCLUDED_GAIN;
    lowpassHz = Math.min(lowpassHz, OCCLUDED_HZ);
  }
  return { pan, gain, lowpassHz, occluded, audible: gain > 0.003 };
}
