/**
 * Map types — pure data, no Three.js / DOM imports, so the Node game server
 * imports the exact same definitions for collision, hitscan and grenades.
 * The maps themselves live in src/maps/ (registry: src/maps/index.ts).
 *
 * Units: meters. Y is up. Every map is centered on the origin, with the
 * T side toward -Z and the CT side toward +Z. Yaw 0 looks toward -Z.
 */

export type Vec3 = [number, number, number];

export type MapId = 'arena' | 'odc' | 'odc2' | 'sandstone' | 'courtyard' | 'alleyway' | 'foundry';

/** Material tag: picks the merged mesh / texture a box is drawn with (world.ts, materials.ts). */
export type MatId =
  | 'floor' | 'wall' | 'crate' | 'cover' // Arena dev textures
  | 'officeFloor' | 'officeWall' | 'blinds' | 'accentWall' | 'pillar' | 'cubicle' | 'cubicleY' | 'frame'
  | 'desk' | 'monitor' | 'chair' | 'glass' | 'ceiling' | 'ceilingBand' | 'led' | 'door' | 'pompom' // ODC Floor
  | 'clip' // invisible collision volume (desks drawn as decor around it)
  | 'sand' | 'sandstone' | 'stoneStep' | 'wood' | 'roof' // Sandstone
  | 'stucco' | 'terracotta' | 'cobble' | 'crateDark' // Courtyard
  | 'plaster' | 'street' | 'slateRoof' | 'crateOlive' // Alleyway
  | 'concrete' | 'rustSteel' | 'slateWalk' | 'hazard'; // Foundry

/** Axis-aligned box. In `boxes` it is solid (collision, bullets, grenades); in `decor` it is visual only. */
export interface MapBox {
  min: Vec3;
  max: Vec3;
  mat: MatId;
}

/** Axis-aligned trigger volume (no collision): bomb sites, buy zones. */
export interface Zone {
  min: Vec3;
  max: Vec3;
}

export interface SpawnPoint {
  pos: Vec3; // feet position
  yaw: number; // radians, 0 = looking toward -Z
}

export interface BotSpawn {
  pos: Vec3;
  strafeAxis: 'x' | 'z' | null; // null = stationary
  strafeRange: number; // meters either side of pos
  strafeSpeed: number; // peak speed, m/s
}

export interface MapData {
  id: MapId;
  name: string;
  skyColor: number;
  hasCeiling: boolean; // indoor: drop ceiling, no sky
  halfExtents: { x: number; z: number }; // playable bounds (grenades, movement sanity checks)
  boxes: MapBox[]; // solid
  decor: MapBox[]; // visual only: door strips, monitors, LED panels, accent stripes
  tSpawns: SpawnPoint[]; // T / red team (TDM + Defusal)
  ctSpawns: SpawnPoint[]; // CT / blue team
  ffaSpawns: SpawnPoint[];
  playerSpawns: SpawnPoint[]; // Offline Practice
  botSpawns: BotSpawn[]; // Offline Practice targets
  buyZones: { T: Zone; CT: Zone };
  bombSites: { A: Zone; B: Zone };
}
