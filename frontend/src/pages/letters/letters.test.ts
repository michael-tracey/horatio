import { describe, expect, it } from "vitest";
import type { LetterTroupeOut } from "../../api/types";
import { allowanceWords, awardsWords, burnedLines, deliveryWords, goesOutWords, LETTER_AWARDS, LETTER_PACKAGES, packagesWords, quoted, replySubject, returnedLine, shortTo, stateLabel, touchesWords, writingTroupes } from "./letters";

describe("letters (#1473)", () => {
  it("says the allowance and the delivery in words", () => {
    expect(allowanceWords({ allowance: "none", allowance_count: 3 })).toBe("No limit");
    expect(allowanceWords({ allowance: "cycle", allowance_count: 1 })).toBe("1 letter each downtime cycle");
    expect(allowanceWords({ allowance: "week", allowance_count: 3 })).toBe("3 letters each week");
    expect(deliveryWords({ delivery: "delay", delay_hours: 1, days_before: 3 })).toBe("1 hour after sending");
    expect(deliveryWords({ delivery: "before_due", delay_hours: 24, days_before: 0 })).toBe("together as downtimes are due");
    expect(deliveryWords({ delivery: "before_due", delay_hours: 24, days_before: 3 })).toBe("together 3 days before downtimes are due");
    expect(deliveryWords({ delivery: "by_hand", delay_hours: 24, days_before: 3 })).toBe("by hand, by a storyteller");
  });

  it("says a held letter is held, whatever it waits for", () => {
    expect(stateLabel({ state: "queued", held: true })).toBe("Held by the storytellers");
    expect(stateLabel({ state: "queued", held: false })).toBe("Waiting to be delivered");
    expect(stateLabel({ state: "returned", held: false })).toBe("Couldn't be delivered");
  });

  it("says when a letter waiting goes out, as the server worked it out (#1483)", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    const when = (at: string) => `[${at.slice(0, 16)}]`;
    const later = "2026-12-18T19:00:00Z";
    const past = "2026-12-17T11:00:00Z";
    type Going = Parameters<typeof goesOutWords>[0]["goes_out"];
    const go = (goesOut: Going, at: string | null, delivery: Parameters<typeof goesOutWords>[1] = "delay") => goesOutWords({ goes_out: goesOut, goes_out_at: at }, delivery, when, now);
    expect(go("at", later)).toBe("goes out [2026-12-18T19:00]");
    expect(go("at", past)).toBe("goes out on the next round");
    expect(go("batch", later, "before_due")).toBe("goes out [2026-12-18T19:00], with the batch");
    expect(go("batch", null, "before_due")).toBe("goes out with the next cycle's batch");
    expect(go("by_hand", null, "by_hand")).toBe("goes out when a storyteller delivers it");
    expect(go("held", null)).toBe("held");
    expect(go("late", later)).toBe("late: goes out [2026-12-18T19:00]");
    expect(go("late", null, "by_hand")).toBe("late: goes out when a storyteller delivers it");
    expect(go("late", null, "before_due")).toBe("late: goes out with the next cycle's batch");
    expect(go("approval", null)).toBe("goes out once approved");
    // Hidden away (#1494): till its date, or till staff deliver it.
    expect(go("hidden", later, "at_once")).toBe("hidden: goes out [2026-12-18T19:00]");
    expect(go("hidden", null, "at_once")).toBe("hidden: goes out when staff deliver it");
  });

  it("names the letter awards a troupe turned on, each with its (i) (#1494)", () => {
    expect(awardsWords({ hidden: false })).toBe("none");
    expect(awardsWords({ hidden: true })).toBe("may hide a letter");
    expect(LETTER_AWARDS.filter((a) => !a.info.trim())).toEqual([]);
  });

  it("says how a troupe sends packages, each option with its (i) (#1497)", () => {
    expect(packagesWords({ packages: false, package_downtime: true })).toBe("");
    expect(packagesWords({ packages: true, package_downtime: true })).toBe("Characters send packages, each a downtime action.");
    expect(packagesWords({ packages: true, package_downtime: false })).toBe("Characters send packages with their letters.");
    expect(LETTER_PACKAGES.packages.info).toMatch(/Off by default\.$/);
    expect(LETTER_PACKAGES.package_downtime.info).toMatch(/On by default\.$/);
  });

  it("says a hidden letter is hidden, and one staff ended (#1494)", () => {
    expect(stateLabel({ state: "queued", held: false, hidden: "staff" })).toBe("Hidden");
    expect(stateLabel({ state: "queued", held: true, hidden: "staff" })).toBe("Held by the storytellers");
    expect(stateLabel({ state: "ended", held: false, hidden: "staff" })).toBe("Ended by the storytellers");
  });

  it("names the first three it's to, and counts the rest", () => {
    const recipients = ["Cora Lind", "Marcus Vale", "Rosa Kim", "Ines Dar", "Tobiah Crane"].map((name, i) => ({ character_id: String(i), name, returned_why: null, burned_at: null, burned_by: null, in_package: false }));
    expect(shortTo({ recipients })).toEqual({ names: "Cora Lind, Marcus Vale, Rosa Kim", more: 2 });
    expect(shortTo({ recipients: recipients.slice(0, 2) })).toEqual({ names: "Cora Lind, Marcus Vale", more: 0 });
  });

  it("names those it couldn't reach", () => {
    const recipients = [
      { character_id: "a", name: "Cora Lind", returned_why: null, burned_at: null, burned_by: null, in_package: false },
      { character_id: "b", name: "Marcus Vale", returned_why: "final_death", burned_at: null, burned_by: null, in_package: false },
    ];
    expect(returnedLine({ recipients })).toBe("It couldn't be delivered to Marcus Vale, who has left the story, and doesn't count.");
    expect(returnedLine({ recipients: [recipients[0]!] })).toBeNull();
  });

  it("tells staff who burned it, when and by whom (#1498)", () => {
    const recipients = [
      { character_id: "a", name: "Cora Lind", returned_why: null, burned_at: null, burned_by: null, in_package: false },
      { character_id: "b", name: "Marcus Vale", returned_why: null, burned_at: "2026-12-17T18:00:00Z", burned_by: "bram", in_package: false },
    ];
    expect(burnedLines({ recipients }, (at) => `[${at.slice(0, 10)}]`)).toEqual(["Marcus Vale burned it on [2026-12-17], by bram."]);
    expect(burnedLines({ recipients: [recipients[0]!] }, String)).toEqual([]);
  });

  it("starts a reply with Re: once, and the letter it answers quoted", () => {
    expect(replySubject("A favour")).toBe("Re: A favour");
    expect(replySubject("RE: A favour")).toBe("RE: A favour");
    expect(quoted("Agnes Wren", "Meet me.\n\nCome alone.")).toBe("Agnes Wren wrote:\n\n> Meet me.\n>\n> Come alone.\n\n");
  });

  it("names the in-world touches a troupe turned on", () => {
    expect(touchesWords({ languages: false, aliases: false, seals: false, couriers: false })).toBe("none");
    expect(touchesWords({ languages: true, aliases: false, seals: true, couriers: true })).toBe("in a language, sealed, by courier");
  });

  it("offers the troupes the viewer writes in, or the one reason they can't", () => {
    const base: LetterTroupeOut = {
      troupe_id: "t1",
      troupe_name: "Court",
      unavailable: null,
      why_not: null,
      mode: "open",
      most_recipients: 8,
      delivery: "at_once",
      as_player: true,
      on_behalf: false,
      allowance: null,
      left: null,
      languages: null,
      aliases: null,
      seals: false,
      couriers: null,
      awards: [],
    };
    expect(writingTroupes([base]).can).toHaveLength(1);
    const stopped = { ...base, why_not: "Court's storytellers have turned asking for conversations and sending letters off for you." };
    expect(writingTroupes([stopped])).toEqual({ can: [], why: stopped.why_not });
    const off = { ...base, unavailable: "Court doesn't use letters.", why_not: "Court doesn't use letters." };
    expect(writingTroupes([off])).toEqual({ can: [], why: null });
  });
});
