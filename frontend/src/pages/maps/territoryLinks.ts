/*
 * Addresses between the feeding territories' list and the map (#1623), by the territory's
 * id: they hold when its shape is drawn again, and can be bookmarked and shared.
 */

/** A territory's row on the list (FeedingTerritories). */
export const territoryRow = (territoryId: string) => `territory-${territoryId}`;
export const territoryRowLink = (troupeId: string, territoryId: string) => `/troupes/${troupeId}/feeding-territories#${territoryRow(territoryId)}`;

/** The map at the territory, with its card open. */
export const showTerritoryLink = (troupeId: string, mapId: string, territoryId: string) => `/troupes/${troupeId}/map?map=${mapId}&territory=${territoryId}`;
/** The map with staff drawing the territory's shape. */
export const drawTerritoryLink = (troupeId: string, mapId: string, territoryId: string) => `/troupes/${troupeId}/map?map=${mapId}&draw=${territoryId}`;
/** The map with a downtime cycle's feeding on it (#1626), for staff. */
export const cycleFeedingOnMap = (troupeId: string, cycleId: string) => `/troupes/${troupeId}/map?feeding=${cycleId}`;
