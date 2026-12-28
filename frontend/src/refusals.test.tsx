import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAction, usePlannedOpened, usePlannedUnavailable, useRatingRefusals, useRefusals, useUnavailable } from "./hooks";
import { useBarred, type Choices } from "./pages/character/choices";
import type { CartChange } from "./pages/character/cart";

/** Each request made, in order, answered (with what is refused, and why) only when the test says. */
const asked: { url: string; query: { picks?: string[]; rating?: number }; changes?: CartChange[]; answer: (refused: Record<string, string>) => Promise<void>; fail: () => Promise<void> }[] = [];

/** Refusals as they come judged with the cart: each with the reason without its trait. */
const planned = (refused: Record<string, string>) => Object.fromEntries(Object.entries(refused).map(([name, message]) => [name, { message, general: message }]));

vi.mock(import("./api/client"), async (original) => ({
  ...(await original()),
  api: {
    GET: (url: string, options: { params: { query: { picks?: string[]; rating?: number } } }) =>
      new Promise((resolve) => {
        const send = (answer: object, status: number) => act(async () => resolve({ ...answer, response: new Response(null, { status }) }));
        asked.push({
          url,
          query: options.params.query,
          answer: (refused) =>
            send({ data: url.endsWith("unavailable") ? refused : Object.fromEntries(Object.entries(refused).map(([name, message]) => [name, { message, because: [] }])) }, 200),
          fail: () => send({ error: { detail: "Something went wrong." } }, 500),
        });
      }),
    // With the cart's changes: an answer for each category asked of.
    POST: (url: string, { body }: { body: { categories: string[]; changes: CartChange[] } }) =>
      new Promise((resolve) => {
        const send = (answer: object, status: number) => act(async () => resolve({ ...answer, response: new Response(null, { status }) }));
        asked.push({
          url,
          query: {},
          changes: body.changes,
          answer: (refused) => send({ data: Object.fromEntries(body.categories.map((category) => [category, url.endsWith("unavailable") ? planned(refused) : refused])) }, 200),
          fail: () => send({ error: { detail: "Something went wrong." } }, 500),
        });
      }),
  } as never,
}));

afterEach(() => {
  cleanup();
  asked.length = 0;
});

const WHY = "Burning Wrath is already a clan merit of this value";

/** A hook on a page of its own, beside a change to the character (a step saving itself). */
function page<T, P>(hook: (props: P) => T, initialProps: P) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook((props: P) => ({ shown: hook(props), save: useAction(async () => "saved") }), { wrapper, initialProps });
}

/** The step saves itself: the save is answered, and what it asks again is on its way. */
async function saved(result: { current: { save: { mutate: (_: undefined) => void } } }) {
  act(() => result.current.save.mutate(undefined));
  await act(() => new Promise((r) => setTimeout(r, 30)));
}

const merits = (picks: string[]) => page((ticked: string[]) => useRefusals("agnes", "merits", true, { asIf: "picks", picks: ticked }).data ?? {}, picks);

describe("the merits greyed out as others are ticked (#1648)", () => {
  it("shows the answer for the ticks though the step saved itself while it was on its way, then asks again", async () => {
    const { result, rerender } = merits([]);
    await waitFor(() => expect(asked).toHaveLength(1));
    await asked[0]!.answer({});
    rerender(["Burning Wrath"]);
    await waitFor(() => expect(asked).toHaveLength(2));

    await saved(result);
    await asked[1]!.answer({ "Iron Heart": WHY });
    await waitFor(() => expect(result.current.shown["Iron Heart"]?.message).toBe(WHY));

    // The save didn't wait for it. Asked before the save, so asked again after it: the newer answer is the one kept.
    expect(result.current.save.isSuccess).toBe(true);
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2]!.query.picks).toEqual(["Burning Wrath"]);
    await asked[2]!.answer({ "Iron Heart": WHY, "Wisdom of Troile": "Barred by the save." });
    await waitFor(() => expect(Object.keys(result.current.shown)).toEqual(["Iron Heart", "Wisdom of Troile"]));
  });

  it("asks again after a save if the answer on its way fails", async () => {
    const { result } = merits(["Burning Wrath"]);
    await waitFor(() => expect(asked).toHaveLength(1));
    await saved(result);
    await asked[0]!.fail();
    await waitFor(() => expect(asked).toHaveLength(2));
    await asked[1]!.answer({ "Iron Heart": WHY });
    await waitFor(() => expect(result.current.shown["Iron Heart"]?.message).toBe(WHY));
  });

  it("never lets a late answer for older ticks replace the one for the ticks now", async () => {
    const { result, rerender } = merits([]);
    await waitFor(() => expect(asked).toHaveLength(1));
    rerender(["Burning Wrath"]);
    await waitFor(() => expect(asked).toHaveLength(2));
    await asked[1]!.answer({ "Iron Heart": WHY });
    await asked[0]!.answer({});
    await new Promise((r) => setTimeout(r, 20));
    await waitFor(() => expect(result.current.shown["Iron Heart"]?.message).toBe(WHY));
  });
});

describe("the other lists of what the rules refuse, first asked as a change is saved", () => {
  it("shows the first answer for a step's picks at each rating", async () => {
    const { result } = page(() => useRatingRefusals("agnes", "backgrounds", [3]), undefined);
    await waitFor(() => expect(asked).toHaveLength(1));
    await saved(result);
    await asked[0]!.answer({ Generation: "Thin Blooded" });
    await waitFor(() => expect(result.current.shown[3]!.Generation?.message).toBe("Thin Blooded"));
    await waitFor(() => expect(asked).toHaveLength(2));
  });

  it("shows the first answer for what no choice could allow", async () => {
    const { result } = page(() => useUnavailable("agnes", "merits", true, { asIf: "empty" }).data, undefined);
    await waitFor(() => expect(asked).toHaveLength(1));
    await saved(result);
    await asked[0]!.answer({ "Absent Sway": "Only for Toreador" });
    await waitFor(() => expect(result.current.shown).toEqual({ "Absent Sway": "Only for Toreador" }));
    await waitFor(() => expect(asked).toHaveLength(2));
  });
});

describe("what the sheet's Add panel is judged by, with the cart (#1656)", () => {
  const inCart: CartChange[] = [{ kind: "set", category: "merits", name: "Burning Wrath", detail: "", rating: 3, from_rating: 0, teacher: "" }];

  it("shows the first answer for the cart though a change is saved while it is on its way, then asks again", async () => {
    const { result, rerender } = page((changes: CartChange[]) => usePlannedUnavailable("agnes", ["merits"], changes).data, [] as CartChange[]);
    await waitFor(() => expect(asked).toHaveLength(1));
    await asked[0]!.answer({});
    rerender(inCart);
    await waitFor(() => expect(asked).toHaveLength(2));

    await saved(result);
    await asked[1]!.answer({ "Iron Heart": WHY });
    await waitFor(() => expect(result.current.shown).toEqual({ merits: planned({ "Iron Heart": WHY }) }));

    await waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2]!.changes).toEqual(inCart);
    await asked[2]!.answer({ "Iron Heart": WHY, "Wisdom of Troile": "Barred by the save." });
    await waitFor(() => expect(Object.keys(result.current.shown!.merits!)).toEqual(["Iron Heart", "Wisdom of Troile"]));
  });

  it("shows the first answer for the powers a merit opens too, which comes beside it", async () => {
    const { result } = page(() => usePlannedOpened("agnes", ["elder_disciplines"], []).data, undefined);
    await waitFor(() => expect(asked).toHaveLength(1));
    await saved(result);
    await asked[0]!.answer({ "Fortitude: Personal Armor": "Hard as Steel: 20 XP" });
    await waitFor(() => expect(result.current.shown).toEqual({ elder_disciplines: { "Fortitude: Personal Armor": "Hard as Steel: 20 XP" } }));
    await waitFor(() => expect(asked).toHaveLength(2));
  });
});

describe("an answer for another list, or another character, is never shown as this one's (#1662)", () => {
  const ABSENT = { "Absent Sway": "Only for Toreador" };
  const flaw = { "Clan Weakness": "Only for Ventrue" };
  type At = { character: string; category: string };

  it("leaves nothing for the Add panel to list by, on a switch from Merits to Flaws, until the answer for Flaws comes", async () => {
    const list = (key: string) => ({ key, traits: [{ name: "Any", kind: "General" }], refused: { ...ABSENT, ...flaw }, ready: true }) as unknown as Choices;
    const { result, rerender } = page((category: string) => useBarred("agnes", list(category)), "merits" as string);
    await waitFor(() => expect(asked).toHaveLength(1));
    await asked[0]!.answer(ABSENT);
    await waitFor(() => expect(result.current.shown).toEqual(ABSENT));

    rerender("flaws");
    expect(result.current.shown).toBeUndefined();
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(result.current.shown).toBeUndefined();
    await asked[1]!.answer(flaw);
    await waitFor(() => expect(result.current.shown).toEqual(flaw));

    // Back to one answered before: its own answer, at once.
    rerender("merits");
    expect(result.current.shown).toEqual(ABSENT);
  });

  const hooks: [string, (at: At) => unknown, At][] = [
    ["useUnavailable, another category", (at) => useUnavailable(at.character, at.category).data, { character: "agnes", category: "flaws" }],
    ["useUnavailable, another character", (at) => useUnavailable(at.character, at.category).data, { character: "wren", category: "merits" }],
    ["useUnavailable for a sheet, another character", (at) => useUnavailable(at.character, at.category, true, undefined, at.character).data, { character: "wren", category: "merits" }],
    ["useRefusals, another category", (at) => useRefusals(at.character, at.category).data, { character: "agnes", category: "flaws" }],
    ["useRefusals, another character", (at) => useRefusals(at.character, at.category).data, { character: "wren", category: "merits" }],
    ["usePlannedUnavailable, another character", (at) => usePlannedUnavailable(at.character, [at.category], []).data, { character: "wren", category: "merits" }],
    ["usePlannedOpened, another character", (at) => usePlannedOpened(at.character, [at.category], []).data, { character: "wren", category: "merits" }],
    ["useRatingRefusals, another category", (at) => useRatingRefusals(at.character, at.category, [3])[3]!["Absent Sway"], { character: "agnes", category: "flaws" }],
    ["useRatingRefusals, another character", (at) => useRatingRefusals(at.character, at.category, [3])[3]!["Absent Sway"], { character: "wren", category: "merits" }],
  ];
  it.each(hooks)("%s", async (_, hook, next) => {
    const { result, rerender } = page(hook, { character: "agnes", category: "merits" });
    await waitFor(() => expect(asked).toHaveLength(1));
    await asked[0]!.answer(ABSENT);
    await waitFor(() => expect(result.current.shown).toBeDefined());
    rerender(next);
    expect(result.current.shown).toBeUndefined();
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(result.current.shown).toBeUndefined();
  });

  it("keeps the last answer on screen while ticks, the cart or the sheet change within one list", async () => {
    const { result, rerender } = page(
      (n: number) => [
        useRefusals("agnes", "merits", true, { asIf: "picks", picks: n ? ["Burning Wrath"] : [] }).data?.["Absent Sway"]?.message,
        useUnavailable("agnes", "merits", true, { asIf: "empty" }, `sheet ${n}`).data?.["Absent Sway"],
        usePlannedUnavailable("agnes", ["merits"], n ? [{ kind: "set", category: "merits", name: "Burning Wrath", detail: "", rating: 3, from_rating: 0, teacher: "" }] : []).data?.merits?.["Absent Sway"]?.message,
      ],
      0 as number,
    );
    await waitFor(() => expect(asked).toHaveLength(3));
    for (const a of [...asked]) await a.answer(ABSENT);
    const all = Array(3).fill("Only for Toreador");
    await waitFor(() => expect(result.current.shown).toEqual(all));
    rerender(1);
    expect(result.current.shown).toEqual(all);
    await waitFor(() => expect(asked).toHaveLength(6));
    expect(result.current.shown).toEqual(all);
  });
});
