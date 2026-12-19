/**
 * In-game chat, server side. Text is plain data (clients render it with textContent):
 * control characters stripped, whitespace collapsed, trimmed, capped at CHAT_MAX chars;
 * empty messages are dropped. One message per CHAT_GAP_MS per player (spam is dropped,
 * not queued). Team chat only ever reaches sockets on the sender's team, and carries the
 * sender's current callout; in FFA it falls back to all chat.
 */
import { CHAT_GAP_MS, CHAT_MAX, type ClientMsg, type ServerMsg } from '../src/protocol';
import { calloutAt } from '../src/maps/callouts';
import type { Player, RoomCtx } from './combat';

/** Untrusted input → clean single-line text ('' = drop). */
export function cleanChat(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX).trim();
}

export function onChat(ctx: RoomCtx, p: Player, m: Extract<ClientMsg, { t: 'chat' }>): void {
  const text = cleanChat(m.text);
  const now = ctx.now();
  if (!text || now - p.lastChat < CHAT_GAP_MS) return;
  p.lastChat = now;
  const team = m.team === 1 && ctx.mode !== 'ffa';
  const msg: ServerMsg = {
    t: 'chat', id: p.id, name: p.name, text, team: team ? 1 : undefined,
    at: team && p.alive ? calloutAt(ctx.map.id, p.p) || undefined : undefined,
  };
  for (const o of ctx.players.values()) if (!team || o.team === p.team) ctx.send(o, msg);
}
