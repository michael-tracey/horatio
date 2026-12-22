import { describe, expect, it } from "vitest";
import openapi from "../../../openapi.json";
import { PIN_TYPE_KEYS, PIN_TYPES, pinTypeName } from "./pinTypes";

describe("types of pin (#1608)", () => {
  it("are the server's, in its order", () => {
    const pin = openapi.components.schemas.MapPinOut.properties.pin_type as { anyOf: { enum?: string[] }[] };
    expect(PIN_TYPE_KEYS).toEqual(pin.anyOf.find((a) => a.enum)?.enum);
  });

  it("each have words and an icon of their own", () => {
    const all = Object.values(PIN_TYPES);
    expect(new Set(all.map((t) => t.label)).size).toBe(18);
    expect(new Set(all.map((t) => t.icon)).size).toBe(18);
    for (const { icon } of all) expect(icon).toMatch(/^M[\d\sMmLlHhVvCcAaZz.,-]+$/);
    expect(pinTypeName("bar")).toBe("Bar or club");
    expect(pinTypeName(null)).toBe("");
  });
});
