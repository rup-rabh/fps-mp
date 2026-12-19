/** Server side of teamColors.ts: keep each player's accent unique within their team (or the room, in FFA). */
import { pickAccent } from '../src/teamColors';
import type { MatchMode } from '../src/protocol';
import type { Player } from './combat';

/** The player's accent index; (re)picked at random if unset or now shared with a teammate (team switch). */
export function accentFor(players: Iterable<Player>, p: Player, mode: MatchMode): number {
  const taken = new Set<number>();
  for (const o of players) if (o !== p && o.accent !== undefined && (mode === 'ffa' || o.team === p.team)) taken.add(o.accent);
  if (p.accent === undefined || taken.has(p.accent)) p.accent = pickAccent(taken);
  return p.accent;
}
