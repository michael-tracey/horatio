import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";

/**
 * The troupe's optional features (#783), each switched on and off in the header of its own
 * card in Setup (#1515), beside the settings it unlocks. Switched off, a feature's tabs are
 * hidden, and what was recorded is kept for when it's on again.
 */
export type FeatureKey =
  "boons" | "blood_bonds" | "nominations" | "remembrances" | "court_history" | "chronicle" | "quests" | "feeding" | "golconda" | "item_expiry" | "production";

/** Whether a feature is on. */
export function featureOn(troupe: TroupeOut, key: FeatureKey): boolean {
  switch (key) {
    case "boons":
      return troupe.boons;
    case "blood_bonds":
      return (troupe.blood_bonds ?? "off") !== "off";
    case "nominations":
      return troupe.player_nominations;
    case "remembrances":
      return troupe.remembrances;
    case "court_history":
      return troupe.court_history_players;
    case "chronicle":
      return troupe.chronicle_players;
    case "quests":
      return troupe.quests_enabled;
    case "feeding":
      return (troupe.feeding ?? "book") !== "off";
    case "golconda":
      return troupe.golconda_enlightened;
    case "item_expiry":
      return troupe.items_expire;
    case "production":
      return !!troupe.downtime_production;
  }
}

/** Switches a feature on or off, through the same endpoint as its settings card. */
export async function setFeature(troupe: TroupeOut, key: FeatureKey, on: boolean): Promise<unknown> {
  const path = { params: { path: { troupe_id: troupe.id } } };
  switch (key) {
    case "boons":
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/boon-ledger", {
          ...path,
          body: { on },
        }),
      );
    case "blood_bonds":
      // Switched on, staff keep the bonds; the other ways are in its card.
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/blood-bonds", {
          ...path,
          body: { setting: on ? "staff" : "off" },
        }),
      );
    case "nominations":
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/player-nominations", {
          ...path,
          body: { on },
        }),
      );
    case "remembrances":
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/remembrances", {
          ...path,
          body: { on },
        }),
      );
    case "court_history":
      return unwrap(
        api.PATCH("/api/troupes/{troupe_id}", {
          ...path,
          body: { court_history_players: on },
        }),
      );
    case "chronicle":
      return unwrap(
        api.PATCH("/api/troupes/{troupe_id}", {
          ...path,
          body: { chronicle_players: on },
        }),
      );
    case "quests":
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/quest-settings", {
          ...path,
          body: {
            enabled: on,
            requests_per_cycle: troupe.quest_requests_per_cycle,
          },
        }),
      );
    case "feeding":
      // Its options are kept, and come back with it.
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/feeding", {
          ...path,
          body: {
            feeding: on ? "book" : "off",
            resonance: troupe.feeding_resonance,
            territories: troupe.feeding_territories,
            rack: troupe.feeding_rack,
          },
        }),
      );
    case "golconda":
      return unwrap(api.PUT("/api/troupes/{troupe_id}/golconda", { ...path, body: { on } }));
    case "item_expiry":
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/item-expiry", {
          ...path,
          body: { on },
        }),
      );
    case "production":
      return unwrap(
        api.PUT("/api/troupes/{troupe_id}/production", {
          ...path,
          body: { on },
        }),
      );
  }
}
