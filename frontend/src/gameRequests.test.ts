import { describe, expect, it } from "vitest";
import { isOpen, requestStatus, requestWhat } from "./gameRequests";

const person = { id: "u1", handle: "mira", display_name: "Mira" };

describe("asking the storytellers (#1371)", () => {
  it("names what was asked for by the Contacts or Allies it went through", () => {
    expect(
      requestWhat({ kind: "contacts", trait_label: "Contacts: Finance" }),
    ).toBe("Contacts: Finance");
    expect(requestWhat({ kind: "rules", trait_label: "" })).toBe(
      "Rules question",
    );
  });

  it("says where a request stands", () => {
    expect(
      requestStatus({
        status: "waiting",
        claimed_by: null,
        kind: "scene",
        use_returned: false,
      }),
    ).toBe("Waiting for a storyteller");
    expect(
      requestStatus({
        status: "claimed",
        claimed_by: person,
        kind: "scene",
        use_returned: false,
      }),
    ).toBe("Mira has it");
    expect(
      requestStatus({
        status: "withdrawn",
        claimed_by: null,
        kind: "allies",
        use_returned: true,
      }),
    ).toBe("Withdrawn, its use given back");
    expect(
      requestStatus({
        status: "withdrawn",
        claimed_by: person,
        kind: "contacts",
        use_returned: false,
      }),
    ).toBe("Withdrawn, its use spent");
    expect(
      requestStatus({
        status: "withdrawn",
        claimed_by: null,
        kind: "other",
        use_returned: false,
      }),
    ).toBe("Withdrawn");
    expect(
      requestStatus({
        status: "unanswered",
        claimed_by: null,
        kind: "scene",
        use_returned: false,
      }),
    ).toBe("Unanswered: the game ended");
  });

  it("is open while waiting or claimed", () => {
    expect([
      isOpen({ status: "waiting" }),
      isOpen({ status: "claimed" }),
      isOpen({ status: "answered" }),
      isOpen({ status: "unanswered" }),
    ]).toEqual([true, true, false, false]);
  });
});
