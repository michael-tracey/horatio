import { describe, expect, it } from "vitest";
import { askingTroupes, channelSlug, listed, stateLabel } from "./conversations";

describe("channelSlug", () => {
  it("writes a name as Discord writes a channel's", () => {
    expect(channelSlug("The Boathouse!")).toBe("the-boathouse");
    expect(channelSlug("  Agnès  Wren ")).toBe("agnes-wren");
    expect(channelSlug("Café — 2nd floor")).toBe("cafe-2nd-floor");
  });

  it("is empty with no letter or digit", () => {
    expect(channelSlug("!!! ---")).toBe("");
  });

  it("keeps at most 90 characters", () => {
    expect(channelSlug("a".repeat(120))).toHaveLength(90);
  });
});

describe("stateLabel", () => {
  it("says where a conversation stands", () => {
    expect(stateLabel({ state: "waiting", waiting_for: [] })).toBe("Waiting for approval");
    expect(stateLabel({ state: "queued", waiting_for: [] })).toBe("Queued");
    expect(stateLabel({ state: "made", waiting_for: [] })).toBe("Made");
    expect(stateLabel({ state: "made", waiting_for: [{ name: "Bram", status: "absent" }] })).toBe("Waiting for someone to join a server");
    expect(stateLabel({ state: "closed", waiting_for: [] })).toBe("Closed");
    // Held in Horatio (#1510), it is open once made.
    expect(stateLabel({ state: "made", waiting_for: [], place: "horatio" })).toBe("Open");
  });
});

describe("listed", () => {
  it("lists names as a sentence does", () => {
    expect(listed(["Agnes"])).toBe("Agnes");
    expect(listed(["Agnes", "Bram"])).toBe("Agnes and Bram");
    expect(listed(["Agnes", "Bram", "Cora"])).toBe("Agnes, Bram and Cora");
  });
});

describe("askingTroupes", () => {
  const troupe = { troupe_id: "t", troupe_name: "Court", unavailable: null, why_not: null, mode: "open" as const, most_characters: 8, place: "discord" as const, as_player: true, on_behalf: false };

  it("offers the troupes where the viewer can ask", () => {
    expect(askingTroupes([troupe]).can).toHaveLength(1);
    expect(askingTroupes([{ ...troupe, unavailable: "No server." }])).toEqual({ can: [], why: null });
  });

  it("says why when the storytellers turned it off for them", () => {
    const stopped = { ...troupe, why_not: "Court's storytellers have turned asking for conversations and sending letters off for you." };
    expect(askingTroupes([stopped])).toEqual({ can: [], why: stopped.why_not });
  });
});
