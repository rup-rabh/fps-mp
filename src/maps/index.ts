/**
 * Map registry. Pure data (no Three.js), shared by the client and the Node server.
 * Add a map: create src/maps/<name>.ts exporting a MapData, then list it here.
 */
import type { MapData, MapId } from '../mapData';
import { ARENA } from './arena';
import { ODC_FLOOR } from './odcFloor';
import { ODC2 } from './odc2';
import { SANDSTONE } from './sandstone';
import { COURTYARD } from './courtyard';
import { ALLEYWAY } from './alleyway';
import { FOUNDRY } from './foundry';

export const MAPS: Record<MapId, MapData> = {
  arena: ARENA, odc: ODC_FLOOR, odc2: ODC2, sandstone: SANDSTONE, courtyard: COURTYARD, alleyway: ALLEYWAY, foundry: FOUNDRY,
};
export const MAP_IDS = Object.keys(MAPS) as MapId[];
export const DEFAULT_MAP: MapId = 'arena';

export const isMapId = (v: unknown): v is MapId => typeof v === 'string' && v in MAPS;
export const getMap = (id: MapId): MapData => MAPS[id];

export { ARENA, ODC_FLOOR, ODC2, SANDSTONE, COURTYARD, ALLEYWAY, FOUNDRY };
