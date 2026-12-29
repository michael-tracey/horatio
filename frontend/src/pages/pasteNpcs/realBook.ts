import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NpcKind } from "../troupe/npcKinds";
import type { Book } from "./reader";

/**
 * For the tests here: the rules' own names, from the backend's rules data, so that what is
 * pasted is read against all of them and not only testBook.ts's few. Only what the reader looks
 * at is taken: each table's one-line values, which is all those names are kept in.
 */

const DATA = join(__dirname, "../../../../backend/src/horatio/rules/data");

type Table = { of: string; get: (key: string) => string | undefined; text: string };

/** The file's tables, "[[traits]]" and the like, with their text and one-line values. */
const tables = (file: string): Table[] =>
  readFileSync(join(DATA, file), "utf8")
    .split(/^(?=\[\[)/m)
    .slice(1)
    .map((text) => ({ of: /^\[\[(.*)\]\]/.exec(text)![1]!, text, get: (key) => new RegExp(`^${key} = (.*)$`, "m").exec(text)?.[1] }));
const string = (value: string | undefined) => (value === undefined ? undefined : (JSON.parse(value) as string));

const traits = ["bns_met_vampire.toml", "bns_met_vampire_traits.toml", "bns_met_vampire_status.toml"].flatMap((f) => tables(f)).filter((t) => t.of === "traits");
const names = (category: string) => traits.filter((t) => string(t.get("category")) === category).map((t) => string(t.get("name"))!);

function kinds(): NpcKind[] {
  const found: NpcKind[] = [];
  for (const t of tables("bns_met_npc_kinds.toml")) {
    if (t.of === "kinds.numina") found.at(-1)!.numina.push({ name: string(t.get("name"))! } as NpcKind["numina"][number]);
    // Volume 2's, which a troupe has to choose, are left out.
    if (t.of !== "kinds" || t.get("variant")) continue;
    const spends = t.get("resource");
    const value = (key: string) => within(spends, key);
    const mortal = string(t.get("nature")) !== "supernatural";
    found.push({
      key: string(t.get("key"))!, name: string(t.get("name"))!, custom: t.get("custom") === "true", vol2: null, numina: [], pools: [], powers: [],
      health_per_rating: Number(t.get("health_per_rating") ?? 1), rating_max: Number(t.get("rating_max") ?? 5), rating_min: Number(t.get("rating_min") ?? 1),
      resource: spends === "false" ? { name: "", size: 0, per_turn: 0, regains: "", sized: null } : { name: value("name") ?? "Blood", size: Number(value("size") ?? (mortal ? 5 : 10)), per_turn: Number(value("per_turn") ?? 1), regains: value("regains") ?? "", sized: null },
    } as unknown as NpcKind);
  }
  return found;
}

/** What is in a table's one-line table: "specializes = { category = "skills", name = "Lore" }". */
const within = (value: string | undefined, key: string) => new RegExp(`${key} = (?:"([^"]*)"|(\\d+))`).exec(value ?? "")?.slice(1).find(Boolean);

const categories = tables("bns_met_vampire.toml")
  .filter((t) => t.of === "categories")
  .map((t) => ({ key: string(t.get("key"))!, name: string(t.get("name"))!, rated: t.get("rated") !== "false", special: t.get("specializes") }));

export const REAL_BOOK: Book = {
  traits: traits.map((t) => {
    const [category, name, rating] = [string(t.get("category"))!, string(t.get("name"))!, within(t.get("properties"), "\\brating")];
    return { category, name, shown: name, rated: !!categories.find((c) => c.key === category)?.rated, fixed: rating ? Number(rating) : null };
  }),
  categories: categories.map(({ key, name, special }) => ({ key, name, specializes: special ? { category: within(special, "category")!, name: within(special, "name")! } : null })),
  kinds: kinds(), skills: names("skills"), disciplines: names("disciplines"), clans: names("clan"), elders: names("elder_disciplines") };
