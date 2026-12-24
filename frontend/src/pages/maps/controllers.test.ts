import { describe, expect, it } from "vitest";
import type { MapOut, MapPinOut } from "../../api/types";
import { controlledBy, controllers, controlText, flagShapes, flagsOf, onlyControlledBy, type PinControl } from "./controllers";

const kit = { character_id: "c1", name: "Kit", clan: "Toreador", colour: "#e72b99" };
const ann = { character_id: "c2", name: "Ann", clan: null, colour: null };
const voss = { character_id: null, name: "Voss", clan: null, colour: null };
const pin = (id: string, by: PinControl["by"], over: Partial<MapPinOut> = {}) =>
  ({ id, name: id, layer: "locations", location_id: id, when: "now", control: by.length ? { by, since: null } : null, ...over }) as MapPinOut;

describe("who controls a location on the map (#1655)", () => {
  it("says so in words, whoever shares it after, and of one that has ended that they did", () => {
    expect(controlText(pin("a", [kit]))).toBe("Controlled by Kit (Toreador)");
    expect(controlText(pin("a", [kit, ann]))).toBe("Controlled by Kit (Toreador), jointly with Ann");
    expect(controlText(pin("a", [voss], { when: "ended" }))).toBe("Was controlled by Voss");
    expect(controlText(pin("a", []))).toBe("");
  });

  it("flies a flag for each, empty with no clan", () => {
    expect(flagsOf(pin("a", [kit, ann]))).toEqual(["#e72b99", null]);
    expect(flagsOf(pin("a", []))).toEqual([]);
    expect(flagShapes(1).flags).toHaveLength(1);
    expect(flagShapes(2).flags).toHaveLength(2);
  });

  it("lists everyone who controls one once, by name, a character apart from someone named the same", () => {
    const named = { ...voss, name: "Kit" };
    const all = controllers([pin("a", [kit, ann]), pin("b", [voss]), pin("c", [ann]), pin("d", [named]), pin("e", [])]);
    expect(all.map((c) => c.name)).toEqual(["Ann", "Kit", "Kit", "Voss"]);
    expect(controlledBy(pin("d", [named]), "c1")).toBe(false);
  });

  it("shows only one controller's locations, and everything that is no location", () => {
    const map = { areas: [{ id: "x" }], pins: [pin("a", [kit, ann]), pin("b", [voss]), pin("c", []), pin("l", [], { location_id: null })] } as unknown as MapOut;
    const only = (key: string) => onlyControlledBy(map, key).pins.map((p) => p.id);
    expect(only("c2")).toEqual(["a", "l"]);
    expect(only("named:Voss")).toEqual(["b", "l"]);
    expect(onlyControlledBy(map, "c1").areas).toBe(map.areas);
  });
});
