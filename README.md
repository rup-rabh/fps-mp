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

**Room browser and caps** (`server/roomBrowser.ts`). Rooms are Public (listed in the lobby's Open Rooms, `GET /api/rooms`)
or Private (invite link / code only; a typed code that doesn't exist yet makes a private room). Env vars:
`MAX_PUBLIC_ROOMS` (4), `MAX_TOTAL_PLAYERS` (24), `SESSION_BANDWIDTH_MB_CAP` (1500 MB sent since start, HTTP + WS).
Past a cap, public joins get "Public servers full — try again later or play Offline Bots"; private rooms still
work up to the hard limits (200 rooms, 120 players). Maintenance or the bandwidth cap blocks every join.

**Admin** (`/admin`, `server/admin.ts`, `server/adminPage.ts`). Set `ADMIN_TOKEN` in Render's environment
(never commit it). The page asks for it once per tab (sessionStorage) and sends it as a Bearer header.
Without `ADMIN_TOKEN`: in production (`NODE_ENV=production` or Render) every `/api/admin/*` call is 401;
in local dev only localhost may use it, with a warning banner. Shows uptime, rooms (map, mode, players, smoke Ø),
players, MB sent (HTTP / WS) and % of the cap; edits caps and smoke size (default or per room, live),
force-closes a room, broadcasts a banner, and toggles maintenance (blocks joins, closes rooms with no live match).
**Server tuning** (`src/tuning.ts`, applied to every live room and new rooms): per-weapon damage % (AR-7, D-50, P-12, AWP,
knife, HE), recoil randomness (default 35 %: seeded jitter on top of the spray pattern), movement speed (100 %), movement
inaccuracy (default 135 % of the moving / airborne spread tables) and bunny hop (default off: landing from a jump halves
your speed and air control can't push past your take-off speed). **Host permissions** (`server/hostPolicy.ts`): tick which
settings room hosts may change; by default hosts own the match rules + bunny hop, the admin owns damage / speed / inaccuracy /
recoil randomness. Locked settings show greyed out in the host's ESC menu.

## Arsenal

| Slot | Weapon | Notes | Move speed |
|---|---|---|---|
| 1 | AR-7 Rifle | 30 rds, auto, 34 dmg (head ×2) | 0.88× |
| 2 | P-12 Pistol | 12 rds, 26 dmg | 0.96× |
| 2 | D-50 Deagle | 7 / 35 rds, 52 body, 114 head (**1-tap headshot to 32 m**, −2 %/m after, min 50 %); one hard kick, slow 0.55 s reset and extra spread when spammed; Defusal $700 (replaces the P-12) | 0.92× |
| 3 | Knife | Mouse 1 slash 40 (0.4 s) · Mouse 2 stab 65, **backstab 180** (±45° behind, 1.0 s), 2.1 m reach | 1.00× (6.4 m/s) |
| 4 | Utility: Flash → Smoke → HE | Press `4` again to cycle the ones you hold (HUD: `F×2 S×1 H×1`). Free play: 2 flash + 1 smoke + 1 HE per life | 0.96× |
| 5 | AWP | 5 rds, 115 dmg (1-shot), 1.45 s bolt, 3.5 s reload; Mouse 2: 1x → 2x → off | 0.80× / 0.40× scoped |

**Match Settings** (ESC menu; online only the host can change them, everyone else sees them read-only;
a top-right badge shows `CS:GO` / `VALO`). New rooms start on the defaults: CS:GO, recoil on, spatial
sounds on, normal gravity, auto-reload on.

| Preset | Movement | Gunplay |
|---|---|---|
| **CS:GO** (default) | 6.4 m/s, light momentum, instant counter-strafe, crisp air control | Learnable spray: climbs for bullets 1–6, then a repeating horizontal S-curve; tight when under 1.2 m/s |
| **Valorant** | 5.7 m/s, stops almost dead, weak air control, **tagging** (hit → 45 % speed for 0.25 s, decided by the server) | Tighter first shot, fast reset between 2–4 round bursts, seeded sway after bullet 4; rifle Mouse 2 = 1.25× ADS (0.85× fire rate, 0.72× move, −25 % recoil/spread) |

**Audio:** world sounds (other players' shots, knife swings, footsteps, grenade clinks and bangs, C4 beeps / defuse / explosion)
are panned, get quieter *and* deeper with distance, and sound muffled through walls (one ray per sound). Your own gun and the UI stay centred.
Footsteps every 2.2 m while running (> 3.5 m/s); **Shift-walk** (0.54× speed) and crouching are silent. No extra network traffic.

Recoil off = no spray kick and no moving / airborne inaccuracy. Low gravity = 0.55× gravity.
Auto-reload starts 0.25 s after the last round; clicking on an empty mag reloads at once; switching weapons cancels it.

Keys `1`–`5`, scroll wheel, `Q` = previous weapon. Online, a hit on what you *see* shows an instant
white hitmarker + tick; the server's confirmation turns it red (kill) / red + dink (headshot).
The server stays authoritative for HP and kills. Tracers (20 pooled beams) and muzzle flashes are
unlit meshes; there are no dynamic lights.

Flashbang blind (each client, using the server's detonation point): under 24 m with clear line of
sight; looking at it = full white for 1.8 s then a 2.2 s fade with ear ringing; turned more than 90°
away = 0.4 s flash; behind a wall = nothing.

Grenades share one bounce model (server and clients agree on where they land; `server/utility.ts`,
`src/utilityRules.ts`, `src/utilityVisuals.ts`):
- **Smoke** pops 1.4 s after the throw (or once it settles): an opaque 3.6 m cloud for 15 s, synced as one
  `{ id, x, y, z, expiresAt }` event. One merged low-poly mesh, no lights or particles; it grows on pop and
  fades over the last 2 s. Inside it the screen greys out; it also hides enemies from the radar.
- **HE** goes off after 1.8 s: low boom, short screen shake, flat flash ring. The server deals 98 at the
  centre, falling linearly to 0 at 6.5 m, and −65 % if a wall blocks the line to your chest. No team damage
  in TDM / Defusal.

**Viewmodels** (`src/viewmodelBuilder.ts`): every weapon is boxes + cylinders, vertex-coloured and merged
into one draw call (+ the muzzle flash): wood-stocked AR-7 with a curved mag, steel Deagle, compact P-12,
olive AWP with a scope, knife, and colour-coded canisters (blue flash, grey smoke, olive HE).
**F** inspects for 2.2 s (long guns tilt side to side, knife / pistols flip over); firing, reloading or
switching cancels it. **Q** = previous weapon.

**Visuals** (ESC → Match Settings; the host picks, everyone in the room gets the same):
| Tier | Guns | Extras |
|---|---|---|
| Minimal | flat greybox | no decals, shells, fog or inspect |
| Light (default) | detailed | F inspect, bullet decals (pool of 40), headshot dink |
| Heavy | detailed | Light + brass shells (pool of 24) + distance fog on outdoor maps |
| Custom | per flag | Detailed Guns / F Inspect / Bullet Decals / Brass Shells / Outdoor Fog (ticking one switches to Custom) |

## Bomb Defusal (`DEFUSAL`)

Host picks **BOMB DEFUSAL** in the ESC room panel. Red = **T**, blue = **CT**. Match length is a host
setting (ESC → Match Settings → DEFUSAL LENGTH): **Quick FT5**, **Short FT7** (default) or **Full FT13**.
Sides (and money) swap after `roundsToWin − 1` rounds (4 / 6 / 12); changing the length restarts the
match. The match-end board shows for 6 s, then a new match starts. Everyone starts each round on their
side's fixed spawns.

- **Rounds:** 5 s freeze (look + buy, no moving/shooting) → 1:55 live, no respawns → 4 s result banner.
  T win: all CTs dead or the C4 explodes. CT win: all Ts dead (C4 not planted), defuse, or time runs out.
- **C4:** a random T spawns with it (HUD `C4` badge). Hold **E** for 3.2 s inside site A (left lane) or
  B (right lane); you can't move while planting. Dropped on death as a glowing box; any T within 1.5 m picks it up.
  Planted → the top clock becomes a 40 s fuse with a blinking LED and faster beeps.
  CTs hold **E** within 2 m for 10 s (5 s with a kit) to defuse; releasing E or walking away cancels.
- **Economy:** $800 at the start of each half, Pistol + Knife. Kill $300, knife kill $1500, plant $300,
  round win $3250, loss $1900 (+$500 per loss in a row, max $3400), cap $16000.
  **B** (freeze time or the first 15 s of the round, in your spawn's buy zone): `1` AR-7 $2700 · `2` AWP $4750 ·
  `3` D-50 Deagle $700 · `4` Flashbang $200 (max 2) · `5` Smoke $300 (max 1) · `6` HE $300 (max 1) ·
  `7` Defuse Kit $400 (CT only). Survivors keep their gear; the dead lose it.
- **Match end:** a 6 s banner shows the winning side, the **MVP** (most kills; plants, then fewer deaths
  break ties) and the best K/D (`server/matchStats.ts`, `src/mvpBanner.ts`).
  The menu opens without releasing the mouse (keys only, no shooting while open); press Esc for a cursor
  to click instead. A "Press B to Buy" tag shows while you can buy; pressing B elsewhere explains why not.
- **Spectating:** dead players watch alive teammates in first person; Mouse 1 / Mouse 2 switch.
- **Warmup:** until both sides have a player, people respawn freely and rounds don't count. Host can press
  **START 1-PLAYER TEST ROUND** to play rounds alone (anyone may defuse in test rounds).

Server: `server/defusal.ts` (round loop, economy, buy), `server/bomb.ts` (C4), `server/actions.ts`
(state/shot/throw handlers). Client: `src/defusalClient.ts`, `src/hudDefusal.ts`, `src/buyMenu.ts`,
`src/spectate.ts`, `src/c4.ts`, `src/bombsites.ts`. Shared rules: `src/defusalRules.ts`.

## Maps

Pick the map in the ESC menu (**Map** dropdown): offline it switches at once; online only the host can
change it, which resets the match / round and respawns everyone on the new map.

| Map | Style | Notes |
|---|---|---|
| **Arena** | Symmetric 3-lane greybox | The original map, unchanged. |
| **ODC Floor** | Indoor office (44 × 36 m) | Modelled on a real ODC floor (`src/maps/odcFloor.ts`): rows of hollow 4-seat cubicle pods built by `addCubiclePod()` (thin 2.2 m grey-blue / mustard partitions, walk-in seats with 0.75 m desks for crouch cover, monitors, chairs, some 1.15 m half-height ends), staggered white pillars, a horizontal and a vertical main passage, Site A in a frosted-glass conference room by the yellow wall, Site B in a bench bay along the window blinds. Drop ceiling at 3.8 m with flat LED panels. T spawn at the entry door (north), CT at the ODC exit (south), placed so neither spawn sees the other. |
| **ODC 2 (8L: Andy's Town)** | Indoor office (60 × 50 m) | Drawn from the floor sketch (`src/maps/odc2.ts`): enclosed 4-seat cubicle bays built by `addCubicleBay()` (2.9 m walls, taller than a jumping player's eye, L-shaped corner desks, open middle, 1.6 m doorways, some pass-through), Big Glass Wall of blinds on the west, mustard wall on the east, 3.6 m central corridor and 4 m horizontal passage with staggered pillars. Site A is the frosted-glass meeting room at the NE wing's inner corner; Site B is the bench bay along the NW glass wall. CTs spawn in the north corridor, Ts in the south lobby: no sight line between the two lobbies, even jumping. |
| **Sandstone** | Outdoor desert (52 × 48 m) | Dust2-style 3 lanes from T spawn (south): A Long (double-door choke) up stairs onto the raised Site A; Mid (offset doors) with stairs up to the Catwalk overlooking A; roofed B Tunnels into the Site B courtyard. CT spawn north-east. Plan in `src/maps/sandstone.ts`. |
| **Courtyard** | Sunlit Mediterranean plaza (56 × 50 m) | Original 3-lane mid-control map. T spawn east: south A Main with a wide ramp into Site A and side stairs onto the 1.5 m A Walkway; open Mid Plaza (pillar + crates) with a Connector to A and a Short Lane to B; north roofed hall (3.6 m) climbing to a balcony that drops into Site B. CT spawn west: 1.2 m CT Window over mid, arch steps onto A, two doorways into B. |
| **Foundry (Secret Passages)** | Industrial compound (58 × 52 m) | Original map, 1 m grid painted from named rectangles (`src/maps/foundry.ts`). Four secret routes: a crouch-only **Vent** (1.35 m ceiling) from Mid to Site A; the **Underpass**, stairs down to −2.4 m under Mid and up into B Lower; the **Catwalk**, 2.4 m deck over Site B with a one-way drop hatch; and the **Control Room**, a 1.5 m windowed overlook between Mid and CT spawn with two stairways. CT north, T south; no spawn sight line, even jumping. |
| **Alleyway** | Tight plaster streets (50 × 46 m) | Original vertical-choke map. T spawn south-west: narrow stepped Ramp Street with a half wall into the Fountain Yard (Site B); zig-zag Mid Street to The Split (roofed arch to the CT yard, or stairs up to the A Balcony); South Street → covered Apartments → stairs up to the covered Gallery over the Market Square (Site A: truck, Cellar cubby). CT spawn north-east. |

Edit Sandstone, Courtyard or Alleyway by changing their ASCII rows: `src/maps/grid.ts` merges same-material tiles into big boxes
and derives spawns, buy zones and bomb sites from the `T` / `S` / `A` / `B` tiles (then run `npm run test:maps`).
Movement auto-steps up ledges up to 0.35 m (stairs) and snaps down them; anything taller blocks.
Rendering merges all boxes per material (Arena 4, Sandstone 5, Courtyard 4, Alleyway 5, ODC / ODC 2 17 meshes) with no dynamic lights.

## Tests

```
npm run test:math     # flash blind / grenade bounce / backstab / move speed (no server)
npm run test:defusal  # full simulated Defusal match on a fake clock (no server)
npm run test:tactical # callouts on every map, fair FFA/team spawns, FT5/7/13 halftime + win, chat limits + team isolation, radar fairness
npm run test:arsenal2 # Deagle price/mag/1-tap HS/falloff/slow reset, smoke timing + radar block + veil, HE falloff + wall cut + server AoE, slot 4 cycling, host-only visual tier, MVP
npm run test:netcode  # binary codec + size, delta/keyframes, 200 ms rewind cap, fire-rate + teleport guards, Defusal privacy, gzip/immutable HTTP
npm run test:audio    # spatial mix: pan, distance gain + tone, wall occlusion, front/back; footstep strides; voice cap + cleanup
npm run test:presets  # auto-reload, CS:GO spray / Valorant burst reset + ADS + decel, recoil off, low gravity, host-only room_settings
npm run test:tuning   # tuning defaults / validation, recoil jitter, inaccuracy, speed + guard, bunny hop off, damage, host locks, admin tuning, accents
npm run test:release  # drops / auto-pickup / E swap / inheritance / halftime $800, round cues, smokeRadius range + radar + veil,
                      # Foundry vent / hatch / underpass / control room walked with the real controller, spawn LOS, callouts;
                      # room browser public-only, caps, maintenance, bandwidth cap, admin 401 / dev-localhost / telemetry / controls
npm run test:maps     # every map: spawns/zones clear, ODC / ODC 2 sight lines (incl. jumping), walk-in seats/bays, 1.3 m aisles, stairs, grenades, map switch; Courtyard / Alleyway: every stair walked, full reachability, no spawn sight lines incl. jumping, flashbangs off roofs
npm start             # then, in another terminal:
npm run test:server   # AWP one-shot, knife slash/stab/backstab/reach, flashbang timing + limit
```

## Tactical HUD
- **Radar** (`src/radar.ts`, top-left, turns with you): the map's walls, low cover, raised floors, glass and
  bomb-site outlines are baked once per map; each frame is one rotated blit + dots. It only shows what you
  could know: teammates always; enemies while you have a direct line of sight or for 1.2 s after they fire;
  the planted C4 to everyone (blinking); a carried / dropped C4 to Ts only (or to a CT who can see the
  dropped bomb). Hidden in the lobby and the ESC menu.
- **Callouts** (`src/maps/callouts.ts`): named zones on every map (e.g. ODC: Conference Room, Big Glass,
  Main Passage, Yellow Wall, Andy's Corner). Your current one shows under the radar; team chat carries it.
- **Fair spawns** (`server/spawns.ts`): FFA picks the spawn farthest from alive enemies that none of them can
  see (or stand next to). TDM / Defusal start everyone on fixed team spawns; TDM respawns use an unwatched
  team spawn, else a safe spot on the team's half.
- **Chat** (`src/chat.ts`, `server/chat.ts`): max 120 chars, 1 message/s per player, plain text only;
  team chat is sent only to the sender's team. The last 5 lines fade out after 7 s.

## Controls
WASD move · Shift walk · Space jump · Ctrl or C crouch · Mouse1 fire · R reload · 1–5 / wheel / Q weapons · F inspect ·
Tab scoreboard · Esc menu (sensitivity, volume, room/mode, leave, Guide) · Defusal: hold E plant/defuse, B buy,
G drop your gun, E pick up / swap a floor gun (walk over one to take it when that slot is empty) ·
**Y** all chat · **U** team chat (all chat in FFA). Enter sends, Esc cancels (click the game to resume).
Browsers reserve Ctrl+W, so use C to crouch while holding W.

## Netcode
- Local movement is 100% client-predicted (same fixed 60 Hz controller as offline).
- Hot path is binary (`src/binaryProtocol.ts`), everything else JSON. Client moves: 13 bytes at
  20 Hz (cm positions, 10⁻⁴ rad angles, crouch/scoped/moving flags, weapon slot). Snapshots: 6-byte
  header + 13 bytes per player, keyed by a 0–15 `slot` from the roster. Players whose quantized
  state didn't change are left out (dead players are sent once); a full keyframe goes out every
  20 ticks and on every join / respawn. A 10-player keyframe is ~136 B vs ~1.5 KB of JSON; an idle
  room costs 6 B per tick.
- The server resamples every player from a lag-comp ring at `now − 50 ms`, so samples are evenly
  spaced. Clients render an adaptive `clamp(jitter×2 + 25, 50, 140)` ms behind that (`netClock.ts`),
  lerped, with up to 50 ms of coasting if a packet is late.
- Rooms live in memory (`Map<code, GameRoom>`); when the last socket leaves, the room's timers
  are cleared and it is deleted. Dead sockets are dropped by a 30 s ws ping heartbeat.
- Ping = min of the last 5 ping/pong round trips (sent every 2 s from a timer, stamped in the
  socket handler), so frame hitches on slow laptops don't inflate it.
- Shots: the client ray-casts against what it sees and reports `{origin, dir, target, part}`.
  The server checks fire rate (≥ 0.88 × the weapon cooldown, `server/guards.ts`), origin vs last
  known eye position and world occlusion. It then rewinds the target to what the shooter saw:
  `now − clamp(rtt/2 + interp, 0, 200 ms)` (`server/lagComp.ts`, hitboxes inflated 0.25 m).
- Movement guard: a move further than `6.4 m/s × 1.3 × dt + 0.6 m` is refused and the client
  is snapped back (`pos`). Spawns, round resets and map changes get 1 s of trust.
- Defusal privacy: loadouts and cash go only to their owner; CTs are never told who carries the C4.
- HTTP: `.js/.css/.html/.svg` are pre-gzipped in memory at startup (`server/static.ts`);
  `/assets/*` is `immutable` for a year, `index.html` is `no-cache`. Sockets use TCP_NODELAY.
- Server owns HP, kills/deaths, teams, 3 s respawns (furthest spawn from enemies), host + mode.
- Online, Esc only unlocks the pointer: the simulation and socket keep running. Offline practice pauses.

## Files
| File | Role |
|---|---|
| `server/index.ts` | Node `http` + `ws`: `/health`, `/api/rooms`, `/admin`, `/ws/<CODE>` rooms, static `dist/` with SPA fallback. |
| `server/roomBrowser.ts`, `server/admin.ts`, `server/adminPage.ts` | Room registry, caps, telemetry, maintenance; admin API + auth; admin page. |
| `server/drops.ts`, `src/dropsVisuals.ts` | Weapon drops / pickup / swap (server); floor guns + `[E]` prompt (client). |
| `src/tuning.ts`, `src/tuningUi.ts`, `server/hostPolicy.ts` | Damage / recoil randomness / speed / inaccuracy / bunny hop; ESC block; what hosts may change. |
| `src/teamColors.ts`, `server/teamColors.ts` | Team primary colour + a random per-player accent (shoulder band, helmet stripe, name, scoreboard), unique in the team. |
| `src/roundCues.ts` | Halftime / pistol round / last round / match point banners, bomb announcements, side badge. |
| `src/lobbyDocs.ts`, `src/armoryData.ts`, `src/crosshairConfig.ts`, `src/roomList.ts` | Field Guide modal (Armory, How to Play, Callout maps, Crosshair); weapon notes + recoil SVG; crosshair settings; lobby Open Rooms. |
| `server/gameRoom.ts` | One in-memory room: roster, HP, respawns, FFA/TDM/Defusal, cleanup (injectable clock for tests). |
| `render.yaml` | Render Blueprint (free web service, Singapore). |
| `src/protocol.ts` | Shared message types, room codes, constants. |
| `src/mapData.ts` | Map types (pure data, shared with the server). |
| `src/maps/` | Map registry (`index.ts`), `arena.ts`, `odcFloor.ts`, `sandstone.ts`, `courtyard.ts`, `alleyway.ts`, ASCII grid parser `grid.ts` (Sandstone, Courtyard, Alleyway), box helpers `boxKit.ts` and office props `odcProps.ts` (ODC maps), `odc2.ts`. |
| `src/materials.ts` | Procedural canvas textures + materials per map material tag. |
| `src/hitscan.ts`, `src/hitboxes.ts` | Ray-vs-AABB and head/body hitbox layout (shared with server). |
| `src/weaponDefs.ts` | Weapon stats (shared with server). |
| `src/presets.ts`, `src/recoil.ts` | Room settings + CS:GO / Valorant movement and gunplay presets (shared with server); spray patterns + spread math. |
| `src/spatialMath.ts`, `src/synth.ts`, `src/footsteps.ts` | Spatial mix (pan, rolloff, distance lowpass, 1-ray occlusion, reach per sound); Web Audio primitives + capped spatial voices; stride-based footsteps. |
| `src/matchSettingsUi.ts`, `src/viewmodelRig.ts` | ESC-menu Match Settings panel; first-person viewmodel scene + animation. |
| `src/viewmodels.ts`, `src/viewmodelBuilder.ts` | Greybox models + pose / inspect; detailed merged vertex-coloured models. |
| `src/inventory.ts` | What you carry: ammo, grenade counts, Defusal loadout, slot 2 / 4 cycling. |
| `src/utilityRules.ts`, `server/utility.ts`, `src/utilityVisuals.ts`, `src/grenades.ts` | Smoke / HE rules (shared); server grenade queue + HE damage; client clouds, veil, ring, shake, flash blind; projectiles. |
| `src/visualTiers.ts`, `src/fxPool.ts` | Visual tier table; pooled decals, shells, fog, dink. |
| `server/matchStats.ts`, `src/mvpBanner.ts` | Per-match kills / deaths / plants → MVP banner. |
| `src/playerController.ts` | 60 Hz movement + AABB sliding collision. |
| `src/game.ts` | Mode-agnostic core loop: player, weapons, render, `GameMode` interface. |
| `src/offlineMode.ts` | Offline Practice with 5 bots (`src/bots.ts`). |
| `src/onlineMode.ts` | Room client: state streaming, server events, death/respawn. |
| `src/networkInterface.ts` | `RoomNetwork` (native WebSocket, auto-reconnect, min-filtered ping) + offline stub. |
| `src/remotePlayers.ts` | Interpolated team-colored remote players with name tags. |
| `src/lobby.ts`, `src/hud.ts`, `src/hudMulti.ts` | Lobby (+ cold-start wake check), HUD/ESC menu, killfeed/scoreboard/damage/death UI. |
| `src/weapons.ts`, `src/world.ts`, `src/audio.ts`, `src/input.ts` | Viewmodel + firing, per-material merged map world, synth SFX, input. |
