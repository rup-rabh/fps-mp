/**
 * Guide data (client-only, no server traffic): Armory cards — original design notes, exact
 * stats read from the live weapon table, handling tips — the SVG recoil diagrams, and the
 * How-to-Play sheet. All the numbers come from weaponDefs / defusalRules, never retyped.
 */
import { WEAPONS, type WeaponDef, type WeaponId } from './weaponDefs';
import { PRICES } from './defusalRules';
import { DEFAULT_SETTINGS, type GunplayPreset } from './presets';
import { sprayKick } from './recoil';
import { HE, SMOKE } from './utilityRules';
import { FLASH } from './flashbang';

export interface ArmoryCard { id: WeaponId; role: string; lore: string; tips: string[]; price: string; stats: [string, string][] }

const priceOf = (id: WeaponId): string => (id in PRICES ? `$${PRICES[id as keyof typeof PRICES]}` : id === 'knife' ? 'always carried' : 'starter (free)');
const gunStats = (d: WeaponDef): [string, string][] => [
  ['Damage', `${d.damage} body · ${Math.round(d.damage * d.headMultiplier)} head`],
  ['Magazine', `${d.magSize} / ${Number.isFinite(d.reserve) ? d.reserve : '∞'}`],
  ['Fire rate', `${Math.round(60 / d.fireInterval)} RPM${d.automatic ? ' (auto)' : ''}`],
  ['Reload', `${d.reloadTime} s`],
  ['Move speed', `${d.moveMult.toFixed(2)}×${d.zoomFov.length ? ` · ${d.scopedMoveMult.toFixed(2)}× scoped` : ''}`],
  ...(d.falloffStart ? [['Falloff', `full to ${d.falloffStart} m, −${(d.falloffPerM ?? 0) * 100}%/m after`] as [string, string]] : []),
];

const NOTES: Record<WeaponId, [role: string, lore: string, tips: string[]]> = {
  rifle: ['Assault rifle', 'The AR-7 came out of a frontier workshop that wanted a rifle you could fix with a file: stamped receiver, wooden furniture, a curved 30-round box. Heavy, honest, loud.',
    ['Tap or burst at range; the first shots go where you aim.', 'Full spray climbs for 6 shots, then sways side to side — pull down, then counter the sway.', 'Counter-strafe (tap the opposite key) before you shoot.']],
  deagle: ['Heavy pistol', 'The D-50 is a range toy that escaped the range: a chunky steel slide over a big-bore barrel, made to stop things with one shot.',
    ['One headshot kills out to 32 m — aim at head height and wait.', 'Each shot kicks hard and accuracy needs 0.55 s to settle: spamming throws rounds wide.', 'Cheap ($700) — the best eco-round buy.']],
  pistol: ['Starter pistol', 'The P-12 is the compact polymer sidearm everyone spawns with. Nothing fancy, never empty for long.',
    ['Fast and accurate on the first shot — go for heads.', 'Fire as fast as your aim allows; it barely climbs.', 'Swap to it instead of reloading in a fight.']],
  awp: ['Bolt-action sniper', 'An olive-chassis long gun built around one idea: whatever the round touches, it stops. The bolt is slow on purpose.',
    ['Any hit to the body kills (115).', 'Scope with Mouse 2 (1× → 2× → off); standing still is accurate, moving is not.', 'After a shot, reposition while the bolt cycles.']],
  knife: ['Melee', 'A clip-point utility blade with a wrapped grip. Fastest way to move, last resort in a fight.',
    ['Mouse 1 slash 40 (0.4 s), Mouse 2 stab 65.', 'A stab from behind (±45°) is a 180 backstab.', 'Running with the knife out is the fastest speed (1.00×).']],
  flash: ['Flashbang (blue)', 'A blue-banded canister that turns a corner white for a couple of seconds.',
    [`Goes off ${FLASH.fuse} s after the throw; bounces off walls and floors.`, 'Looking at it under 24 m = full white; turn away for a short flash.', 'Throw it over the wall, not into the room you are entering.']],
  smoke: ['Smoke grenade (grey)', 'A grey canister that blooms into a solid cloud — a wall you can walk through.',
    [`Pops ${SMOKE.fuse} s after the throw (earlier if it stops), lasts ${SMOKE.durationMs / 1000} s.`, 'Blocks sight lines and enemy radar dots; inside it the screen goes grey.', 'The host can change its size (ESC → Smoke Size).']],
  he: ['HE grenade (olive)', 'An olive fragmentation canister with a short fuse and a low boom.',
    [`Goes off after ${HE.fuse} s: ${HE.maxDamage} at the centre, 0 at ${HE.radius} m.`, 'A wall in between cuts the damage by 65 %.', 'Finish wounded enemies or clear a corner before you peek.']],
};

export const ARMORY_ORDER: readonly WeaponId[] = ['rifle', 'deagle', 'pistol', 'awp', 'knife', 'flash', 'smoke', 'he'];

export function armoryCards(): ArmoryCard[] {
  return ARMORY_ORDER.map((id) => {
    const d = WEAPONS[id], [role, lore, tips] = NOTES[id];
    const stats: [string, string][] = d.kind === 'gun' ? gunStats(d)
      : d.kind === 'melee' ? [['Damage', '40 slash · 65 stab · 180 backstab'], ['Reach', '2.1 m']]
        : [['Carry', id === 'flash' ? 'max 2' : 'max 1'], ['Move speed', `${d.moveMult.toFixed(2)}×`]];
    return { id, role, lore, tips, price: priceOf(id), stats: [['Price', priceOf(id)], ...stats] };
  });
}

/** Spray / kick pattern as an inline SVG: dot n = where bullet n lands relative to the first (no pull-down). */
export function recoilSvg(id: WeaponId, preset: GunplayPreset = 'csgo'): string {
  const d = WEAPONS[id];
  if (d.kind !== 'gun') return '';
  const shots = d.automatic ? 24 : 6, s = { ...DEFAULT_SETTINGS, preset };
  let p = 0, y = 0;
  const pts: [number, number][] = [[0, 0]];
  for (let i = 0; i < shots - 1; i++) {
    const [kp, ky] = sprayKick(d, s, i, 1);
    p += kp; y += ky;
    pts.push([y, p]);
  }
  const span = Math.max(0.05, ...pts.map(([a, b]) => Math.max(Math.abs(a) * 2, b)));
  const k = 110 / span;
  const xy = pts.map(([a, b]) => [60 + a * k, 125 - b * k] as const);
  const dots = xy.map(([x, yy], i) => `<circle cx="${x.toFixed(1)}" cy="${yy.toFixed(1)}" r="${i ? 2.2 : 3.2}" fill="${i ? '#ffd24a' : '#ff6a4d'}"/>`).join('');
  return `<svg viewBox="0 0 120 135" class="recoil" role="img" aria-label="${d.name} recoil pattern">`
    + `<line x1="60" y1="5" x2="60" y2="130" stroke="#333a44"/><polyline fill="none" stroke="#8a7a40" stroke-width="1"`
    + ` points="${xy.map(([x, yy]) => `${x.toFixed(1)},${yy.toFixed(1)}`).join(' ')}"/>${dots}`
    + `<text x="4" y="12" fill="#888" font-size="8">${d.automatic ? `${shots}-round spray` : `${shots} fast shots`}</text></svg>`;
}

/** How-to-Play sheet: controls + Defusal economy + preset summary (static HTML, no user text). */
export const HOW_TO_PLAY = `
<h3>Controls</h3>
<table class="keys">
<tr><td>WASD</td><td>move</td><td>Shift</td><td>walk (silent)</td></tr>
<tr><td>Space</td><td>jump</td><td>Ctrl / C</td><td>crouch — needed for vents</td></tr>
<tr><td>Mouse 1</td><td>fire / slash / throw</td><td>Mouse 2</td><td>AWP scope · knife stab · Valorant ADS</td></tr>
<tr><td>1 – 5 / wheel</td><td>rifle · Deagle/P-12 · knife · utility · AWP</td><td>4 again</td><td>cycle Flash → Smoke → HE</td></tr>
<tr><td>Q</td><td>quick-switch (last weapon)</td><td>R</td><td>reload</td></tr>
<tr><td>F</td><td>inspect weapon</td><td>G</td><td>drop your gun (Defusal)</td></tr>
<tr><td>E</td><td>plant / defuse (hold) · pick up / swap a gun</td><td>B</td><td>buy menu (Defusal)</td></tr>
<tr><td>Y / U</td><td>all chat / team chat</td><td>Tab</td><td>scoreboard</td></tr>
</table>
<h3>Bomb Defusal</h3>
<p>Ts plant the C4 at site A or B; CTs stop them or defuse (10 s, 5 s with a kit). First to the match length
(5 / 7 / 13) wins; sides swap at halftime, where everyone goes back to a P-12 and $800 (pistol round).</p>
<p><b>Money:</b> $800 per half start · kill $300 · knife kill $1500 · plant $300 · round win $3250 · loss $1900
(+$500 per loss in a row, max $3400) · cap $16000. Buy in your spawn during freeze time or the first 15 s.</p>
<p><b>Guns carry over:</b> survive the round and you keep what you hold — bought or picked up — with full ammo.
Dead players drop their best gun; walk over it (1.4 m) if that slot is empty, or press E to swap.</p>
<h3>Gunplay presets (host picks)</h3>
<p><b>CS:GO</b> — 6.4 m/s, instant counter-strafe, learnable spray that climbs then S-curves.
<b>Valorant</b> — 5.7 m/s, hits slow you briefly (tagging), short bursts reset fast, rifle ADS on Mouse 2.</p>`;
