import { describe, expect, it } from "vitest";
import { effectChoices } from "./ResponseEffects";

const none = { applied: [], targets: [], indirect_cost: null, recovering: false, halved: false, letter_awards: [] };

describe("effectChoices", () => {
  it("offers an indirect attack only on a general influence action, at its cost", () => {
    expect(effectChoices(none).map((c) => c.kind)).toEqual(["hungry_dead", "crafts", "performance", "overtaxed", "lowered"]);
    const attack = effectChoices({ ...none, indirect_cost: 2 }).find((c) => c.kind === "indirect_attack");
    expect(attack).toMatchObject({ aimed: true, label: "Indirect influence attack: another character loses 2 actions (p. 512)" });
  });

  it("offers lowering any character's background, aimed at one (#1373)", () => {
    expect(effectChoices(none).find((c) => c.kind === "lowered")).toMatchObject({ aimed: true, label: "Lower a background: any character's, for a while (p. 98)" });
  });

  it("offers each letter award the troupe turned on, on the response's own character (#1494)", () => {
    const offered = effectChoices({ ...none, letter_awards: [{ kind: "hide", name: "May hide a letter" }] });
    expect(offered.at(-1)).toEqual({ key: "letter_award:hide", kind: "letter_award", award: "hide", label: "May hide a letter: one letter, until the next cycle opens", aimed: false });
    expect(new Set(offered.map((c) => c.key)).size).toBe(offered.length);
  });

  it("offers what examining a letter found, a forgery only of one that is, once (#1495)", () => {
    const examining = { letter_id: "l", subject: "A favour", shown_sender: "Cora Lind", sender_name: "Agnes Wren", forged_as: "Cora Lind", found: false };
    const offered = effectChoices({ ...none, examining });
    expect(offered.slice(0, 3).map((c) => [c.finding, c.label])).toEqual([
      ["nothing", "Examining “A favour”: nothing found"],
      ["forgery", "Examining “A favour”: it's a forgery"],
      ["writer", "Examining “A favour”: written by Agnes Wren"],
    ]);
    expect(offered[0]).toMatchObject({ kind: "letter_examined", aimed: false });
    const genuine = effectChoices({ ...none, examining: { ...examining, forged_as: null } });
    expect(genuine.filter((c) => c.kind === "letter_examined").map((c) => c.finding)).toEqual(["nothing", "writer"]);
    expect(effectChoices({ ...none, examining: { ...examining, found: true } }).some((c) => c.kind === "letter_examined")).toBe(false);
  });

  it("offers halving the wait only while Resources recover, once", () => {
    expect(effectChoices({ ...none, recovering: true }).map((c) => c.kind)).toContain("recovery");
    expect(effectChoices({ ...none, recovering: true, halved: true }).map((c) => c.kind)).not.toContain("recovery");
  });
});
