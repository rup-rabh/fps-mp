/** Start-screen lobby: name, create (Public / Private) / join room, Open Rooms list, offline practice. */
import { ROOM_CODE_RE, makeRoomCode, sanitizeName } from './protocol';
import { joinPrefs } from './networkInterface';
import { RoomList } from './roomList';

const NAME_KEY = 'greybox-fps-name';
/**
 * Shown in-game (net banner) while the room WebSocket handshake is slow / retrying.
 * There is deliberately no pre-join `fetch('/health')`: ad-blockers can block it
 * (net::ERR_BLOCKED_BY_CLIENT). /health exists only for Render's own health check.
 */
export const WAKING_TEXT = 'Waking up game server (up to 40s)...';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export interface LobbyActions {
  join(code: string, name: string): void;
  offline(): void;
}

export function inviteLink(code: string): string {
  return `${location.origin}${location.pathname}?room=${code}`;
}

/** Reflect the current room in the address bar (null clears it). */
export function setRoomUrl(code: string | null): void {
  const url = new URL(location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  history.replaceState(null, '', url);
}

export async function copyInvite(code: string, button: HTMLElement): Promise<void> {
  const link = inviteLink(code);
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(link);
    button.textContent = 'COPIED ✓';
  } catch {
    window.prompt('Copy this invite link:', link); // clipboard blocked (e.g. non-HTTPS LAN address)
  }
  setTimeout(() => { button.textContent = label; }, 1500);
}

export class Lobby {
  private readonly el = $('lobby');
  private readonly nameIn = $<HTMLInputElement>('nameInput');
  private readonly codeIn = $<HTMLInputElement>('codeInput');
  private readonly err = $('lobbyError');
  private readonly created = $('createdPanel');
  private createdCode = '';
  private readonly rooms = new RoomList((code) => this.go(code, false));

  constructor(private readonly actions: LobbyActions) {
    this.nameIn.value = localStorage.getItem(NAME_KEY) ?? '';
    this.nameIn.addEventListener('input', () => localStorage.setItem(NAME_KEY, this.nameIn.value));

    const fromUrl = new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '';
    if (ROOM_CODE_RE.test(fromUrl)) this.codeIn.value = fromUrl;
    this.codeIn.addEventListener('input', () => {
      this.codeIn.value = this.codeIn.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    });
    this.codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.joinTyped(); });

    $('createBtn').addEventListener('click', () => {
      this.createdCode = makeRoomCode();
      setRoomUrl(this.createdCode);
      $('createdCode').textContent = this.createdCode;
      this.created.style.display = 'block';
      $<HTMLInputElement>('pubToggle').checked = this.rooms.canCreatePublic; // public caps reached → private
      this.error(null);
    });
    $('copyCreated').addEventListener('click', (e) => void copyInvite(this.createdCode, e.currentTarget as HTMLElement));
    $('enterCreated').addEventListener('click', () => this.go(this.createdCode, $<HTMLInputElement>('pubToggle').checked));
    $('joinBtn').addEventListener('click', () => this.joinTyped());
    $('offlineBtn').addEventListener('click', () => {
      setRoomUrl(null);
      this.actions.offline();
    });
  }

  show(error: string | null = null): void {
    this.el.style.display = 'flex';
    this.created.style.display = 'none';
    this.error(error);
    this.rooms.start();
  }

  hide(): void {
    this.el.style.display = 'none';
    this.rooms.stop();
  }

  private joinTyped(): void {
    const code = this.codeIn.value.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) return this.error('Room codes are 4 letters, e.g. KOLA.');
    this.go(code, false); // a typed code that doesn't exist yet makes a private room
  }

  /** Join straight away: RoomNetwork reports a slow (cold-start) handshake and retries by itself. */
  private go(code: string, isPublic: boolean): void {
    this.error(null);
    joinPrefs.public = isPublic;
    setRoomUrl(code);
    this.actions.join(code, sanitizeName(this.nameIn.value));
  }

  private error(msg: string | null): void {
    this.err.textContent = msg ?? '';
    this.err.style.display = msg ? 'block' : 'none';
  }
}
