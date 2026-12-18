/** Start-screen lobby: name, create / join private room, offline practice. */
import { ROOM_CODE_RE, makeRoomCode, sanitizeName } from './protocol';

const NAME_KEY = 'greybox-fps-name';
const SLOW_MS = 2000; // show the cold-start message after this long
const WAKE_TIMEOUT_MS = 75_000; // give up after this long
const RETRY_MS = 1500;
export const WAKING_TEXT = 'Waking up game server (up to 40s)...';

/** Polls GET /health until it answers 200 (auto-retry), or the timeout passes. */
export async function waitForServer(timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      const res = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (res.ok) return true;
    } catch {
      /* asleep, booting, or network blip: retry */
    }
    await new Promise((r) => setTimeout(r, RETRY_MS));
  }
  return false;
}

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
  private readonly status = $('lobbyStatus');
  private createdCode = '';
  private busy = false;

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
      this.error(null);
    });
    $('copyCreated').addEventListener('click', (e) => void copyInvite(this.createdCode, e.currentTarget as HTMLElement));
    $('enterCreated').addEventListener('click', () => this.go(this.createdCode));
    $('joinBtn').addEventListener('click', () => this.joinTyped());
    $('offlineBtn').addEventListener('click', () => {
      setRoomUrl(null);
      this.actions.offline();
    });
  }

  show(error: string | null = null): void {
    this.el.style.display = 'flex';
    this.created.style.display = 'none';
    this.statusLine(null);
    this.error(error);
  }

  hide(): void {
    this.el.style.display = 'none';
  }

  private joinTyped(): void {
    const code = this.codeIn.value.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) return this.error('Room codes are 4 letters, e.g. KOLA.');
    this.go(code);
  }

  /** Health-check first: a sleeping Render instance can take ~30–50 s to wake. */
  private async go(code: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.setButtons(false);
    this.error(null);
    setRoomUrl(code);
    const slow = setTimeout(() => this.statusLine(WAKING_TEXT), SLOW_MS);
    const ok = await waitForServer(WAKE_TIMEOUT_MS);
    clearTimeout(slow);
    this.statusLine(null);
    this.setButtons(true);
    this.busy = false;
    if (!ok) return this.error('The game server did not respond. Check your connection and try again.');
    this.actions.join(code, sanitizeName(this.nameIn.value));
  }

  private statusLine(text: string | null): void {
    this.status.textContent = text ?? '';
    this.status.style.display = text ? 'block' : 'none';
  }

  private setButtons(enabled: boolean): void {
    for (const id of ['createBtn', 'enterCreated', 'joinBtn', 'offlineBtn']) {
      ($(id) as HTMLButtonElement).disabled = !enabled;
    }
  }

  private error(msg: string | null): void {
    this.err.textContent = msg ?? '';
    this.err.style.display = msg ? 'block' : 'none';
  }
}
