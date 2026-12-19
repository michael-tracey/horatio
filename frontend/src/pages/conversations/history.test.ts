import { describe, expect, it } from "vitest";
import type { HistoryMessageOut } from "../../api/types";
import { blocks, counted, fullness, keptLine, nearlyFull, size, writer } from "./history";

function message(id: string, thread: string | null = null, character: string | null = "Agnes Wren"): HistoryMessageOut {
  return {
    id,
    at: "2026-12-01T20:00:00Z",
    edited: null,
    author: { name: "nightowl", character, bot: false },
    text: `Message ${id}`,
    pinned: false,
    reactions: [],
    files: [],
    thread,
    thread_name: thread ? "the docks" : null,
    type: 0,
    markdown: false,
    hidden: false,
  };
}

describe("a conversation's history", () => {
  it("puts each thread's messages in a block of their own, under its name", () => {
    const found = blocks([message("1"), message("2", "1"), message("3", "1"), message("4")]);
    expect(found.map((b) => [b.name, b.messages.map((m) => m.id)])).toEqual([
      [null, ["1"]],
      ["the docks", ["2", "3"]],
      [null, ["4"]],
    ]);
  });

  it("names the writer as their character where Horatio knows it", () => {
    expect(writer(message("1"))).toEqual({ name: "Agnes Wren", also: "nightowl" });
    expect(writer(message("1", null, null))).toEqual({ name: "nightowl", also: null });
  });

  it("says what a history kept, and how full a server is", () => {
    expect(counted(1, "message")).toBe("1 message");
    expect(keptLine({ messages: 1205, threads: 1, pictures: 0 })).toBe("1,205 messages, 1 thread");
    expect(size(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(size(10)).toBe("1 KB");
    expect(fullness({ channels: 412, limit: 500 })).toBe("412 of 500 channels");
    expect(nearlyFull({ channels: 450, limit: 500 })).toBe(true);
    expect(nearlyFull({ channels: 449, limit: 500 })).toBe(false);
  });
});
