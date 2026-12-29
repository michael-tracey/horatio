import type { Reading } from "./reader";

/** For the tests here: what of a paste its reading neither read nor listed, which must be nothing (#1693). */

/** Words that only say what is beside them, or how it is set out: the reader's headings and units. */
const SAYS = new Set(
  (
    "a an and the of is in st nd rd th stock npc rating rated kind type name how many member members x group health levels level boxes hp hl blood bp pool pools points traits vitae willpower wp max maximum spend spends up to per each every round rnd rd turn trn " +
    "specialisations specialisation specializations specialization specialised specialized unspecialised unspecialized specs skills abilities powers disciplines discs heals healing resists test tests size carries carrying equipment gear items notes staff " +
    "attributes clan generation gen merits flaws backgrounds rituals morality healthy injured incapacitated focus"
  ).split(" "),
);
/** What each of these spends, which is not said again once its kind is. */
const SPENDS: Record<string, string> = { werewolf: "rage", demon: "faith", wraith: "pathos", fae: "glamour", mage: "essence" };
const words = (text: string) => (text.normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase().match(/\p{L}+|\d+/gu) ?? []);
const SYMBOL = /[\p{Extended_Pictographic}\p{So}]\u{fe0f}?/gu;

/** Every word and number a value holds, and the names it has them by. */
const textsIn = (value: unknown): string[] => (value && typeof value === "object" ? Object.entries(value).flatMap(([key, v]) => [key, ...textsIn(v)]) : [String(value)]);

/** Each word, number and row of boxes of the text that its reading has nowhere. */
export function unread(text: string, { npcs, leftOut }: Reading): string[] {
  // Its own text, kept whole for staff to look back at, isn't it being read.
  const found = textsIn([npcs.map((n) => ({ ...n, source: "" })), leftOut]).join("\n");
  // Health drawn in its three parts is said in each.
  const inParts = npcs.map((n) => String(Object.values(n.parts ?? {}).reduce((all, x) => all + x, 0)));
  const has = new Set([...words(found), ...inParts, ...npcs.flatMap((n) => (n.resource === undefined ? [] : (SPENDS[n.kind ?? ""] ?? [])))]);
  const missed = words(text).filter((w) => !SAYS.has(w) && !has.has(w));
  for (const line of text.split("\n")) {
    if (found.includes(line.trim())) continue;
    const rows = line.match(/[\p{Extended_Pictographic}\p{So}](?:[\u{fe0f} /]*[\p{Extended_Pictographic}\p{So}])*/gu) ?? [];
    for (const row of rows) if (!has.has(String(row.match(SYMBOL)!.length)) && !found.includes(row)) missed.push(row);
  }
  return missed;
}
