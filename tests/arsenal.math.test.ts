/** Pure-math arsenal tests (no server, no browser):  npx tsx tests/arsenal.math.test.ts */
import { FLASH, blindOpacity, flashBlind, simulateGrenade, stepGrenade, throwGrenade, viewForward } from '../src/flashbang';
import type { Vec3 } from '../src/mapData';
import { ARENA as MAP } from '../src/maps';
import { KNIFE, WEAPONS, hitDamage, isBackstab } from '../src/weaponDefs';
import { NO_INPUT, PLAYER_CFG, PlayerController } from '../src/playerController';

const results: Record<string, unknown> = {};
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { results[name] = ok ? 'PASS' : { FAIL: detail }; if (!ok) failed++; };
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) < e;

// --- Flash blind: facing, occlusion, range ---
const eye: Vec3 = [0, 1.65, -30];
const bang: Vec3 = [0, 0.1, -25];
const facing = flashBlind(eye, viewForward(Math.PI, 0), bang, MAP.boxes); // looking +Z, straight at it
check('blind_full_when_looking', !!facing && facing.peak === 1 && near(facing.hold, FLASH.fullHold) && near(facing.fade, FLASH.fullFade), facing);
const away = flashBlind(eye, viewForward(0, 0), bang, MAP.boxes); // looking -Z, back turned
check('blind_brief_when_turned_away', !!away && away.hold === 0 && near(away.fade, FLASH.glanceFade), away);
const side = flashBlind(eye, viewForward(Math.PI / 2 - 0.3, 0), bang, MAP.boxes); // ~107° off (yaw π = +Z): turned away
check('blind_brief_past_90deg', !!side && side.hold === 0, side);
const angled = flashBlind(eye, viewForward(Math.PI - 1.2, 0), bang, MAP.boxes); // ~69° off: partial
check('blind_partial_between_60_and_90', !!angled && angled.hold > 0 && angled.hold < FLASH.fullHold, angled);
// Mid doorway jamb (x 3..7.5, z 19.5..20.5, 5 m tall) between viewer and bang.
const blocked = flashBlind([5, 1.65, 15], viewForward(Math.PI, 0), [5, 0.1, 25], MAP.boxes);
check('blind_none_behind_wall', blocked === null, blocked);
const far = flashBlind([0, 1.65, -30], viewForward(Math.PI, 0), [0, 0.1, -5], MAP.boxes); // 25 m
check('blind_none_beyond_24m', far === null, far);
check('blind_curve', near(blindOpacity(facing!, 1.0), 1) && blindOpacity(facing!, 1.8 + 2.2 + 0.01) === 0
  && blindOpacity(facing!, 1.8 + 1.1) > 0 && blindOpacity(facing!, 1.8 + 1.1) < 1);

// --- Grenade: 2000 random throws never leave the arena or end inside a box ---
let bad = 0, maxSteps = 0;
for (let i = 0; i < 2000; i++) {
  const o: Vec3 = [(Math.random() * 2 - 1) * 20, 1.65, (Math.random() * 2 - 1) * 36];
  if (MAP.boxes.some((b) => o.every((v, k) => v > b.min[k] - 0.1 && v < b.max[k] + 0.1))) continue;
  const yaw = Math.random() * Math.PI * 2, pitch = (Math.random() * 2 - 1) * 1.2;
  const g = throwGrenade(o, viewForward(yaw, pitch));
  for (let s = 0; s < 240; s++) {
    stepGrenade(g, MAP);
    const inside = MAP.boxes.some((b) => g.p.every((v, k) => v > b.min[k] + 1e-3 && v < b.max[k] - 1e-3));
    if (inside || Math.abs(g.p[0]) > MAP.halfExtents.x || Math.abs(g.p[2]) > MAP.halfExtents.z || g.p[1] < -0.01) { bad++; break; }
    maxSteps = s;
  }
}
check('grenade_never_penetrates_or_escapes', bad === 0, { bad });
const land = simulateGrenade([0, 1.65, -30], viewForward(Math.PI, 0.2), MAP);
check('grenade_lands_on_floor', near(land[1], FLASH.radius, 0.05), land);
check('grenade_deterministic', simulateGrenade([1, 1.6, -20], [0.3, 0.2, 0.93], MAP).join() === simulateGrenade([1, 1.6, -20], [0.3, 0.2, 0.93], MAP).join());

// --- Knife backstab arc (victim at origin, yaw 0 → facing -Z, back toward +Z) ---
const V: Vec3 = [0, 0, 0];
const at = (deg: number): Vec3 => [Math.sin((deg * Math.PI) / 180), 0, Math.cos((deg * Math.PI) / 180)]; // 0° = straight behind
check('backstab_directly_behind', isBackstab(at(0), V, 0));
check('backstab_inside_45', isBackstab(at(44), V, 0) && isBackstab(at(-44), V, 0));
check('no_backstab_outside_45', !isBackstab(at(46), V, 0) && !isBackstab(at(90), V, 0) && !isBackstab(at(180), V, 0));
check('knife_damage_table', hitDamage(WEAPONS.knife, true) === KNIFE.slashDamage && hitDamage(WEAPONS.knife, false, true) === 65
  && hitDamage(WEAPONS.knife, false, true, true) === 180);
check('awp_one_shot_anywhere', hitDamage(WEAPONS.awp, false) >= 100 && hitDamage(WEAPONS.awp, true) >= 100);

// --- Weapon move speed ---
const topSpeed = (scale: number) => {
  const p = new PlayerController(MAP.boxes);
  p.spawn({ pos: [0, 0, -30], yaw: Math.PI });
  p.speedScale = scale;
  for (let i = 0; i < 120; i++) p.fixedUpdate({ ...NO_INPUT, forward: true }, 1 / 60);
  return p.horizontalSpeed;
};
const speeds = Object.fromEntries(['knife', 'pistol', 'rifle', 'awp'].map((w) => [w, +topSpeed(WEAPONS[w as 'knife'].moveMult).toFixed(2)]));
const scoped = +topSpeed(WEAPONS.awp.scopedMoveMult).toFixed(2);
check('move_speeds', near(speeds.knife, PLAYER_CFG.runSpeed, 0.02) && near(speeds.rifle, 6.4 * 0.88, 0.02)
  && near(speeds.pistol, 6.4 * 0.96, 0.02) && near(speeds.awp, 6.4 * 0.8, 0.02) && near(scoped, 6.4 * 0.4, 0.02), { ...speeds, scoped });

console.log(JSON.stringify(results, null, 1));
process.exit(failed ? 1 : 0);
