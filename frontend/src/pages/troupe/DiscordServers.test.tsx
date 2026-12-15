import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DiscordServers } from "./DiscordServers";

afterEach(cleanup);

function wrap(children: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>);
}

const main = {
  guild_id: "111",
  name: "Court of Ash",
  main: true,
  channels: 492,
  categories: [
    { id: "10", name: "Horatio · Characters", channels: 50 },
    { id: "11", name: "Horatio · Characters 2", channels: 12 },
  ],
  lacks: null,
  problem: null,
  readd: false,
};

describe("the troupe's Discord servers (#1464)", () => {
  it("shows how full each server and Horatio category is, and orders the overflow servers", () => {
    wrap(
      <DiscordServers
        troupeId="t1"
        canEdit
        servers={[
          main,
          { guild_id: "222", name: "Court of Ash II", main: false, channels: 40, categories: [], lacks: ["Manage Channels"], problem: null, readd: false },
          { guild_id: "333", name: "Court of Ash III", main: false, channels: null, categories: [], lacks: null, problem: "The Horatio bot isn't on this server any more, or can't see it.", readd: true },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "The troupe's Discord servers" });
    expect(list.textContent).toContain("Court of AshMain server492 of 500 channels");
    const categories = screen.getByRole("list", { name: "Horatio's categories on Court of Ash" });
    expect(within(categories).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Horatio · Characters: 50 of 50 channels",
      "Horatio · Characters 2: 12 of 50 channels",
    ]);
    expect(screen.getByText("Overflow 1")).toBeTruthy();
    expect(screen.getByText("Overflow 2")).toBeTruthy();
    // The main server stays first: only the overflow servers move.
    expect(screen.queryByRole("button", { name: "Move Court of Ash up" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move Court of Ash II up" })).toBeNull();
    expect(screen.getByRole("button", { name: "Move Court of Ash II down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move Court of Ash III up" })).toBeTruthy();
    expect(screen.getByText("To make and close conversations here, the Horatio bot needs Manage Channels.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update the bot's permissions on Court of Ash II" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add the bot again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add an overflow server" })).toBeTruthy();
  });

  it("only shows the servers to someone who can't change them", () => {
    wrap(<DiscordServers troupeId="t1" canEdit={false} servers={[main]} />);
    expect(screen.queryByRole("button", { name: "Add an overflow server" })).toBeNull();
    expect(screen.getByText("Main server")).toBeTruthy();
  });
});
