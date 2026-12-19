/**
 * Boot: renderer + static world, then the lobby decides between
 * Offline Practice (bots) and an online private room.
 */
import * as THREE from 'three';
import './style.css';
import { MAP } from './mapData';
import { buildWorld } from './world';
import { Game } from './game';
import { loadSettings } from './hud';
import { OfflineMode } from './offlineMode';
import { OnlineMode } from './onlineMode';
import { Lobby, copyInvite, setRoomUrl } from './lobby';

// ---------- Renderer (integrated-GPU friendly) ----------
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.autoClear = false;
renderer.shadowMap.enabled = false;
document.getElementById('app')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
buildWorld(scene, MAP);
const game = new Game(renderer, scene, loadSettings());

const $ = (id: string) => document.getElementById(id) as HTMLElement;
let online: OnlineMode | null = null;

const lobby = new Lobby({
  offline() {
    lobby.hide();
    online = null;
    game.start(new OfflineMode(game));
    setHudVisible(true);
    game.lockPointer();
    refreshMenu();
  },
  join(code, name) {
    lobby.hide();
    const mode = new OnlineMode(game, code, name);
    mode.onRoomChange = refreshMenu;
    mode.onFatal = (msg) => leaveToLobby(msg);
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
  setRoomUrl(null);
  if (document.pointerLockElement) document.exitPointerLock();
  game.hud.showMenu(false);
  lobby.show(error);
}

// ---------- ESC menu ----------
// Pointer unlock shows the menu. Offline the sim pauses; online it keeps running
// and the socket stays connected (see Game.frame / GameMode.pausesOnMenu).
game.input.onLockChange = (locked) => {
  if (game.mode) game.hud.showMenu(!locked);
};
$('play').addEventListener('click', () => game.lockPointer());
renderer.domElement.addEventListener('click', () => {
  if (game.mode && !game.input.locked) game.lockPointer();
});
$('leave').addEventListener('click', () => leaveToLobby());
$('roomCopy').addEventListener('click', (e) => {
  if (online) void copyInvite(online.room, e.currentTarget as HTMLElement);
});
$('modeFfa').addEventListener('click', () => online?.setMatchMode('ffa'));
$('modeTdm').addEventListener('click', () => online?.setMatchMode('tdm'));
$('switchTeam').addEventListener('click', () => online?.switchTeam());

function refreshMenu(): void {
  $('roomPanel').style.display = online ? 'block' : 'none';
  $('leave').textContent = online ? 'LEAVE ROOM' : 'QUIT TO LOBBY';
  if (!online) return;
  $('roomCode').textContent = online.room;
  const host = online.isHost;
  for (const [id, m] of [['modeFfa', 'ffa'], ['modeTdm', 'tdm']] as const) {
    const b = $(id) as HTMLButtonElement;
    b.classList.toggle('active', online.matchMode === m);
    b.disabled = !host;
  }
  $('modeHint').textContent = host ? 'You are the host.' : 'Only the host can change the mode.';
  const team = online.localTeam;
  $('switchTeam').style.display = online.matchMode === 'tdm' ? '' : 'none';
  $('switchTeam').textContent = team ? `SWITCH TEAM (you: ${team.toUpperCase()})` : 'SWITCH TEAM';
}

setHudVisible(false);
lobby.show();

// Dev-only handle for console testing (stripped from production builds).
if (import.meta.env.DEV) {
  Object.assign(window, { __game: { game, lobby, get online() { return online; } } });
}
