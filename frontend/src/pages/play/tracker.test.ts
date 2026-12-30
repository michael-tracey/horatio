import { describe, expect, it } from "vitest";
import type { PlayView } from "../../api/types";
import { afterSending, applyChange, incapacitated, itemsGoing, latestUndoable, loadQueue, makeTap, memberDown, saveQueue, tapId, tapsToast, tapToast, withPending, type Tap } from "./tracker";
import { amountsOf, usingTaps, waivedBy } from "./UsePower";

function view(overrides: Partial<PlayView> = {}): PlayView {
  return {
    character_id: "c1",
    character_name: "Agnes",
    player_name: "Jane",
    kind: "pc",
    assigned_to_you: false,
    soothed: false,
    blood_name: "Blood",
    panels: { beast: true, frenzy: true, morality: true, generation: true, feed: true },
    splat: "vampire",
    tabs: ["sheet", "tracker", "pools", "status", "equipment"],
    clan: "Brujah",
    sect: "Camarilla",
    generation: 1,
    blood_per_turn: 1,
    herd: 2,
    blood: { value: 10, most: 10, start: 10 },
    retainers: [],
    summons: [],
    blood_usual: 10,
    half_blood: false,
    willpower: { value: 6, most: 6, start: 6 },
    health: {
      levels: [
        { name: "Healthy", boxes: 3 },
        { name: "Injured", boxes: 3 },
        { name: "Incapacitated", boxes: 3 },
      ],
      marks: [],
      stamina_focus: false,
    },
    morality: { name: "Humanity", value: 5, rating: 5 },
    beast: { value: 0, most: 5, start: 0 },
    derangements: { value: 0, most: 3, start: 0, least: 0, flaws: [], weakness: [], temporary: [] },
    expendables: [{ key: "trait:backgrounds/Herd/", name: "Herd", detail: "", group: "Backgrounds", uses: 2, left: 2, counter_id: null, owed: 0 }],
    equipment: [],
    stock_items: [],
    stock_members: [],
    equipped: [],
    influence: [],
    powers: [],
    forms: 1,
    game: null,
    log: [],
    effects: [],
    effects_made: [],
    conditions: [],
    charges: [],
    beast_from: [],
    flaws: { beast: [], hurts: [], healing: [], retests: [], reminders: [] },
    ...overrides,
  };
}

/** A Sabbat vampire's switch that lifts her clan weakness for the night (#1218). */
const ATRA: PlayView["powers"][number] = {
  key: "Atra Sacramentum",
  name: "Atra Sacramentum",
  origin: "Sabbat ritus",
  form: false,
  combines: [],
  page: "pp. 438-439",
  changes: [],
  notes: [],
  added: [],
  health: [],
  attributes: [],
  focuses: [],
  blood_per_turn: 0,
  blood_half: false, blood_extra: 0, blood_over: false,
  on: false,
  options: [],
  picked: [],
  qualities: [],
  fixed: [],
  turned_on: 0,
  kept: false,
  normal_form_only: false,
  counts_as_form: false,
  disciplines: [],
  waives: [],
  weakness: false,
  lifts_weakness: true,
  option_picks: [],
  paused: false,
  foreign: false,
  target: "self",
};

const at = (minute: number) => new Date(Date.UTC(2026, 9, 17, 20, minute));
const change = (tracker: string, amount: number, minute: number, damage: "normal" | "aggravated" | null = null) =>
  makeTap({ kind: "change", tracker, amount, damage }, "g1", at(minute));

const ELITE = "trait:backgrounds/Influences: The Elite/";

function withElite(): PlayView {
  return view({
    expendables: [{ key: ELITE, name: "Influences: The Elite", detail: "", group: "Backgrounds", uses: 3, left: 3, counter_id: null, influence: "elite", owed: 0 }],
    influence: [
      {
        action_kind: "influence_elite",
        type: "elite",
        rating: 3,
        held: ["News Media"],
        options: ["News Media"],
        actions: [{ key: "no_party_crashers", name: "No Party Crashers", label: "5: No Party Crashers", level: 5, conflict: false }],
      },
    ],
  });
}

describe("influence spends", () => {
  it("read as the server reads them, with the details given", () => {
    const tap = makeTap(
      { kind: "change", tracker: ELITE, amount: -1, influence: { action: "no_party_crashers", specialization: "News Media", purpose: "To secure the Weather" } },
      "g1",
      at(1),
    );
    const shown = withPending(withElite(), [tap]);

    expect(shown.expendables[0]!.left).toBe(2);
    expect(shown.log[0]!.text).toBe("Elite: 5: No Party Crashers (News Media), To secure the Weather");
  });

  it("say when the details are still to come, and how many uses one spend took", () => {
    const shown = withPending(withElite(), [makeTap({ kind: "change", tracker: ELITE, amount: -2 }, "g1", at(1))]);

    expect(shown.log[0]!.text).toBe("Elite ×2: details to come");
  });

  it("read as any other counter where there is no troupe to log them in", () => {
    const shown = withPending({ ...withElite(), influence: [] }, [makeTap({ kind: "change", tracker: ELITE, amount: -1 }, "g1", at(1))]);

    expect(shown.log[0]!.text).toBe("Influences: The Elite 3 → 2");
  });
});

describe("withPending", () => {
  it("shows taps not yet sent on top of the server's view, newest first", () => {
    const shown = withPending(view(), [change("blood", -1, 1), change("trait:backgrounds/Herd/", -1, 2)]);

    expect(shown.blood.value).toBe(9);
    expect(shown.expendables[0]!.left).toBe(1);
    expect(shown.log.map((e) => e.text)).toEqual(["Herd 2 → 1", "Blood 10 → 9"]);
    expect(shown.log.every((e) => e.pending)).toBe(true);
  });

  it("names a Stock NPC's resource as its kind does, in Blood's place", () => {
    const shown = withPending(view({ blood_name: "Rage" }), [change("blood", -3, 1)]);

    expect(shown.blood.value).toBe(7);
    expect(shown.log[0]!.text).toBe("Rage 10 → 7");
  });

  it("never goes below nothing or above the most", () => {
    const shown = withPending(view(), [change("willpower", 3, 1), change("blood", -15, 2)]);

    expect(shown.willpower.value).toBe(6);
    expect(shown.blood.value).toBe(0);
  });

  it("keeps Derangement traits between 0 (1 for a Malkavian) and 3", () => {
    const shown = withPending(view(), [change("derangements", 2, 1), change("derangements", 2, 2)]);
    expect(shown.derangements.value).toBe(3);
    expect(shown.log.map((e) => e.text)).toEqual(["Derangement traits 2 → 3", "Derangement traits 0 → 2"]);

    const malkavian = view({ derangements: { value: 3, most: 3, start: 3, least: 1, flaws: [], weakness: [], temporary: [] } });
    expect(withPending(malkavian, [change("derangements", -3, 1)]).derangements.value).toBe(1);
  });

  it("lets a Malkavian go to none while her weakness is lifted, and brings her 1 back after (#1218)", () => {
    const malkavian = view({ derangements: { value: 1, most: 3, start: 1, least: 1, flaws: [], weakness: [], temporary: [] }, powers: [ATRA] });
    const lifted = [change("power:Atra Sacramentum", 1, 1), change("derangements", -1, 2)];
    expect(withPending(malkavian, lifted).derangements.value).toBe(0);
    expect(withPending(malkavian, [...lifted, change("power:Atra Sacramentum", -1, 3)]).derangements.value).toBe(1);
  });

  it("counts a waiting tap, and undoes a sent one, made on a merit's Retainer before it was saved (#1585)", () => {
    const pool = (value: number, most: number) => ({ value, most, start: most });
    const was = "retainer:from:Ardent Companion";
    const rex = { key: "retainer:r1", was: ["retainer:r0", was], name: "Rex", animal: true, health: pool(6, 7), blood: pool(5, 5) };
    const waiting = withPending(view({ retainers: [rex] }), [change(`${was}/health`, -1, 1), change("retainer:r1/health", -1, 2)]);
    expect(waiting.retainers[0]!.health.value).toBe(4);
    expect(waiting.log.map((e) => e.text)).toEqual(["Rex: health 5 → 4", "Rex: health 6 → 5"]);

    const sent = { ...waiting.log[1]!, before: 7, after: 6, text: "Rex: health 7 → 6", pending: false };
    const undone = withPending(view({ retainers: [rex], log: [sent] }), [makeTap({ kind: "undo", undoes: sent.id }, "g1", at(3))]);
    expect(undone.retainers[0]!.health.value).toBe(7);
    expect(undone.log[0]!.text).toBe("Undid: Rex: health 7 → 6");
  });

  it("adds a temporary derangement offline, and removes one the server has", () => {
    const fire = makeTap({ kind: "change", tracker: "derangement:d1", amount: 1, derangement: { name: "Phobia: fire", source: "Voice of Madness" } }, "g1", at(1));
    const added = withPending(view(), [fire]);
    expect(added.derangements.temporary).toEqual([{ key: "derangement:d1", name: "Phobia: fire", source: "Voice of Madness", held: true }]);
    expect(added.log[0]!.text).toBe("Temporary derangement added: Phobia: fire, from Voice of Madness");

    const saved = view({ derangements: { value: 0, most: 3, start: 0, least: 0, flaws: [], weakness: [], temporary: [{ key: "derangement:d2", name: "Paranoia", source: "", held: true }] } });
    const removed = withPending(saved, [change("derangement:d2", -1, 2)]);
    expect(removed.derangements.temporary[0]!.held).toBe(false);
    expect(removed.log[0]!.text).toBe("Temporary derangement removed: Paranoia");
    expect(saved.derangements.temporary[0]!.held).toBe(true);
  });

  it("marks health in order and heals the kind asked for", () => {
    const shown = withPending(view(), [change("health", 7, 1, "normal"), change("health", 1, 2, "aggravated"), change("health", -1, 3, "normal")]);

    expect(shown.health.marks).toEqual(["normal", "normal", "normal", "normal", "normal", "normal", "aggravated"]);
    expect(incapacitated(shown)).toBe(true);
    expect(incapacitated(view())).toBe(false);
  });

  it("leaves the server's view as it was", () => {
    const server = view();
    withPending(server, [change("blood", -1, 1), change("health", 1, 1, "normal")]);

    expect(server.blood.value).toBe(10);
    expect(server.health.marks).toEqual([]);
  });

  it("skips a waiting tap that a waiting undo takes back", () => {
    const spent = change("blood", -2, 1);
    const undo = makeTap({ kind: "undo", undoes: spent.id }, "g1", at(2));
    const shown = withPending(view(), [spent, undo]);

    expect(shown.blood.value).toBe(10);
    expect(shown.log.map((e) => [e.text, e.undone])).toEqual([
      ["Undid: Blood 10 → 8", false],
      ["Blood 10 → 8", true],
    ]);
  });

  it("takes back what a saved tap changed when undoing it offline", () => {
    const saved = view({
      blood: { value: 8, most: 10, start: 10 },
      log: [
        {
          id: "t1",
          kind: "change",
          tracker: "blood",
          amount: -2,
          damage: null,
          before: 10,
          after: 8,
          text: "Blood 10 → 8",
          note: "",
          happened_at: at(1).toISOString(),
          actor_name: "Jane",
          by_staff: false,
          undone: false,
          undoes: null,
          upkeep: false,
        },
      ],
    });
    const shown = withPending(saved, [makeTap({ kind: "undo", undoes: "t1" }, "g1", at(2))]);

    expect(shown.blood.value).toBe(10);
    expect(shown.log[1]!.undone).toBe(true);
    expect(latestUndoable(shown.log)).toBeUndefined();
  });
});

describe("items given or discarded (#282)", () => {
  const give = makeTap({ kind: "change", tracker: "item:i1", amount: -1, equipment: { to_character_id: "c2", item_name: "Silver Dagger", to_name: "Bram" } }, null);
  const discard = makeTap({ kind: "change", tracker: "item:i2", amount: -1, note: "Into the river", equipment: { to_character_id: null, item_name: "Hunting rifle", to_name: "" } }, null);

  it("read in the log, and change no tracker", () => {
    const shown = withPending(view(), [give, discard]);
    expect(shown.log.map((e) => e.text)).toEqual(["Discarded Hunting rifle", "Gave Silver Dagger to Bram"]);
    expect(shown.blood).toEqual(view().blood);
    expect(itemsGoing(shown.log)).toEqual(new Set(["i1", "i2"]));
  });

  it("come back to the tab when undone before they are sent", () => {
    const shown = withPending(view(), [give, discard, makeTap({ kind: "undo", undoes: give.id }, null)]);
    expect(shown.log[0]!.text).toBe("Undid: Gave Silver Dagger to Bram");
    expect(itemsGoing(shown.log)).toEqual(new Set(["i2"]));
  });
});

describe("items equipped (#306)", () => {
  const item = (id: string, name: string, kind: string, hands: number | null = null) => ({ id, name, kind, hands, modifiers: [] });
  const items = [item("i1", "Silver Dagger", "melee", 1), item("i2", "Flak Vest", "protective"), item("i3", "Chain Mail", "protective")];
  const equip = (id: string, amount = 1, minute = 0) => makeTap({ kind: "change", tracker: `equip:${id}`, amount }, null, at(minute));

  it("show at once, with what each puts away, kept for Undo", () => {
    const shown = withPending(view({ equipment: items, equipped: ["i2"] }), [equip("i1"), equip("i3", 1, 1)]);
    expect(shown.equipped).toEqual(["i1", "i3"]);
    expect(shown.log.map((e) => e.text)).toEqual(["Equipped Chain Mail: took off Flak Vest (one worn at a time)", "Equipped Silver Dagger"]);
    const dagger = equip("i1");
    const undone = withPending(view({ equipment: items }), [dagger, makeTap({ kind: "undo", undoes: dagger.id }, null, at(2))]);
    expect(undone.equipped).toEqual([]);
  });

  it("go once given or discarded", () => {
    const give = makeTap({ kind: "change", tracker: "item:i1", amount: -1, equipment: { to_character_id: "c2", item_name: "Silver Dagger", to_name: "Bram" } }, null, at(1));
    const shown = withPending(view({ equipment: items, equipped: ["i1", "i2"] }), [give]);
    expect(shown.equipped).toEqual(["i2"]);
    expect(shown.equipment.map((i) => i.name)).toEqual(["Flak Vest", "Chain Mail"]);
  });
});

describe("a group of Stock NPCs (#1056)", () => {
  const member = (number: number) => ({ number, name: `Member ${number}`, marks: [] as string[], blood: { value: 10, most: 10, start: 10 }, struck: false, tracks: [] });
  const group = () =>
    view({
      npc_form: "stock",
      stock: { count: 3, item_members: {}, stats: { health: 2 } } as unknown as PlayView["stock"],
      stock_members: [member(1), member(2), member(3)],
    });

  it("marks each member's health apart, up to the stat block's levels, as the server does", () => {
    const shown = withPending(group(), [change("member:2/health", 1, 1, "normal"), change("member:3/health", 5, 2, "aggravated"), change("member:1/blood", -2, 3)]);

    expect(shown.stock_members.map((m) => [m.marks, m.blood.value])).toEqual([
      [[], 8],
      [["normal"], 10],
      [["aggravated", "aggravated"], 10],
    ]);
    expect(shown.log.map((e) => e.text)).toEqual(["Member 1: Blood 10 → 8", "Member 3: took 5 aggravated (0 → 2 marked)", "Member 2: took 1 normal (0 → 1 marked)"]);
    // The group's own health is no one's.
    expect(shown.health.marks).toEqual([]);
  });

  it("knows no member past the count", () => {
    const shown = withPending(group(), [change("member:4/health", 1, 1, "normal")]);

    expect(shown.log[0]!.text).toBe("Member 4: took 1 normal (not on the sheet now)");
    expect(shown.stock_members.every((m) => m.marks.length === 0)).toBe(true);
  });

  it("strikes a member off by hand and brings it back, as the server does (#1075)", () => {
    const strike = change("member:2/struck", 1, 1);
    const shown = withPending(group(), [strike, change("member:2/struck", 1, 2), change("member:3/struck", 1, 3), change("member:3/struck", -1, 4)]);

    expect(shown.stock_members.map((m) => m.struck)).toEqual([false, true, false]);
    // Out of the fight with every level left.
    expect(shown.stock_members.map((m) => memberDown(shown, m))).toEqual([false, true, false]);
    expect(shown.stock_members[1]!.marks).toEqual([]);
    expect(shown.log.map((e) => e.text)).toEqual(["Member 3: back in the fight", "Member 3: struck off", "Member 2: struck off", "Member 2: struck off"]);
    expect(withPending(group(), [strike, makeTap({ kind: "undo", undoes: strike.id }, "g1", at(2))]).stock_members[1]!.struck).toBe(false);
    expect(tapToast(withPending(group(), []), strike)).toBe("Member 2 struck off");
    expect(tapToast(shown, change("member:2/struck", -1, 5))).toBe("Member 2 back in the fight");
    expect(withPending(group(), [change("member:4/struck", 1, 1)]).log[0]!.text).toBe("Member 4: struck off (not on the sheet now)");
  });

  it("says in the toast which member took it", () => {
    expect(tapToast(withPending(group(), []), change("member:2/health", 1, 1, "aggravated"))).toBe("Member 2 took 1 aggravated · 1/2 marked");
    expect(tapToast(withPending(group(), []), change("member:3/blood", -1, 1))).toBe("Member 3 spent 1 Blood · 9/10");
  });
});

describe("numbers staff set on an NPC (#1691)", () => {
  const track = (value: number) => ({ key: "track:a1", name: "Armour", value, most: 3, start: 3 });
  const numbers = { tracks: [{ id: "a1", name: "Armour", boxes: 3 }] } as unknown as PlayView["numbers"];

  it("taps and undoes an extra track, as the server does", () => {
    const armour = { key: "track:a1", name: "Armour", detail: "", group: "Extra tracks", uses: 3, left: 3, counter_id: null, owed: 0 };
    const wolf = view({ numbers, expendables: [armour] });
    const hit = change("track:a1", -1, 1);
    const shown = withPending(wolf, [hit, change("track:a1", -5, 2)]);
    expect(shown.expendables[0]!.left).toBe(0);
    expect(shown.log.map((e) => e.text)).toEqual(["Armour 2 → 0", "Armour 3 → 2"]);
    expect(withPending(wolf, [hit, makeTap({ kind: "undo", undoes: hit.id }, "g1", at(2))]).expendables[0]!.left).toBe(3);
    expect(tapToast(withPending(wolf, []), hit)).toBe("Armour −1 · 2 of 3 left");
  });

  it("taps a named member's own tracks and Willpower apart", () => {
    const member = (number: number, name: string) => ({ number, name, marks: [], blood: { value: 5, most: 5, start: 5 }, struck: false, willpower: { value: 2, most: 2, start: 2 }, tracks: [track(3)] });
    const group = view({ numbers, npc_form: "stock", stock_members: [member(1, "Bramble"), member(2, "Member 2")] });
    const shown = withPending(group, [change("member:1/track:a1", -1, 1), change("member:2/willpower", -1, 2), change("member:1/track:b2", -1, 3)]);
    expect(shown.stock_members.map((m) => [m.tracks[0]!.value, m.willpower!.value])).toEqual([
      [2, 2],
      [3, 1],
    ]);
    expect(shown.log.map((e) => e.text)).toEqual(["Bramble: An extra track −1", "Member 2: Willpower 2 → 1", "Bramble: Armour 3 → 2"]);
    // The server's view is left as it was.
    expect(group.stock_members[0]!.tracks[0]!.value).toBe(3);
    expect(tapToast(withPending(group, []), change("member:1/track:a1", -1, 1))).toBe("Bramble: Armour −1 · 2/3");
    expect(tapToast(withPending(group, []), change("member:2/willpower", -1, 1))).toBe("Member 2 spent 1 Willpower · 1/2");
  });
});

describe("latestUndoable", () => {
  it("is the newest tap not undone and not itself an undo", () => {
    const shown = withPending(view(), [change("blood", -1, 1), makeTap({ kind: "note", note: "fed at the club" }, "g1", at(2))]);

    expect(latestUndoable(shown.log)?.text).toBe("Note");
  });

  it("leaves Retainer upkeep alone (#442)", () => {
    const upkeep = {
      id: "u1",
      kind: "change",
      tracker: "blood",
      amount: -2,
      damage: null,
      before: 10,
      after: 8,
      text: "Retainer upkeep: −2 Blood (Bocephus)",
      note: "",
      happened_at: at(0).toISOString(),
      actor_name: "Jane",
      by_staff: false,
      undone: false,
      undoes: null,
      upkeep: true,
    };
    expect(latestUndoable([upkeep])).toBeUndefined();
    const shown = withPending(view({ log: [upkeep] }), [change("blood", -1, 1)]);
    expect(latestUndoable(shown.log)?.text).not.toContain("Retainer upkeep");
  });
});

describe("tapToast (#358)", () => {
  it("says what a tap did and where the tracker stands, worded apart from the log", () => {
    const shown = withPending(view(), []);
    const spend = change("blood", -1, 1);

    expect(tapToast(shown, spend)).toBe("Spent 1 Blood · 9/10");
    expect(withPending(view(), [spend]).log[0]!.text).toBe("Blood 10 → 9");
    expect(tapToast(shown, change("willpower", 1, 1))).toBe("Restored 1 Willpower · 6/6");
    expect(tapToast(shown, change("health", 1, 1, "aggravated"))).toBe("Took 1 aggravated · 1/9 marked");
    expect(tapToast(shown, change("morality", -1, 1))).toBe("Humanity −1 · 4/5");
    expect(tapToast(shown, change("beast", 1, 1))).toBe("Beast traits +1 · 1/5");
    expect(tapToast(shown, change("trait:backgrounds/Herd/", -1, 1))).toBe("Used 1 Herd · 1 of 2 left");
    expect(tapToast(shown, makeTap({ kind: "note", note: "fed" }, "g1", at(1)))).toBe("Note added");
  });

  it("says where an undone tap left the tracker, waiting or saved", () => {
    const spend = change("blood", -1, 1);
    const waiting = withPending(view(), [spend]);
    expect(tapToast(waiting, makeTap({ kind: "undo", undoes: spend.id }, "g1", at(2)))).toBe("Undone · Blood 10/10");

    const { pending: _, ...entry } = waiting.log[0]!;
    const saved = view({ blood: { value: 9, most: 10, start: 10 }, log: [entry] });
    expect(tapToast(withPending(saved, []), makeTap({ kind: "undo", undoes: spend.id }, "g1", at(2)))).toBe("Undone · Blood 10/10");
  });
});

describe("a power's Use (#370)", () => {
  const celerity = {
    key: "Celerity",
    name: "Celerity",
    origin: "Celerity",
    form: false,
    combines: [],
    page: "p. 121",
    changes: [],
    notes: [],
    added: [],
    health: [],
    attributes: [],
    focuses: [],
    blood_per_turn: 0,
    blood_half: false, blood_extra: 0, blood_over: false,
    on: false,
    options: [],
    picked: [],
    qualities: [],
    fixed: [],
    turned_on: 0,
    kept: false,
    normal_form_only: false,
    counts_as_form: false,
    disciplines: [],
    waives: [],
    weakness: false,
    lifts_weakness: false,
    option_picks: [],
    paused: false,
    foreign: false,
    target: "self" as const,
  };
  const blood = { tracker: "blood" as const, amount: 1 };
  const made = (whats: ReturnType<typeof usingTaps>) => whats.map((w, i) => makeTap(w, "g1", at(i + 1)));

  it("spends the cost and turns the switch on, told in one toast", () => {
    const v = view({ powers: [celerity] });
    const taps = made(usingTaps(v, blood, "Celerity", "Celerity"));

    expect(taps.map((t) => [t.tracker, t.amount])).toEqual([
      ["blood", -1],
      ["power:Celerity", 1],
    ]);
    expect(tapsToast(withPending(v, []), taps)).toBe("Spent 1 Blood · 9/10 · Celerity switched on");
    const after = withPending(v, taps);
    expect(after.blood.value).toBe(9);
    expect(after.powers[0]!.on).toBe(true);
  });

  it("keeps Blood tithed past the pool while Mantle of Sutekh lasts, and lets it go when it ends (#854)", () => {
    const mantle = { ...celerity, key: "Mantle of Sutekh", name: "Serpentis: Mantle of Sutekh", origin: "Serpentis", blood_over: true, on: true };
    const v = view({ powers: [mantle] });
    v.blood.value = v.blood.most;
    const top = v.blood.most;
    expect(applyChange(v, "blood", 2)).toEqual([top, top + 2]);
    // Spending while over the pool spends from what is held, as any Blood.
    expect(applyChange(v, "blood", -1)).toEqual([top + 2, top + 1]);
    // Its end takes the Blood over the pool, without it being spent.
    applyChange(v, "power:Mantle of Sutekh", -1);
    expect(v.blood.value).toBe(top);
    // Without it, Blood stops at the pool.
    expect(applyChange(v, "blood", 1)).toEqual([top, top]);
  });

  it("spends the amount its player chooses, from its cost up to its most (#824)", () => {
    expect(amountsOf({ tracker: "blood", amount: 1, most: 3 })).toEqual([1, 2, 3]);
    expect(amountsOf(blood)).toEqual([1]);
    const v = view({ powers: [] });
    const promises = made(usingTaps(v, { tracker: "blood", amount: 2 }, "Mytherceria: Promises Like Steel"));
    expect(tapsToast(withPending(v, []), promises)).toBe("Spent 2 Blood on Mytherceria: Promises Like Steel · 8/10");
  });

  it("names the power when there is no switch to turn on, or it is on already", () => {
    const v = view({ powers: [{ ...celerity, on: true }] });
    const awe = made(usingTaps(v, blood, "Awe"));
    expect(awe).toHaveLength(1);
    expect(tapsToast(withPending(v, []), awe)).toBe("Spent 1 Blood on Awe · 9/10");
    expect(withPending(v, awe).log[0]!.note).toBe("Awe");

    const again = made(usingTaps(v, { tracker: "willpower", amount: 1 }, "Celerity", "Celerity"));
    expect(tapsToast(withPending(v, []), again)).toBe("Spent 1 Willpower on Celerity · 5/6");
  });

  it("taps a kept power's switch again when it is used while on, to replace it (#822)", () => {
    const v = view({ powers: [{ ...celerity, key: "Heart removed", name: "Heart of Darkness: heart removed", kept: true, on: true }] });
    const taps = made(usingTaps(v, blood, "Heart of Darkness", "Heart removed"));
    expect(taps.map((t) => [t.tracker, t.amount])).toEqual([
      ["blood", -1],
      ["power:Heart removed", 1],
    ]);
  });

  it("spends nothing while a switch on waives it, and only turns its switch on (#849)", () => {
    const quickened = { ...celerity, key: "Quickened Blood", name: "Quickened Blood", page: "p. 230", waives: ["Celerity"] };
    expect(waivedBy(view({ powers: [celerity, quickened] }), "Celerity")).toBeUndefined();
    const v = view({ powers: [celerity, { ...quickened, on: true }] });
    expect(waivedBy(v, "Celerity")).toBe("Quickened Blood");
    expect(waivedBy(v, "Celerity: Projectile")).toBeUndefined();
    // Paused while a form is on, it waives nothing.
    expect(waivedBy(view({ powers: [{ ...quickened, on: true, paused: true }] }), "Celerity")).toBeUndefined();

    const taps = made(usingTaps(v, { ...blood, amount: 0 }, "Celerity", "Celerity"));
    expect(taps.map((t) => [t.tracker, t.amount])).toEqual([["power:Celerity", 1]]);
    expect(withPending(v, taps).blood.value).toBe(10);
    // On already, there is nothing to tap.
    const on = view({ powers: [{ ...celerity, on: true }, { ...quickened, on: true }] });
    expect(usingTaps(on, { ...blood, amount: 0 }, "Celerity", "Celerity")).toEqual([]);
  });

  it("says Undone once when its Undo takes both back", () => {
    const v = view({ powers: [celerity] });
    const taps = made(usingTaps(v, blood, "Celerity", "Celerity"));
    const waiting = withPending(v, taps);
    const undos = [...taps].reverse().map((t, i) => makeTap({ kind: "undo", undoes: t.id }, "g1", at(5 + i)));

    expect(tapsToast(waiting, undos)).toBe("Undone · Blood 10/10");
    const back = withPending(v, [...taps, ...undos]);
    expect(back.blood.value).toBe(10);
    expect(back.powers[0]!.on).toBe(false);
  });
});

describe("an elder power's Use (#588)", () => {
  const projectile = {
    key: "Projectile",
    name: "Celerity: Projectile",
    origin: "Celerity: Projectile",
    form: false,
    combines: [],
    page: "p. 214",
    changes: ["+3 Firearms", "+3 Athletics"],
    notes: [],
    added: [],
    health: [],
    attributes: [],
    focuses: [],
    blood_per_turn: 0,
    blood_half: false, blood_extra: 0, blood_over: false,
    on: false,
    options: [],
    picked: [],
    qualities: [],
    fixed: [],
    turned_on: 0,
    kept: false,
    normal_form_only: false,
    counts_as_form: false,
    disciplines: [],
    waives: [],
    weakness: false,
    lifts_weakness: false,
    option_picks: [],
    paused: false,
    foreign: false,
    target: "self" as const,
  };
  const blood = { tracker: "blood" as const, amount: 1 };
  const made = (whats: ReturnType<typeof usingTaps>, from: number) => whats.map((w, i) => makeTap(w, "g1", at(from + i)));

  it("spends 1 Blood on every use, and turns Projectile on only the first time", () => {
    const v = view({ powers: [projectile] });
    const first = made(usingTaps(v, blood, "Celerity: Projectile", "Projectile"), 1);
    expect(first.map((t) => [t.tracker, t.amount])).toEqual([
      ["blood", -1],
      ["power:Projectile", 1],
    ]);
    expect(tapsToast(withPending(v, []), first)).toBe("Spent 1 Blood · 9/10 · Celerity: Projectile switched on");

    // The next attack: Projectile is on, and Use spends again without switching it off.
    const on = withPending(v, first);
    expect(on.powers[0]!.on).toBe(true);
    const second = made(usingTaps(on, blood, "Celerity: Projectile", "Projectile"), 3);
    expect(second.map((t) => [t.tracker, t.amount])).toEqual([["blood", -1]]);
    expect(tapsToast(on, second)).toBe("Spent 1 Blood on Celerity: Projectile · 8/10");
    const after = withPending(v, [...first, ...second]);
    expect(after.blood.value).toBe(8);
    expect(after.powers[0]!.on).toBe(true);
  });
});

describe("the queue on the device", () => {
  function memory(): Storage {
    const data = new Map<string, string>();
    return {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (k) => data.get(k) ?? null,
      key: (i) => [...data.keys()][i] ?? null,
      removeItem: (k) => void data.delete(k),
      setItem: (k, v) => void data.set(k, v),
    };
  }

  it("keeps taps per character until they are sent", () => {
    const storage = memory();
    const taps = [change("blood", -1, 1), change("blood", -1, 2)];
    saveQueue("c1", null, taps, storage);

    expect(loadQueue("c1", null, storage)).toEqual(taps);
    expect(loadQueue("c2", null, storage)).toEqual([]);

    // A tap made while the first batch was on its way stays.
    const later = change("willpower", -1, 3);
    const left = afterSending([...taps, later], taps);
    expect(left).toEqual([later]);
    saveQueue("c1", null, [], storage);
    expect(storage.length).toBe(0);
  });

  it("survives storage that throws or holds rubbish", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    expect(loadQueue("c1", null, broken)).toEqual([]);
    expect(() => saveQueue("c1", null, [change("blood", -1, 1)], broken)).not.toThrow();

    const storage = memory();
    storage.setItem("horatio.play.c1", "{not json");
    expect(loadQueue("c1", null, storage)).toEqual([]);
  });
});

describe("makeTap", () => {
  it("stamps the time it happened and the game, with a fresh id", () => {
    const tap: Tap = makeTap({ kind: "change", tracker: "blood", amount: -1, note: "  fed  " }, "g1", at(5));

    expect(tap.happened_at).toBe("2026-10-17T20:05:00.000Z");
    expect(tap.game_id).toBe("g1");
    expect(tap.note).toBe("fed");
    expect(tap.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(tapId()).not.toBe(tapId());
  });
});

describe("makeTap with an id chosen ahead", () => {
  it("keeps the id, so feeding's tap is the same tap however often it is made", () => {
    const id = tapId();
    expect(makeTap({ id, kind: "change", tracker: "blood", amount: 2 }, "g1", at(5)).id).toBe(id);
  });
});

describe("a ghoul's vitae (MET: VtM core p. 297)", () => {
  const ghoul = () =>
    view({
      splat: "ghoul",
      blood_name: "Vitae",
      panels: { beast: false, frenzy: false, morality: false, generation: false, feed: false },
      generation: 0,
      blood: { value: 2, most: 5, start: 2 },
      blood_usual: 5,
      beast: { value: 0, most: 5, start: 0 },
      morality: null,
      vitae: { pool: 10, human: 8, human_start: 8, last_drank_at: null, days: 30 },
    });

  it("spends vitae but never human Blood, and Beast traits are not on the sheet", () => {
    const shown = withPending(ghoul(), [makeTap({ kind: "change", tracker: "blood", amount: -1 }, null), makeTap({ kind: "change", tracker: "beast", amount: 1 }, null)]);
    expect(shown.blood.value).toBe(1);
    expect(shown.vitae!.human).toBe(8);
    expect(shown.beast.value).toBe(0);
    expect(shown.log.map((e) => e.text)).toEqual(["Beast traits +1", "Vitae 2 → 1"]);
  });

  it("drinks up to 5, turning human Blood to vitae in a full pool", () => {
    const shown = withPending(ghoul(), [makeTap({ kind: "change", tracker: "drank", amount: 5 }, null)]);
    expect(shown.blood.value).toBe(5);
    expect(shown.vitae!.human).toBe(5);
    expect(shown.log[0]!.text).toBe("Drank 5 vitae: Vitae 2 → 5");
  });

  it("is not a vampire's to drink", () => {
    const shown = withPending(view(), [makeTap({ kind: "change", tracker: "drank", amount: 2 }, null)]);
    expect(shown.blood.value).toBe(10);
  });
});

describe("spending sect status (issue #253)", () => {
  const carried = (key: string, name: string, type: string, spent = false) => ({
    key,
    name,
    type,
    source: type === "Fleeting" ? "Prince Varga" : "Prince",
    about: null,
    spendable: true,
    spent,
    spent_by: spent ? "t0" : null,
    suppressed: false,
    place: "",
    story: "",
  });
  const withStatus = (spent = false): PlayView =>
    view({
      status: {
        sect: "Camarilla",
        accepted: "Acknowledged",
        troupe_id: "t1",
        troupe_name: "Court",
        sources: [],
        source: "Prince",
        source_chosen: false,
        choosing: false,
        source_fixed: false,
        conditions: [],
        titles: [],
        carried: [carried("status:Authority", "Authority", "Abiding", spent), carried("held:h1", "Loyal", "Fleeting")],
        fleeting_cap: 5,
        cap_why: [],
        outsider_sect: null,
        outsider_through: null,
        suppressed: [],
      },
    });

  it("greys out a status spent for the game until its Undo", () => {
    const spend = change("status:Authority", -1, 1);
    const shown = withPending(withStatus(), [spend]);
    const authority = shown.status!.carried[0]!;
    expect([authority.spent, authority.spent_by]).toEqual([true, spend.id]);
    expect(shown.log[0]!.text).toBe("Spent Authority");

    const undone = withPending(withStatus(), [spend, makeTap({ kind: "undo", undoes: spend.id }, "g1", at(2))]);
    expect(undone.status!.carried[0]!.spent).toBe(false);
  });

  it("spends a fleeting status for good", () => {
    const shown = withPending(withStatus(), [change("held:h1", -1, 1)]);
    expect(shown.status!.carried[1]!.spent).toBe(true);
    expect(shown.log[0]!.text).toBe("Spent Loyal for good");
  });

  it("gives back a saved spend undone offline", () => {
    const saved = withStatus(true);
    saved.log = [
      {
        id: "t0",
        kind: "change",
        tracker: "status:Authority",
        amount: -1,
        damage: null,
        before: 1,
        after: 0,
        text: "Spent Authority",
        note: "",
        happened_at: at(1).toISOString(),
        actor_name: "Jane",
        by_staff: false,
        undone: false,
        undoes: null,
        upkeep: false,
      },
    ];
    const shown = withPending(saved, [makeTap({ kind: "undo", undoes: "t0" }, "g1", at(2))]);
    expect(shown.status!.carried[0]!.spent).toBe(false);
  });
});
