import { describe, expect, it } from "vitest";
import type { WeaknessDetailOut } from "../../api/types";
import { namedLine } from "../troupe/ClanDerangements";
import { toName } from "./WeaknessDetail";

const detail = (more: Partial<WeaknessDetailOut> & { answer?: string; fixed?: boolean }): WeaknessDetailOut => ({
  weakness: "Malkavian weakness",
  page: "57",
  open: true,
  ...more,
  asked: { kind: "derangement", label: "Derangement", hint: "", answer: more.answer ?? "", fixed: more.fixed ?? false },
});

describe("what the clan's weakness asks the player to name (#1218)", () => {
  it("is the clan's own while it can be named, never the book's", () => {
    const malkavian = detail({});
    expect(toName({ weakness_details: [malkavian] })).toBe(malkavian);
    expect(toName({ weakness_details: [detail({ open: false, answer: "Phobia: water" })] })).toBeUndefined();
    const vizier = detail({ weakness: "Vizier weakness", open: false, fixed: true, answer: "Obsession: unknown knowledge" });
    expect(toName({ weakness_details: [vizier] })).toBeUndefined();
    expect(toName({ weakness_details: [] })).toBeUndefined();
  });

  it("tells staff whether the clan's derangement is named", () => {
    expect(namedLine({ weakness: "Malkavian weakness", named: "" })).toBe("Not yet named for the Malkavian weakness.");
    expect(namedLine({ weakness: "Ravnos weakness", named: "Compulsion: theft" })).toBe("Named for the Ravnos weakness: Compulsion: theft.");
  });
});
