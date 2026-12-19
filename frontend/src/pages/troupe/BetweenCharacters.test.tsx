import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import type { BetweenCharactersOut } from "../../api/types";
import { ToastProvider } from "../../components/Toast";
import { LETTER_INFO } from "../letters/letterInfo";
import { BetweenCharacters } from "./BetweenCharacters";

afterEach(cleanup);

const DATA: BetweenCharactersOut = {
  can_decide: true,
  conversations: { place: "discord", mode: "off", most_characters: 8, most_open: 10, idle_days: 30, cooldown_hours: 0, most_held: 1, lapse_hours: 24, open_elsewhere: 0, needs: null, closing_waits: null },
  letters: {
    mode: "open",
    most_recipients: 8,
    allowance: "none",
    allowance_count: 3,
    delivery: "at_once",
    delay_hours: 24,
    days_before: 3,
    languages: false,
    aliases: true,
    seals: false,
    couriers: false,
    burning: true,
    hidden: false,
    secret_writing: false,
    forgery: false,
    packages: false,
    package_downtime: true,
  },
  players: [],
  stopped: [],
};

function draw(canEdit: boolean) {
  const client = new QueryClient();
  client.setQueryData(["between-characters", "t1"], DATA);
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <BetweenCharacters troupeId="t1" canEdit={canEdit} />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return screen.getByRole("region", { name: "Letters" });
}

/** The words each (i) in the card opens to, one at a time. */
function opened(card: HTMLElement): string[] {
  return within(card)
    .getAllByRole("button", { name: /^About / })
    .map((button) => {
      fireEvent.click(button);
      const words = document.getElementById(button.getAttribute("aria-controls")!)!.textContent!;
      fireEvent.click(button);
      return words;
    });
}

describe("the letters options under Between characters (#1493)", () => {
  it("gives every option an (i) for the storyteller changing them", () => {
    expect(opened(draw(true)).sort()).toEqual(Object.values(LETTER_INFO).sort());
  });

  it("and for the staff who only read them, an option a line", () => {
    const card = draw(false);
    expect(opened(card).sort()).toEqual(Object.values(LETTER_INFO).sort());
    const lines = within(card)
      .getAllByRole("listitem")
      .map((li) => li.textContent?.trim());
    expect(lines).toEqual([
      "Characters write letters: Yes",
      "Most recipients for one letter: 8",
      "How many each character sends: No limit",
      "When they arrive: At once",
      "Written in a language: No",
      "Under an alias, or unsigned: Yes",
      "Sealed: No",
      "Sent by courier: No",
      "Characters may destroy letters: Yes",
      "Hidden letters: No",
      "Secret writing: No",
      "Forged letters: No",
      "Packages: No",
      "Sending a package takes a downtime action: Yes",
    ]);
  });

  it("keeps each control named by its label alone, the (i) beside it", () => {
    const card = draw(true);
    expect(within(card).getByRole("radiogroup", { name: "Characters write letters" })).toBeTruthy();
    expect(within(card).getByRole("radiogroup", { name: "When they arrive" })).toBeTruthy();
    expect(within(card).getByRole("spinbutton", { name: "Most recipients for one letter" })).toBeTruthy();
    const sealed = within(card).getByRole("checkbox", { name: "Sealed" });
    // Opening the (i) beside it, and pressing its words, leaves the box as it was.
    fireEvent.click(within(card).getByRole("button", { name: "About sealed" }));
    fireEvent.click(screen.getByText(LETTER_INFO.seals));
    expect((sealed as HTMLInputElement).checked).toBe(false);
  });
});
