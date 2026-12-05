import { describe, expect, it } from "vitest";
import { frenzyNumbers } from "./frenzy";

const mental = (value: number) => ({ label: "Mental", value });

describe("resisting frenzy with the player's numbers", () => {
  it("is Mental + Willpower now against 10 + Beast traits", () => {
    expect(frenzyNumbers({ parts: [mental(3)], beast: [], switched_beast: [] }, 6, 2, { name: "Humanity", value: 5 })).toEqual({
      pool: 9,
      against: 12,
      counted: 2,
      poolParts: "Mental 3 + Willpower 6",
      againstParts: "10 + Beast traits 2",
    });
  });

  it("adds 5 at Humanity 2 or less, but not on a path", () => {
    expect(frenzyNumbers({ parts: [mental(3)], beast: [], switched_beast: [] }, 4, 1, { name: "Humanity", value: 2 }).against).toBe(16);
    expect(frenzyNumbers({ parts: [mental(3)], beast: [], switched_beast: [] }, 4, 1, { name: "Path of Night", value: 2 }).against).toBe(11);
  });

  it("counts what merits and flaws add, and the Beast traits they count, never below none", () => {
    const calm = { parts: [mental(4), { label: "Calm Heart", value: 3 }], beast: [{ label: "Calm Heart", value: -2 }], switched_beast: [] };
    const you = frenzyNumbers(calm, 5, 1, null);
    expect([you.pool, you.against]).toEqual([12, 10]);
    expect(you.poolParts).toBe("Mental 4 + Calm Heart 3 + Willpower 5");
    expect(you.againstParts).toBe("10 + Beast traits 1 − Calm Heart 2");
    expect(frenzyNumbers({ parts: [mental(4)], beast: [{ label: "Short Fuse", value: 1 }], switched_beast: [] }, 5, 3, null).against).toBe(14);
  });
});

describe("what a switch adds to resisting (#1218)", () => {
  it("counts the Followers of Set's -2 only while in bright light", () => {
    const light = { switch: "In bright light", label: "Followers of Set weakness", value: -2, others: [] };
    const resist = { parts: [mental(3)], beast: [], switched_beast: [], switched: [light] };
    expect(frenzyNumbers(resist, 5, 2, null).pool).toBe(8);
    const lit = frenzyNumbers(resist, 5, 2, null, ["In bright light"]);
    expect(lit.pool).toBe(6);
    expect(lit.poolParts).toBe("Mental 3 − Followers of Set weakness 2 + Willpower 5");
  });

  it("counts Mental as a switch on changes it, as Resisting Mental powers does (#1283)", () => {
    const horrid = { switch: "Horrid Form", label: "Mental (Horrid Form)", value: -3, attribute: "Mental", most: null, others: [] };
    const steal = { switch: "Steal the Mind", label: "Mental (Steal the Mind)", value: 3, attribute: "Mental", most: null, others: [] };
    const resist = { parts: [mental(7)], beast: [], switched_beast: [], switched: [horrid, steal] };
    expect(frenzyNumbers(resist, 4, 1, null).pool).toBe(11);
    const form = frenzyNumbers(resist, 4, 1, null, ["Horrid Form"]);
    expect(form.pool).toBe(8);
    expect(form.poolParts).toBe("Mental (Horrid Form) 4 + Willpower 4");
    expect(frenzyNumbers(resist, 4, 1, null, ["Horrid Form", "Steal the Mind"]).poolParts).toBe("Mental (Horrid Form), Mental (Steal the Mind) 7 + Willpower 4");
  });
});

describe("Beast traits that count while a power is on (#822)", () => {
  const heart = { switch: "Heart removed", label: "Heart of Darkness", value: -1, others: [] };

  it("counts Heart of Darkness's one fewer only while the heart is out", () => {
    const resist = { parts: [mental(3)], beast: [], switched_beast: [heart] };
    expect(frenzyNumbers(resist, 5, 2, null).against).toBe(12);
    const out = frenzyNumbers(resist, 5, 2, null, ["Heart removed"]);
    expect(out.against).toBe(11);
    expect(out.againstParts).toBe("10 + Beast traits 2 − Heart of Darkness 1");
  });

  it("reads a view kept on the phone from before, without them", () => {
    expect(frenzyNumbers({ parts: [mental(3)], beast: [] } as never, 5, 2, null, ["Heart removed"]).against).toBe(12);
  });
});

describe("clan weaknesses (#1197)", () => {
  it("makes resisting harder for a Brujah by the core book, without counting Beast traits", () => {
    const brujah = { parts: [mental(3)], beast: [], switched_beast: [], against: [{ label: "Brujah weakness", value: 2 }] };
    const you = frenzyNumbers(brujah, 5, 1, null);
    expect([you.against, you.counted]).toEqual([13, 1]);
    expect(you.againstParts).toBe("10 + Beast traits 1 + Brujah weakness 2");
  });

  it("counts Beast traits for a Brujah by Volume 2's reading, so one with none can frenzy", () => {
    const brujah = { parts: [mental(3)], beast: [{ label: "Brujah weakness", value: 2 }], switched_beast: [] };
    const you = frenzyNumbers(brujah, 5, 0, null);
    expect([you.against, you.counted]).toEqual([12, 2]);
    expect(you.againstParts).toBe("10 + Beast traits 0 + Brujah weakness 2");
  });

  it("counts an Assamite's tasted blood only while it's switched on", () => {
    const assamite = { parts: [mental(3)], beast: [], switched_beast: [{ switch: "Tasted vampire blood", label: "Assamite weakness", value: 2, others: [] }] };
    expect(frenzyNumbers(assamite, 5, 1, null).against).toBe(11);
    expect(frenzyNumbers(assamite, 5, 1, null, ["Tasted vampire blood"]).against).toBe(13);
  });
});
