import { describe, expect, it } from "vitest";
import { downtimeLine, visitLine } from "./MoveToTroupe";

describe("what moving a character to its troupe does", () => {
  it("says a sent downtime stays for staff, and one not sent can be finished", () => {
    expect(downtimeLine({ cycle: "Winter", sent: true })).toBe("Its downtime for Winter is sent: it stays for staff to answer, and its player isn't told the results.");
    expect(downtimeLine({ cycle: "Winter", sent: false })).toBe("Its downtime for Winter isn't sent. Someone it is assigned to can finish it.");
  });

  it("names a visit that ends, and the titles given up there", () => {
    expect(visitLine({ troupe: { name: "Elsewhere" }, titles: [] })).toBe("Elsewhere");
    expect(visitLine({ troupe: { name: "Elsewhere" }, titles: ["Harpy", "Whip"] })).toBe("Elsewhere, where it gives up Harpy, Whip");
  });
});
