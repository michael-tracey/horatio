import { describe, expect, it } from "vitest";
import type { PlayReference } from "../../api/types";
import { asShown, derangementsLeast, switchesShown, weaknessDerangements } from "./lifted";

/** A switch as the tests need it: its key, whether it is on, and what it is. */
const power = (key: string, on: boolean, more: { weakness?: boolean; lifts_weakness?: boolean } = {}) => ({ key, on, weakness: false, lifts_weakness: false, ...more });

const pool = (total: number) => ({ key: "attack:Brawl", name: "Brawl attack", group: "Combat", parts: [], total, versus: null, adds_willpower: false, willpower_floor: 0, variants: [], notes: [], switched: [] });
const frenzy = (against: number) => ({ parts: [{ label: "Mental", value: 3 }], beast: [], switched_beast: [], switched: [], against: against ? [{ label: "Brujah weakness", value: against }] : [], notes: [] });

const reference = {
  pools: [pool(4)],
  frenzy: frenzy(2),
  notes: ["Lhiannan weakness: -1 to every pool for each night in a city"],
  feeding_notes: ["Giovanni weakness: your bite does 3 damage."],
  weaknesses: [{ name: "Brujah weakness", clan: "Brujah", text: "Quick to rage.", page: "45", notes: [], uses: [] }],
  without_weakness: { pools: [pool(6)], frenzy: frenzy(0), notes: [] },
} as unknown as PlayReference;

describe("a night with no clan weakness (#1218)", () => {
  it("shows the pools, Frenzy and notes with none while the Atra Sacramentum is on", () => {
    const atra = power("Atra Sacramentum", true, { lifts_weakness: true });
    const shown = asShown(reference, [atra]);
    expect(shown.pools[0]!.total).toBe(6);
    expect(shown.frenzy.against).toEqual([]);
    expect(shown.notes).toEqual([]);
    expect(shown.feeding_notes).toEqual([]);
    // The card says it is lifted, so keeps them.
    expect(shown.weaknesses).toHaveLength(1);
  });

  it("leaves them be while it is off, or for a reference kept from before", () => {
    expect(asShown(reference, [power("Atra Sacramentum", false, { lifts_weakness: true })])).toBe(reference);
    const old = { ...reference, without_weakness: undefined };
    expect(asShown(old, [power("Atra Sacramentum", true, { lifts_weakness: true })])).toBe(old);
  });

  it("hides a weakness's own switches meanwhile", () => {
    const tasted = power("Tasted vampire blood", false, { weakness: true });
    const celerity = power("Celerity", false);
    expect(switchesShown([tasted, celerity])).toEqual([tasted, celerity]);
    const atra = power("Atra Sacramentum", true, { lifts_weakness: true });
    expect(switchesShown([tasted, celerity, atra])).toEqual([celerity, atra]);
  });

  it("lets a Malkavian's lasting Derangement trait go", () => {
    const derangements = { least: 1 };
    expect(derangementsLeast({ derangements, powers: [] })).toBe(1);
    expect(derangementsLeast({ derangements, powers: [power("Atra Sacramentum", true, { lifts_weakness: true })] })).toBe(0);
  });

  it("leaves out the derangement named with the clan, and brings it back after", () => {
    const derangements = { weakness: [{ name: "Phobia: water", source: "Malkavian weakness" }] };
    expect(weaknessDerangements({ derangements, powers: [] })).toEqual(derangements.weakness);
    expect(weaknessDerangements({ derangements, powers: [power("Atra Sacramentum", true, { lifts_weakness: true })] })).toEqual([]);
    expect(weaknessDerangements({ derangements, powers: [power("Atra Sacramentum", false, { lifts_weakness: true })] })).toEqual(derangements.weakness);
    // A view kept on the phone from before has none.
    expect(weaknessDerangements({ derangements: {}, powers: [] })).toEqual([]);
  });
});
