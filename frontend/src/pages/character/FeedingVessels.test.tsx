import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FeedingCardOut, KeywordChoiceOut, MyFeedingOut, TerritoryOut } from "../../api/types";
import { emptyFeeding } from "../../feeding";
import { Patrols, RackFeeding, TerritoryChoice } from "./FeedingVessels";
import { KeywordFields } from "./KeywordFields";

afterEach(cleanup);

const territory = (over: Partial<TerritoryOut>): TerritoryOut => ({
  id: "docks",
  name: "Docks",
  size: "small",
  size_name: "Small",
  vessels: 2,
  area: "",
  held_by: "",
  holder_ids: [],
  holders: [],
  holder_kind: "named",
  holder_clan: "",
  holder_words: "",
  mine: false,
  poaching: true,
  ...over,
});

const card = (over: Partial<FeedingCardOut>): FeedingCardOut => ({
  id: "c1",
  number: 1,
  source: "territory",
  resonance: "choleric",
  dyscrasia: "",
  dyscrasia_summary: "",
  descriptor: "",
  territory_id: "docks",
  territory_name: "Docks",
  mine: false,
  suits: true,
  poaching: true,
  taken_by: null,
  dealt_to: null,
  ...over,
});

const feeding = (territories: TerritoryOut[], cards: FeedingCardOut[] = []): MyFeedingOut => ({
  need: { needed: 1, lines: [], herd_factor: 1, always_half: false, notes: [] },
  herd: 0,
  answer: emptyFeeding(),
  received: [],
  recipients: [],
  locked: false,
  humors: [],
  territories,
  rack: cards.length > 0,
  cards,
  hunt: "",
  restriction: "",
});

const FEED = { key: "feed", name: "Feed", effect: "feed", fields: ["territory"] } as unknown as KeywordChoiceOut;
const PATROL = { ...FEED, key: "patrol", name: "Patrol", effect: "patrol" } as KeywordChoiceOut;

const SECTION = "Once a cycle, it stands in for a feeding action (Vol. 2, pp. 304-305).";
const ACTION = "Once a cycle, feeding in a territory stands in for a feeding action without spending one (Vol. 2, pp. 304-305).";
const FREE = "Your character may feed here without poaching.";

// What each says of the chosen territory: the Feeding section, then a Feed action.
const WHERE = [
  {
    name: "the Feeding section",
    does: SECTION,
    show: (t: TerritoryOut, chosen = t.id) => render(<TerritoryChoice feeding={feeding([t])} value={{ ...emptyFeeding(), territory: chosen }} onChange={() => {}} />),
  },
  {
    name: "a Feed action",
    does: ACTION,
    show: (t: TerritoryOut, chosen = t.id) => render(<KeywordFields keyword={FEED} fields={{ territory: chosen }} territories={[t]} onChange={() => {}} />),
  },
];

describe.each(WHERE)("feeding in a territory, from $name (#1635)", ({ does, show }) => {
  it("tells a poacher so, and who may be patrolling", () => {
    show(territory({ holders: ["Agnes", "Bram"] }));
    expect(screen.getByText("That is poaching: Agnes, Bram may be patrolling it.")).toBeTruthy();
    cleanup();
    show(territory({}));
    expect(screen.getByText("That is poaching: if anyone holds it, they may be patrolling it.")).toBeTruthy();
  });

  it("tells a holder, or one yet to choose, what it does", () => {
    show(territory({ mine: true, poaching: false }));
    expect(screen.getByText(does)).toBeTruthy();
    cleanup();
    show(territory({}), "");
    expect(screen.getByText(does)).toBeTruthy();
  });

  it("tells one who poaches nowhere that it may feed there", () => {
    show(territory({ holders: ["Agnes"], poaching: false }));
    expect(screen.getByText(`${FREE} ${does}`)).toBeTruthy();
    expect(screen.queryByText(/That is poaching/)).toBeNull();
  });
});

describe("patrols", () => {
  it("are only for a territory the character holds, not one it may feed in", () => {
    const territories = [territory({ poaching: false }), territory({ id: "mill", name: "Old Mill", mine: true, poaching: false })];
    render(<KeywordFields keyword={PATROL} fields={{}} territories={territories} onChange={() => {}} />);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose…", "Old Mill (yours)"]);
    cleanup();
    render(<Patrols feeding={feeding(territories)} value={emptyFeeding()} onChange={() => {}} actionsLeft={3} />);
    expect(screen.getAllByRole("spinbutton")).toHaveLength(1);
    expect(screen.getByLabelText("Actions patrolling Old Mill")).toBeTruthy();
  });
});

describe("other territories' cards, with the Rack (#1635)", () => {
  const show = (poaching: boolean) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RackFeeding feeding={feeding([territory({ poaching })], [card({ poaching })])} characterId="a" onDowntime={() => {}} />
      </QueryClientProvider>,
    );
    return within(screen.getByRole("region", { name: "Other territories" }));
  };

  it("say taking one is poaching", () => {
    expect(show(true).getByText("Feeding here is poaching: their holders may be patrolling.")).toBeTruthy();
  });

  it("say one who poaches nowhere may feed there", () => {
    const others = show(false);
    expect(others.getByText(FREE)).toBeTruthy();
    expect(others.queryByText(/is poaching/)).toBeNull();
  });
});
