/**
 * Bomb Defusal rules — pure data + helpers shared by the Node server (authority)
 * and the client (HUD timers, buy-menu greying). Teams: red = Terrorists (T),
 * blue = Counter-Terrorists (CT).
 */
import type { MapData, Vec3, Zone } from './mapData';
import type { Team } from './protocol';

export type Side = 'T' | 'CT';
export type Phase = 'warmup' | 'freeze' | 'live' | 'end' | 'matchEnd';
export type BombStatus = 'none' | 'carried' | 'dropped' | 'planted' | 'defused' | 'exploded';
export type SiteId = 'A' | 'B';
export type BuyItem = 'rifle' | 'awp' | 'deagle' | 'flash' | 'smoke' | 'he' | 'kit';
export type Primary = 'rifle' | 'awp' | null;
export type Secondary = 'pistol' | 'deagle';

export const DEFUSAL = {
  freezeMs: 5000,
  liveMs: 115_000, // 1:55
  endMs: 4000,
  matchEndMs: 6000,
  plantMs: 3200,
  fuseMs: 40_000,
  defuseMs: 10_000,
  kitDefuseMs: 5000,
  defuseRange: 2.0,
  pickupRange: 1.5,
  buyWindowMs: 15_000, // after LIVE starts
  startMoney: 800,
  maxMoney: 16_000,
  killReward: 300,
  knifeKillReward: 1500,
  plantReward: 300,
  winReward: 3250,
  lossReward: 1900,
  lossBonusStep: 500,
  lossRewardMax: 3400,
  maxFlashes: 2,
  maxSmokes: 1,
  maxHes: 1,
} as const;

export const PRICES: Record<BuyItem, number> = { rifle: 2700, awp: 4750, deagle: 700, flash: 200, smoke: 300, he: 300, kit: 400 };
export const BUY_LABELS: Record<BuyItem, string> = {
  rifle: 'AR-7 Rifle', awp: 'AWP Sniper', deagle: 'D-50 Deagle', flash: 'Flashbang', smoke: 'Smoke Grenade', he: 'HE Grenade',
  kit: 'Defuse Kit',
};
export const BUY_ORDER: readonly BuyItem[] = ['rifle', 'awp', 'deagle', 'flash', 'smoke', 'he', 'kit'];

/** What a player carries in Defusal (server Player and the client loadout share these fields). */
export interface Gear { primary: Primary; secondary: Secondary; flashes: number; smokes: number; hes: number; kit: boolean }

/** Died (or a new half): back to the P-12 + knife. */
export function stripGear(g: Gear): void {
  g.primary = null;
  g.secondary = 'pistol';
  g.flashes = g.smokes = g.hes = 0;
  g.kit = false;
}

export const sideOf = (team: Team): Side => (team === 'red' ? 'T' : 'CT');
export const teamOf = (side: Side): Team => (side === 'T' ? 'red' : 'blue');
export const other = (side: Side): Side => (side === 'T' ? 'CT' : 'T');
export const SIDE_NAME: Record<Side, string> = { T: 'TERRORISTS', CT: 'COUNTER-TERRORISTS' };

export function inZone(p: Vec3, z: Zone): boolean {
  return p[0] >= z.min[0] && p[0] <= z.max[0] && p[1] >= z.min[1] && p[1] <= z.max[1] && p[2] >= z.min[2] && p[2] <= z.max[2];
}

export function siteAt(map: MapData, p: Vec3): SiteId | null {
  if (inZone(p, map.bombSites.A)) return 'A';
  if (inZone(p, map.bombSites.B)) return 'B';
  return null;
}

export function inBuyZone(map: MapData, p: Vec3, side: Side): boolean {
  return inZone(p, map.buyZones[side]);
}

/** Round loss money: $1900, then +$500 per consecutive loss, max $3400. `streak` counts this loss. */
export function lossReward(streak: number): number {
  return Math.min(DEFUSAL.lossReward + DEFUSAL.lossBonusStep * Math.max(0, streak - 1), DEFUSAL.lossRewardMax);
}

export interface BuyContext {
  side: Side;
  phase: Phase;
  now: number;
  liveAt: number; // when LIVE started (0 if not yet)
  alive: boolean;
  inZone: boolean;
  money: number;
  primary: Primary;
  secondary: Secondary;
  flashes: number;
  smokes: number;
  hes: number;
  kit: boolean;
}

/** Can the buy window be used at all right now? (phase, time, alive, zone) */
export function buyWindowReason(c: Pick<BuyContext, 'phase' | 'now' | 'liveAt' | 'alive' | 'inZone'>): string | null {
  if (!c.alive) return 'You are dead';
  const open = c.phase === 'freeze' || (c.phase === 'live' && c.now - c.liveAt <= DEFUSAL.buyWindowMs);
  if (!open) return 'Buy time is over';
  if (!c.inZone) return 'Not in your buy zone';
  return null;
}

/** null = purchase allowed, otherwise the reason it is refused. Same check on client and server. */
export function buyReason(item: BuyItem, c: BuyContext): string | null {
  const w = buyWindowReason(c);
  if (w) return w;
  if (!(item in PRICES)) return 'Unknown item';
  if (item === 'kit' && c.side !== 'CT') return 'CT only';
  if (item === 'kit' && c.kit) return 'Already have a kit';
  if (item === 'flash' && c.flashes >= DEFUSAL.maxFlashes) return 'Max 2 flashbangs';
  if (item === 'smoke' && c.smokes >= DEFUSAL.maxSmokes) return 'Max 1 smoke';
  if (item === 'he' && c.hes >= DEFUSAL.maxHes) return 'Max 1 HE grenade';
  if (item === 'deagle' && c.secondary === 'deagle') return 'Already owned';
  if ((item === 'rifle' || item === 'awp') && c.primary === item) return 'Already owned';
  if (c.money < PRICES[item]) return 'Insufficient funds';
  return null;
}
