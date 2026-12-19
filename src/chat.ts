/**
 * Lightweight in-game chat. Y = all chat, U = team chat (all chat in FFA / offline).
 *
 * The pointer stays locked while typing: the input box takes the keyboard and Input.typing
 * mutes movement, firing, weapon keys and B (buy). Enter sends and closes; Esc cancels.
 * (Esc also makes the browser release pointer lock: `swallowUnlock()` keeps that from opening
 * the pause menu — a click on the game resumes.) Every message is rendered with textContent,
 * never HTML. Up to 5 recent lines, each fading out after 7 s.
 */
import { CHAT_MAX, type Team } from './protocol';
import type { Input } from './input';

export const CHAT_LINES = 5;
export const CHAT_SHOW_MS = 7000;
const FADE_MS = 600;

export interface ChatLine { name: string; text: string; team?: 1; at?: string; color?: Team | null; system?: boolean }

export interface ChatHost {
  input: Input;
  canOpen(): boolean; // a mode is running and the pointer is locked
  teamAvailable(): boolean; // TDM / Defusal online
  send(text: string, team: boolean): void;
}

export class ChatUi {
  private readonly log = document.createElement('div');
  private readonly box = document.createElement('div');
  private readonly tag = document.createElement('span');
  private readonly field = document.createElement('input');
  private team = false;
  private cancelledAt = -Infinity;

  constructor(parent: HTMLElement, private readonly host: ChatHost) {
    this.log.className = 'chatLog';
    this.box.className = 'chatBox';
    this.field.maxLength = CHAT_MAX;
    this.field.autocomplete = 'off';
    this.field.spellcheck = false;
    this.box.append(this.tag, this.field);
    parent.append(this.log, this.box);
    this.box.style.display = 'none';
    // Capture phase: runs before Input's window listener, so Y / U never reach the game.
    addEventListener('keydown', (e) => this.onKey(e), true);
  }

  get isOpen(): boolean { return this.box.style.display !== 'none'; }

  open(team: boolean): void {
    if (this.isOpen || !this.host.canOpen()) return;
    this.team = team && this.host.teamAvailable();
    this.tag.textContent = this.team ? 'TEAM:' : 'ALL:';
    this.tag.className = this.team ? 'team' : '';
    this.box.style.display = '';
    this.field.value = '';
    this.host.input.typing = true;
    this.host.input.clear(); // drop held W / mouse button: you stop where you are
    this.field.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.isOpen) return;
    this.box.style.display = 'none';
    this.field.blur();
    this.host.input.typing = false;
    this.host.input.clear();
  }

  /** Pointer lock was lost. True when that came from Esc in the chat box (no pause menu). */
  swallowUnlock(): boolean {
    const mine = this.isOpen || performance.now() - this.cancelledAt < 500;
    if (this.isOpen) this.close();
    return mine;
  }

  /** Show one message (already cleaned by the server; rendered as text). */
  add(m: ChatLine): void {
    const row = document.createElement('div');
    row.className = 'chatRow';
    if (m.system) {
      row.classList.add('system');
      row.textContent = m.text;
    } else {
      if (m.team === 1) row.append(span('[TEAM] ', 'team'));
      row.append(span(m.name, m.color ? `name ${m.color}` : 'name'));
      if (m.at) row.append(span(` @ ${m.at.toUpperCase()}`, 'at'));
      row.append(span(': ', ''), span(m.text, 'text'));
    }
    this.log.append(row);
    while (this.log.childElementCount > CHAT_LINES) this.log.firstElementChild?.remove();
    setTimeout(() => row.classList.add('fade'), CHAT_SHOW_MS - FADE_MS);
    setTimeout(() => row.remove(), CHAT_SHOW_MS);
  }

  clear(): void {
    this.close();
    this.log.replaceChildren();
  }

  private onKey(e: KeyboardEvent): void {
    if (this.isOpen) {
      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault();
        const text = this.field.value.replace(/\s+/g, ' ').trim();
        if (text) this.host.send(text, this.team);
        this.close();
      } else if (e.code === 'Escape') {
        e.preventDefault();
        this.cancelledAt = performance.now();
        this.close();
      }
      e.stopPropagation(); // typing never drives the game
      return;
    }
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code !== 'KeyY' && e.code !== 'KeyU') return;
    if (!this.host.canOpen()) return;
    e.preventDefault(); // the opening key isn't typed into the box
    e.stopPropagation();
    this.open(e.code === 'KeyU');
  }
}

function span(text: string, cls: string): HTMLSpanElement {
  const s = document.createElement('span');
  if (cls) s.className = cls;
  s.textContent = text;
  return s;
}
