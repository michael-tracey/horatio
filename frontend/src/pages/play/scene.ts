/**
 * The Scene view's pins: which of a troupe's characters are on a scene's page, in
 * the order they were added. Scenes are kept on the server (issue #231); what a
 * browser kept before that, one scene per troupe, is offered to be saved once.
 */

const key = (troupeId: string) => `horatio.scene.${troupeId}`;

/** The characters this browser kept for a troupe before scenes were on the server; none if it kept nothing. */
export function deviceScene(troupeId: string, storage: Storage | undefined = globalThis.localStorage): string[] {
  try {
    const raw = storage?.getItem(key(troupeId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? [...new Set(parsed.filter((id): id is string => typeof id === "string"))] : [];
  } catch {
    return [];
  }
}

/** Forget the browser's old scene for a troupe, once it is saved or dismissed. */
export function forgetDeviceScene(troupeId: string, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.removeItem(key(troupeId));
  } catch {
    // Storage that cannot be written cannot keep the old scene either.
  }
}

/** The scene with a character pinned at the end; as it was if already there. */
export function pin(ids: string[], characterId: string): string[] {
  return ids.includes(characterId) ? ids : [...ids, characterId];
}

export function unpin(ids: string[], characterId: string): string[] {
  return ids.filter((id) => id !== characterId);
}

/**
 * The name to offer a Quick NPC by (#1299), from what was typed in the scene's search:
 * trimmed, and only when no character has that name already. Null for none.
 */
export function quickName(typed: string, characters: { character_name: string }[]): string | null {
  const name = typed.trim().replace(/\s+/g, " ");
  if (!name) return null;
  const q = name.toLocaleLowerCase();
  return characters.some((c) => c.character_name.trim().toLocaleLowerCase() === q) ? null : name;
}

/** Characters whose names have what was typed in them, those starting with it first. */
export function findPins<T extends { character_name: string }>(characters: T[], typed: string): T[] {
  const q = typed.trim().toLocaleLowerCase();
  if (!q) return characters;
  const named = characters.filter((c) => c.character_name.toLocaleLowerCase().includes(q));
  const starts = (c: T) => (c.character_name.toLocaleLowerCase().startsWith(q) ? 0 : 1);
  return [...named].sort((a, b) => starts(a) - starts(b));
}

/** The parts of a card that can be open; several at once. */
export type Section = "pools" | "powers" | "log" | "reset";

const openKey = (characterId: string) => `horatio.scene.open.${characterId}`;
const sections: readonly string[] = ["pools", "powers", "log", "reset"];

/** The sections left open on a character's card; none if the browser keeps nothing. */
export function loadOpen(characterId: string, storage: Storage | undefined = globalThis.localStorage): Section[] {
  try {
    const raw = storage?.getItem(openKey(characterId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((s): s is Section => sections.includes(s)) : [];
  } catch {
    return [];
  }
}

export function saveOpen(characterId: string, open: Section[], storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (open.length) storage?.setItem(openKey(characterId), JSON.stringify(open));
    else storage?.removeItem(openKey(characterId));
  } catch {
    // Private windows and full storage keep nothing; the card stays as it is in memory.
  }
}

/** The sections with one opened, or closed if it was open. */
export function toggleOpen(open: Section[], section: Section): Section[] {
  return open.includes(section) ? open.filter((s) => s !== section) : [...open, section];
}

/**
 * What a card's turn order is worked out from: its initiative now, then the
 * attributes that break a tie. `focus` is whether a character has a focus in the
 * attribute its initiative comes from; `stock` marks a Stock NPC, which has none.
 */
export type Rank = { initiative: number; mental: number; physical: number; social: number; focus?: boolean; stock?: boolean };

/**
 * A Stock NPC's turn order (#1326). The book gives it no initiative (core pp. 276,
 * 489–490), so this is the troupe's ruling: its initiative is its test pool, rating × 2,
 * and its Physical, Social and Mental all count as that pool too.
 */
export function stockRank(pool: number): Rank {
  return { initiative: pool, mental: pool, physical: pool, social: pool, focus: false, stock: true };
}

type Placed = { id: string; at: number; rank: Rank };

/** Which of two goes first by initiative, then Mental, Physical and Social, then who was put in the scene first: negative for `a`. */
function before(a: Placed, b: Placed): number {
  const order = (r: Rank) => [r.initiative, r.mental, r.physical, r.social];
  const [x, y] = [order(a.rank), order(b.rank)];
  const first = x.findIndex((v, i) => v !== y[i]);
  return first < 0 ? a.at - b.at : y[first]! - x[first]!;
}

/**
 * The pins in turn order (MET: VtM core p. 276; issue #371): the highest initiative
 * first, a tie going to the higher Mental, then Physical, then Social, and then to
 * whoever was put in the scene first. A Stock NPC (#1326) ranks by `stockRank`, but
 * with no attribute focuses it loses a tie to every character with a focus in the
 * attribute their initiative comes from, and otherwise takes the same tie-breaks;
 * Stock NPCs tied with each other go in the order they were added. A card with no
 * initiative yet, still loading, goes after them all in the order they were added.
 */
export function byInitiative(ids: string[], ranks: Record<string, Rank | undefined>): string[] {
  const cards = ids.map((id, at) => ({ id, at, rank: ranks[id] }));
  const ranked = cards.filter((c): c is Placed => !!c.rank);
  const totals = [...new Set(ranked.map((c) => c.rank.initiative))].sort((a, b) => b - a);
  const order = totals.flatMap((total) => {
    const tied = ranked.filter((c) => c.rank.initiative === total);
    const sheeted = tied.filter((c) => !c.rank.stock).sort(before);
    const stock = tied.filter((c) => c.rank.stock);
    if (stock.length === 0) return sheeted;
    // After the last with a focus, then past any the tie-breaks put first: the tie-breaks
    // alone can't rank a Stock NPC against both. Its attributes are all its initiative,
    // so it seldom loses one.
    let at = sheeted.findLastIndex((c) => c.rank.focus) + 1;
    while (at < sheeted.length && before(sheeted[at]!, stock[0]!) < 0) at++;
    return [...sheeted.slice(0, at), ...stock, ...sheeted.slice(at)];
  });
  return [...order, ...cards.filter((c) => !c.rank)].map((c) => c.id);
}

const sortKey = "horatio.scene.sort";

/** Whether this device sorts scene cards by initiative; it stays as the storyteller left it. */
export function loadSorted(storage: Storage | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(sortKey) === "initiative";
  } catch {
    return false;
  }
}

export function saveSorted(sorted: boolean, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (sorted) storage?.setItem(sortKey, "initiative");
    else storage?.removeItem(sortKey);
  } catch {
    // Kept for this visit only.
  }
}
