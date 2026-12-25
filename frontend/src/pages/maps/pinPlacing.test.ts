import { describe, expect, it } from "vitest";
import type { MapPinOut } from "../../api/types";
import { asked } from "./pinPlacing";

const pin = (over: Partial<MapPinOut>): MapPinOut => ({
  id: "p1",
  layer: "havens",
  location_id: "l1",
  name: "The Belfry",
  x: 0.5,
  y: 0.5,
  venue: false,
  mine: true,
  public: false,
  auto: false,
  placed_from: "",
  locked: false,
  movable: true,
  description: "",
  picture: null,
  pin_type: null,
  details_shown: false,
  quests: [],
  notes: "",
  when: "now",
  faded: 0,
  ...over,
});

describe("what ?place= asks for (#1523)", () => {
  it("moves the location's pin if the viewer may, else places a new one if they may", () => {
    const placeable = [{ location_id: "l2", name: "The Docks", layer: "locations" as const, ended: false }];
    expect(asked({ pins: [pin({})], placeable }, "l1")).toEqual({ what: "move", pinId: "p1", name: "The Belfry" });
    expect(asked({ pins: [pin({ movable: false })], placeable }, "l1")).toBeNull();
    expect(asked({ pins: [], placeable }, "l2")).toEqual({ what: "new", locationId: "l2", name: "The Docks" });
    expect(asked({ pins: [], placeable }, "l3")).toBeNull();
    expect(asked({ pins: [pin({})], placeable }, null)).toBeNull();
  });
});
