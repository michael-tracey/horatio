import { describe, expect, it } from "vitest";
import type { LetterTroupeOut } from "../../api/types";
import { allowanceWords, deliveryWords, quoted, replySubject, returnedLine, stateLabel, touchesWords, writingTroupes } from "./letters";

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

  it("names those it couldn't reach", () => {
    const recipients = [
      { character_id: "a", name: "Cora Lind", returned_why: null },
      { character_id: "b", name: "Marcus Vale", returned_why: "final_death" },
    ];
    expect(returnedLine({ recipients })).toBe("It couldn't be delivered to Marcus Vale, who has left the story, and doesn't count.");
    expect(returnedLine({ recipients: [recipients[0]!] })).toBeNull();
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
    };
    expect(writingTroupes([base]).can).toHaveLength(1);
    const stopped = { ...base, why_not: "Court's storytellers have turned asking for conversations and sending letters off for you." };
    expect(writingTroupes([stopped])).toEqual({ can: [], why: stopped.why_not });
    const off = { ...base, unavailable: "Court doesn't use letters.", why_not: "Court doesn't use letters." };
    expect(writingTroupes([off])).toEqual({ can: [], why: null });
  });
});
