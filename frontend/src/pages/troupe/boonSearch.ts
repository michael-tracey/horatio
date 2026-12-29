/**
 * The boon ledger's toolbar (#976), kept apart from the screen so it can be tested:
 * what it asks, as it travels in the URL (so a reload or a link keeps it), and as the
 * API takes it. `?character=<id>` is the key other pages link to the ledger with.
 */
import type { BoonOut } from "../../api/types";
import { KINDS, VIEWS, type BoonKind, type BoonView } from "../../boons";

export type LedgerSort = "date" | "debtor" | "creditor" | "kind";
export type Direction = "asc" | "desc";
/** What the table's rows are grouped by (#981): none, either side, or the night they were made. */
export type LedgerGroup = "" | "debtor" | "creditor" | "night";

export type LedgerSearch = {
  /** Any part of either side's name, the reason or the conditions. */
  q: string;
  /** One of the ledger's views. The review queue (#687) has a tab of its own (#982). */
  view: BoonView;
  /** None for every kind. */
  kinds: BoonKind[];
  /** A character on either side, by id. */
  character: string;
  /** A name only on either side, the whole name. */
  name: string;
  /** Made on or after this night, and on or before that: "2026-10-01". */
  from: string;
  to: string;
  /** With a flag still raised for review. */
  flagged: boolean;
  /** Registered at this game, by id. */
  game: string;
  sort: LedgerSort;
  direction: Direction;
  group: LedgerGroup;
};

/** A change to the search: what changes, or a function that works it out from the search as it now is. */
export type LedgerChange = Partial<LedgerSearch> | ((now: LedgerSearch) => Partial<LedgerSearch>);

/** The search with a change made to it. */
export function changed(now: LedgerSearch, change: LedgerChange): LedgerSearch {
  return { ...now, ...(typeof change === "function" ? change(now) : change) };
}

const SORTS: LedgerSort[] = ["date", "debtor", "creditor", "kind"];
const GROUPS: LedgerGroup[] = ["debtor", "creditor", "night"];

/**
 * The most boons the table groups (#981), the most the API sends at once: grouping
 * needs every row of the view, so a longer one is narrowed first.
 */
export const GROUP_MOST = 500;

/** The way a sort goes first: newest first for the date, A to Z or trivial to life for the rest. */
export function firstWay(sort: LedgerSort): Direction {
  return sort === "date" ? "desc" : "asc";
}

// Every key the toolbar keeps in the URL, and the page (#978), which a change starts
// again: a party's page has one for each of its sections (#980).
export const PAGES = { ledger: "page", debtor: "owespage", creditor: "owedpage" } as const;
const KEYS = ["q", "view", "kind", "character", "name", "from", "to", "flagged", "game", "sort", "dir", "group", ...Object.values(PAGES)];

export function readLedger(params: URLSearchParams): LedgerSearch {
  const view = params.get("view");
  const kinds = (params.get("kind") ?? "").split(",");
  const sort = params.get("sort") as LedgerSort;
  const sorted = SORTS.includes(sort) ? sort : "date";
  const dir = params.get("dir");
  const group = params.get("group") as LedgerGroup;
  return {
    q: params.get("q") ?? "",
    view: VIEWS.some((v) => v.value === view) ? (view as BoonView) : "open",
    // In the order the kinds go, each once.
    kinds: KINDS.map((k) => k.value).filter((k) => kinds.includes(k)),
    character: params.get("character") ?? "",
    name: params.get("name") ?? "",
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
    flagged: params.get("flagged") === "1",
    game: params.get("game") ?? "",
    sort: sorted,
    direction: dir === "asc" || dir === "desc" ? dir : firstWay(sorted),
    group: GROUPS.includes(group) ? group : "",
  };
}

/**
 * The URL's parameters with the search in place of the toolbar's own, leaving out what
 * is as it starts. Anything else in them stays; the page goes, so a change starts on
 * the first.
 */
export function writeLedger(now: URLSearchParams, s: LedgerSearch): URLSearchParams {
  const params = new URLSearchParams(now);
  for (const key of KEYS) params.delete(key);
  const put = (key: string, value: string) => value && params.set(key, value);
  put("q", s.q);
  if (s.view !== "open") put("view", s.view);
  put("kind", s.kinds.join(","));
  put("character", s.character);
  if (!s.character) put("name", s.name);
  put("from", s.from);
  put("to", s.to);
  if (s.flagged) put("flagged", "1");
  put("game", s.game);
  if (s.sort !== "date") put("sort", s.sort);
  if (s.direction !== firstWay(s.sort)) put("dir", s.direction);
  put("group", s.group);
  return params;
}

/** The search with nothing narrowing it: its view, order and grouping stay. */
export function everyBoon(s: LedgerSearch): LedgerSearch {
  return { ...s, q: "", kinds: [], character: "", name: "", from: "", to: "", flagged: false, game: "" };
}

/** How many of the filters behind "More filters" are set. */
export function moreSet(s: LedgerSearch): number {
  return [s.character || s.name.trim(), s.from, s.to, s.flagged, s.game].filter(Boolean).length;
}

/** Whether anything narrows the ledger: the search, the kinds or the filters. */
export function narrowed(s: LedgerSearch): boolean {
  return Boolean(s.q.trim() || s.kinds.length || moreSet(s));
}

/** The view a boon is in: open, or departed, while it stands; otherwise its state. */
export function viewOf(b: Pick<BoonOut, "state" | "departed">): BoonView {
  return b.state === "registered" ? (b.departed ? "departed" : "open") : b.state;
}

/**
 * Whether the ledger, as searched, shows a boon just registered (#983), as the API
 * would narrow it (horatio.boon_ledger.narrowing). `game` is the game it was
 * registered at, if any.
 */
export function shows(s: LedgerSearch, b: BoonOut, game: string | null): boolean {
  const sides = [b.debtor, b.creditor];
  const q = s.q.trim().toLowerCase();
  const name = s.name.trim().toLowerCase();
  return (
    (s.view === "all" || viewOf(b) === s.view) &&
    (!q || [...sides.map((p) => p.name), b.reason, b.conditions].some((text) => text.toLowerCase().includes(q))) &&
    (!s.kinds.length || s.kinds.includes(b.kind)) &&
    (!s.character || sides.some((p) => p.character_id === s.character)) &&
    (Boolean(s.character) || !name || sides.some((p) => !p.character_id && p.name.toLowerCase() === name)) &&
    (!s.from || b.made_on >= s.from) &&
    (!s.to || b.made_on <= s.to) &&
    (!s.flagged || b.flagged) &&
    (!s.game || s.game === game)
  );
}

/** The search that shows boons just registered: nothing narrowing it, in a view that holds them all. */
export function showing(s: LedgerSearch, made: Pick<BoonOut, "state" | "departed">[]): LedgerSearch {
  const views = [...new Set(made.map(viewOf))];
  const view = views.length !== 1 ? "all" : s.view === "all" ? s.view : views[0]!;
  return { ...everyBoon(s), view };
}

/** The ledger's query for the API, without its page. */
export function ledgerQuery(s: LedgerSearch) {
  return {
    view: s.view,
    ...(s.q.trim() ? { q: s.q.trim() } : {}),
    ...(s.kinds.length ? { kind: s.kinds } : {}),
    ...(s.character ? { character_id: s.character } : {}),
    ...(!s.character && s.name.trim() ? { name: s.name.trim() } : {}),
    ...(s.from ? { made_from: s.from } : {}),
    ...(s.to ? { made_to: s.to } : {}),
    ...(s.flagged ? { flagged: true } : {}),
    ...(s.game ? { game_id: s.game } : {}),
    sort: s.sort,
    direction: s.direction,
  };
}

/** A click on a column's heading: sorted by it already, the other way; otherwise by it, the way it goes first. */
export function sortBy(s: LedgerSearch, by: LedgerSort): Pick<LedgerSearch, "sort" | "direction"> {
  if (s.sort === by) return { sort: by, direction: s.direction === "asc" ? "desc" : "asc" };
  return { sort: by, direction: firstWay(by) };
}

/** A boon's side: its debtor, who owes it, or its creditor, who is owed it. */
export type BoonSide = "debtor" | "creditor";

/**
 * Whose own page of the ledger it is (#980): a character, by id, or a name only, the
 * whole name; null for the whole ledger.
 */
export type LedgerParty = { character: string } | { name: string };

export function partyOf(s: LedgerSearch): LedgerParty | null {
  if (s.character) return { character: s.character };
  const name = s.name.trim();
  return name ? { name } : null;
}

/**
 * The search a name on a boon goes to (#980): that side's own page, in the same view
 * and order, with nothing else narrowing it.
 */
export function onParty(s: LedgerSearch, party: Pick<BoonOut["debtor"], "character_id" | "name">): LedgerSearch {
  return party.character_id ? { ...everyBoon(s), character: party.character_id } : { ...everyBoon(s), name: party.name };
}

/**
 * The order of one side of a party's page (#980): the party is on every boon there, so
 * sorted by a name, it is by the other side's.
 */
export function sideSort(s: LedgerSearch, side: BoonSide): LedgerSort {
  if (s.sort !== "debtor" && s.sort !== "creditor") return s.sort;
  return side === "debtor" ? "creditor" : "debtor";
}

/**
 * What one side of a party's page (#980) is grouped by: the party is on every boon
 * there, so grouped by a name, it is by the other side's, as `sideSort` sorts.
 */
export function sideGroup(group: LedgerGroup, side: BoonSide): LedgerGroup {
  if (group !== "debtor" && group !== "creditor") return group;
  return side === "debtor" ? "creditor" : "debtor";
}
