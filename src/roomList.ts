/**
 * Lobby "Open Rooms" list: GET /api/rooms (public rooms only — private rooms are never listed),
 * refreshed on show, on the Refresh button and every 10 s while the lobby is open.
 * Also shows the server notice / maintenance line. Values are written with textContent.
 */
export interface OpenRoom {
  code: string; mapName: string; mode: string; preset: string; players: number; maxPlayers: number; inProgress: boolean;
}
interface RoomsInfo { rooms: OpenRoom[]; notice: string; maintenance: boolean; canCreatePublic: boolean }

const MODE_NAMES: Record<string, string> = { ffa: 'Free-for-all', tdm: 'Team DM', defusal: 'Bomb Defusal' };
const PRESET_NAMES: Record<string, string> = { csgo: 'CS:GO', valorant: 'Valorant' };

export class RoomList {
  private readonly list = document.getElementById('openRooms')!;
  private readonly status = document.getElementById('openRoomsStatus')!;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Last answer: false when the server says a new public room would be refused. */
  canCreatePublic = true;

  constructor(private readonly join: (code: string) => void) {
    document.getElementById('refreshRooms')!.addEventListener('click', () => void this.refresh());
  }

  start(): void {
    void this.refresh();
    if (!this.timer) this.timer = setInterval(() => void this.refresh(), 10_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async refresh(): Promise<void> {
    let info: RoomsInfo;
    try {
      const r = await fetch('/api/rooms', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      info = (await r.json()) as RoomsInfo;
    } catch {
      this.list.replaceChildren();
      this.status.textContent = 'Room list unavailable (server waking up?) — you can still join by code.';
      return;
    }
    this.canCreatePublic = info.canCreatePublic;
    this.list.replaceChildren(...info.rooms.map((r) => this.row(r)));
    const lines: string[] = [];
    if (info.maintenance) lines.push('Server in maintenance — joins are paused. Offline Bots still work.');
    if (info.notice) lines.push(info.notice);
    if (!info.rooms.length) lines.push('No public rooms right now — create one!');
    else if (!info.canCreatePublic) lines.push('Public servers full: new public rooms are paused.');
    this.status.textContent = lines.join(' · ');
  }

  private row(r: OpenRoom): HTMLElement {
    const el = document.createElement('div');
    el.className = 'openRoom';
    const text = document.createElement('div');
    const top = document.createElement('b');
    top.textContent = `${r.code} · ${r.mapName}`;
    const sub = document.createElement('small');
    sub.textContent = `${MODE_NAMES[r.mode] ?? r.mode} · ${PRESET_NAMES[r.preset] ?? r.preset} · ${r.players}/${r.maxPlayers}${r.inProgress ? ' · in progress' : ''}`;
    text.append(top, sub);
    const btn = document.createElement('button');
    btn.textContent = r.players >= r.maxPlayers ? 'FULL' : 'JOIN';
    btn.disabled = r.players >= r.maxPlayers;
    btn.addEventListener('click', () => this.join(r.code));
    el.append(text, btn);
    return el;
  }
}
