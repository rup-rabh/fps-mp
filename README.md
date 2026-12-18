# Greybox FPS Prototype

CS-style browser FPS: Vite + TypeScript + Three.js on the client, one Node.js process
(`http` + `ws`) serving both the built client and the WebSocket game rooms. Hosted on
Render's free web service in Singapore. No physics engine.

## Local dev (two terminals)

```
npm install
npm run dev:server   # terminal 1: Node game server on :8787 (tsx watch, restarts on edits)
npm run dev          # terminal 2: Vite + HMR on :5173, proxies /ws and /health → :8787
```

Two-tab test: open http://localhost:5173, enter a name, **Create Room → Copy Invite Link →
Enter Room**, then paste the link into a second tab (or another browser) and **Join Room**.
Each tab is a separate player.

Production-like run (single port, exactly what Render runs):

```
npm run build        # typecheck + vite build → dist/ + esbuild server → server-dist/
npm start            # http://localhost:8787
```

Other machines on your LAN: use `http://<your-ip>:5173/?room=CODE` (the copy button falls back
to a prompt there, because the clipboard API needs HTTPS or localhost).

## Deploy to Render

Push the repo to GitHub, then in Render: **New → Blueprint** and pick the repo. `render.yaml`
creates a free `web` service in `singapore` with `npm install && npm run build` /
`npm start` and `/health` as the health check. Render sets `PORT`; the server binds `0.0.0.0`.

Free instances sleep after 15 min idle and take ~30–50 s to wake. The lobby health-checks
`/health` before joining and shows "Waking up game server (up to 40s)..." after 2 s while it
retries; in-game, the socket auto-reconnects (1 s → 5 s backoff) with the same banner.

## Controls
WASD move · Shift walk · Space jump · Ctrl or C crouch · Mouse1 fire · R reload · 1/2/Q weapons ·
Tab scoreboard · Esc menu (sensitivity, volume, room/mode, leave).
Browsers reserve Ctrl+W, so use C to crouch while holding W.

## Netcode
- Local movement is 100% client-predicted (same fixed 60 Hz controller as offline).
- Client sends its transform at 20 Hz (every 3rd simulation tick). The room broadcasts 20 Hz
  snapshots stamped with each player's state arrival time; remote players render 120 ms in the
  past, lerped between those samples, with up to 50 ms of coasting if a packet is late.
- Rooms live in memory (`Map<code, GameRoom>`); when the last socket leaves, the room's timers
  are cleared and it is deleted. Dead sockets are dropped by a 30 s ws ping heartbeat.
- Ping = min of the last 5 ping/pong round trips (sent every 2 s from a timer, stamped in the
  socket handler), so frame hitches on slow laptops don't inflate it.
- Shots: the client ray-casts against what it sees and reports `{origin, dir, target, part}`.
  The server checks fire rate, origin vs last known eye position, world occlusion, and re-casts
  against the target's last 600 ms of positions (hitboxes inflated 0.25 m) before applying damage.
- Server owns HP, kills/deaths, teams, 3 s respawns (furthest spawn from enemies), host + mode.
- Online, Esc only unlocks the pointer: the simulation and socket keep running. Offline practice pauses.

## Files
| File | Role |
|---|---|
| `server/index.ts` | Node `http` + `ws`: `/health`, `/ws/<CODE>` rooms, static `dist/` with SPA fallback. |
| `server/gameRoom.ts` | One in-memory room: roster, HP, hit validation, respawns, FFA/TDM, cleanup. |
| `render.yaml` | Render Blueprint (free web service, Singapore). |
| `src/protocol.ts` | Shared message types, room codes, constants. |
| `src/mapData.ts` | 3-lane map AABBs + offline/TDM/FFA spawns (pure data, shared with server). |
| `src/hitscan.ts`, `src/hitboxes.ts` | Ray-vs-AABB and head/body hitbox layout (shared with server). |
| `src/weaponDefs.ts` | Weapon stats (shared with server). |
| `src/playerController.ts` | 60 Hz movement + AABB sliding collision. |
| `src/game.ts` | Mode-agnostic core loop: player, weapons, render, `GameMode` interface. |
| `src/offlineMode.ts` | Offline Practice with 5 bots (`src/bots.ts`). |
| `src/onlineMode.ts` | Room client: state streaming, server events, death/respawn. |
| `src/networkInterface.ts` | `RoomNetwork` (native WebSocket, auto-reconnect, min-filtered ping) + offline stub. |
| `src/remotePlayers.ts` | Interpolated team-colored remote players with name tags. |
| `src/lobby.ts`, `src/hud.ts`, `src/hudMulti.ts` | Lobby (+ cold-start wake check), HUD/ESC menu, killfeed/scoreboard/damage/death UI. |
| `src/weapons.ts`, `src/world.ts`, `src/audio.ts`, `src/input.ts` | Viewmodel + firing, greybox world, synth SFX, input. |
