/**
 * Boot: renderer + static world, then the lobby decides between
 * Offline Practice (bots) and an online private room.
 */
import * as THREE from 'three';
import './style.css';
import { Game } from './game';
import { loadSettings } from './hud';
import { OfflineMode } from './offlineMode';
import { OnlineMode } from './onlineMode';
import { Lobby, copyInvite, setRoomUrl } from './lobby';
import { LobbyDocs } from './lobbyDocs';
import { MAP_IDS, getMap, isMapId } from './maps';
import { DEFAULT_SETTINGS, sanitizeSettings, type RoomSettings } from './presets';
import { MatchSettingsPanel } from './matchSettingsUi';
import { ChatUi } from './chat';
import { Radar, type RadarInfo } from './radar';

// ---------- Renderer (integrated-GPU friendly) ----------
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.autoClear = false;
renderer.shadowMap.enabled = false;
document.getElementById('app')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const game = new Game(renderer, scene, loadSettings()); // builds the default map (Arena)

const $ = (id: string) => document.getElementById(id) as HTMLElement;
let online: OnlineMode | null = null;
let offlineRules: RoomSettings = { ...DEFAULT_SETTINGS }; // Offline Practice keeps its own rules

// Match Settings: offline changes apply at once; online the host asks the server, which broadcasts them.
const matchPanel = new MatchSettingsPanel({
  rules: () => game.rules,
  editable: () => !online || online.isHost,
  locked: () => (online ? game.rules.locked : []), // offline: everything is yours
  hint: () => (!online ? '' : online.isHost ? '(you are the host)' : '(set by the host)'),
  change(patch) {
    if (online) return online.setSettings(patch);
    offlineRules = sanitizeSettings(patch, offlineRules);
    game.setRules(offlineRules);
    matchPanel.refresh();
  },
});

// Chat: Y = all, U = team (all in FFA / offline). Offline messages only echo locally.
const chat = new ChatUi($('hud'), {
  input: game.input,
  canOpen: () => !!game.mode && game.input.locked,
  teamAvailable: () => !!online && online.matchMode !== 'ffa',
  send: (text, team) => (online ? online.sendChat(text, team) : chat.add({ name: 'You', text })),
});

// Radar: its own rAF (one blit + a few dots), shown only while playing (not in the lobby / ESC menu).
const radar = new Radar($('hud'));
const radarLoop = (t: number) => {
  const mode = game.mode as (typeof game.mode & { radar?(): RadarInfo }) | null;
  radar.setVisible(!!mode && game.input.locked);
  if (mode) radar.frame(t, game.player.pos, game.player.yaw, game.map, mode.radar?.() ?? null, game.util.smokes);
  requestAnimationFrame(radarLoop);
};
requestAnimationFrame(radarLoop);

const lobby = new Lobby({
  offline() {
    lobby.hide();
    online = null;
    game.setRules(offlineRules);
    game.start(new OfflineMode(game));
    setHudVisible(true);
    game.lockPointer();
    refreshMenu();
  },
  join(code, name) {
    lobby.hide();
    game.setRules(DEFAULT_SETTINGS); // until the server's room_settings arrives
    const mode = new OnlineMode(game, code, name);
    mode.onRoomChange = refreshMenu;
    mode.onFatal = (msg) => leaveToLobby(msg);
    mode.onChat = (m) => chat.add({ ...m, color: mode.matchMode !== 'ffa' ? mode.roster.find((r) => r.id === m.id)?.team : null });
    online = mode;
    game.start(mode);
    setHudVisible(true);
    game.lockPointer(); // still inside the Join click, so pointer lock is normally granted
    refreshMenu();
    setTimeout(() => { if (game.mode === mode && !game.input.locked) game.hud.showMenu(true); }, 500); // refused → Resume menu
  },
});

/** In-game HUD only while a mode is running. */
const setHudVisible = (on: boolean) => { $('hud').style.visibility = on ? 'visible' : 'hidden'; };

function leaveToLobby(error: string | null = null): void {
  setHudVisible(false);
  game.stop();
  online = null;
  chat.clear();
  setRoomUrl(null);
  if (document.pointerLockElement) document.exitPointerLock();
  game.hud.showMenu(false);
  lobby.show(error);
}

// ---------- ESC menu ----------
// Pointer unlock shows the menu. Offline the sim pauses; online it keeps running
// and the socket stays connected (see Game.frame / GameMode.pausesOnMenu).
game.input.onLockChange = (locked) => {
  if (!locked && game.mode && chat.swallowUnlock()) { // Esc in the chat box: cancel, no pause menu
    chat.add({ name: '', text: 'Chat closed. Click to resume.', system: true });
    return;
  }
  if (game.mode) game.hud.showMenu(!locked && !game.mode.menuSuppressed); // buy menu owns the cursor
};
$('play').addEventListener('click', () => game.lockPointer());
renderer.domElement.addEventListener('click', () => {
  if (game.mode && !game.input.locked) game.lockPointer();
});
$('leave').addEventListener('click', () => leaveToLobby());
const guide = new LobbyDocs(); // Armory · How to Play · Callout maps · Crosshair (also applies the saved crosshair)
for (const id of ['guideBtn', 'guideBtnMenu']) $(id).addEventListener('click', () => guide.open());
$('roomCopy').addEventListener('click', (e) => {
  if (online) void copyInvite(online.room, e.currentTarget as HTMLElement);
});
$('modeFfa').addEventListener('click', () => online?.setMatchMode('ffa'));
$('modeTdm').addEventListener('click', () => online?.setMatchMode('tdm'));
$('modeDefusal').addEventListener('click', () => online?.setMatchMode('defusal'));
$('switchTeam').addEventListener('click', () => online?.switchTeam());
$('soloTest').addEventListener('click', () => {
  if (!online) return;
  online.setSolo(!online.soloTest);
  setTimeout(refreshMenu, 300); // round state arrives asynchronously
});

// Map selector: offline switches locally (restarting the bots); online only the host may change it.
const mapSelect = $('mapSelect') as HTMLSelectElement;
mapSelect.innerHTML = MAP_IDS.map((id) => `<option value="${id}">${getMap(id).name}</option>`).join('');
mapSelect.addEventListener('change', () => {
  const id = mapSelect.value;
  if (!isMapId(id)) return;
  if (online) return online.setMap(id); // server resets the match and tells everyone
  game.setMap(getMap(id));
  game.start(new OfflineMode(game));
  refreshMenu();
});

function refreshMenu(): void {
  matchPanel.refresh();
  mapSelect.value = game.map.id;
  mapSelect.disabled = !!online && !online.isHost;
  $('mapHint').textContent = online && !online.isHost ? '(host picks)' : online ? '(resets the match)' : '';
  $('roomPanel').style.display = online ? 'block' : 'none';
  $('leave').textContent = online ? 'LEAVE ROOM' : 'QUIT TO LOBBY';
  if (!online) return;
  $('roomCode').textContent = online.room;
  const host = online.isHost;
  for (const [id, m] of [['modeFfa', 'ffa'], ['modeTdm', 'tdm'], ['modeDefusal', 'defusal']] as const) {
    const b = $(id) as HTMLButtonElement;
    b.classList.toggle('active', online.matchMode === m);
    b.disabled = !host;
  }
  $('modeHint').textContent = host ? 'You are the host.' : 'Only the host can change the mode.';
  const team = online.localTeam;
  const dz = online.matchMode === 'defusal';
  const side = (t: string) => (dz ? (t === 'red' ? 'T' : 'CT') : t.toUpperCase());
  $('switchTeam').style.display = online.matchMode !== 'ffa' ? '' : 'none';
  $('switchTeam').textContent = team ? `SWITCH TEAM (you: ${side(team)})` : 'SWITCH TEAM';
  $('soloTest').style.display = dz && host ? '' : 'none';
  $('soloTest').textContent = online.soloTest ? 'STOP 1-PLAYER TEST (back to warmup rules)' : 'START 1-PLAYER TEST ROUND';
}

setHudVisible(false);
lobby.show();

// Dev-only handle for console testing (stripped from production builds).
if (import.meta.env.DEV) {
  Object.assign(window, { __game: { game, lobby, get online() { return online; } } });
}
