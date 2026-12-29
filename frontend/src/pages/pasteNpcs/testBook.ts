import type { StatBlockSourceOut } from "../../api/types";
import type { components } from "../../api/schema";
import type { NpcKind } from "../troupe/npcKinds";
import { kindPools, type Book } from "./reader";

/** For the tests here: a few kinds and traits to read against, and a stand-in for what the
 * server makes of a Stock NPC (horatio.rules.stock), which the end-to-end test does for real. */

type Resource = Partial<NpcKind["resource"]> & { name: string };

const kind = (key: string, name: string, resource: Resource, more: Partial<NpcKind> = {}): NpcKind => ({
  key, name, book: "", page: 489, to_page: null, group: "supernatural", nature: "supernatural", custom: false, elder: false, has_vol2: false, any_discipline: key === "vampire",
  health_per_rating: 1, notes: [], numina: [], panels: {} as NpcKind["panels"], paths_max: null, pools: [], powers: [], rating_max: 5, rating_min: 1,
  specialization_label: "", specializations: [], vol2: null, ...more, resource: { size: 10, per_turn: 1, regains: "", sized: null, ...resource },
});

export const BOOK: Book = {
  kinds: [
    kind("vampire", "Vampire", { name: "Blood" }),
    kind("ghoul", "Ghoul", { name: "Blood", size: 5 }),
    kind("mortal", "Mortal", { name: "Blood", size: 5, per_turn: 0 }, { nature: "mortal" }),
    kind("hunter_inquisition", "Vampire Hunter: Inquisition", { name: "Blood", size: 5, per_turn: 0 }, {
      nature: "mortal",
      pools: [{ name: "True Faith", most: "rating", needs: [], from_rating: 0 } as unknown as NpcKind["pools"][number]],
    }),
    kind("twilight_drone", "Twilight Drone", { name: "", size: 0, per_turn: 0 }, { rating_min: 5 }),
    kind("werewolf", "Werewolf", { name: "Rage", per_turn: 3 }, { health_per_rating: 2 }),
    kind("mage", "Mage", { name: "Essence" }),
    kind("fae", "Fae", { name: "Glamour" }),
    kind("custom", "Custom", { name: "Blood" }, { custom: true }),
  ],
  skills: [
    "Academics", "Animal Ken", "Athletics", "Awareness", "Brawl", "Computer", "Crafts", "Dodge", "Drive", "Empathy", "Firearms", "Intimidation", "Investigation",
    "Leadership", "Linguistics", "Lore", "Medicine", "Melee", "Occult", "Performance", "Science", "Security", "Stealth", "Streetwise", "Subterfuge", "Survival",
  ],
  disciplines: ["Animalism", "Auspex", "Celerity", "Chimerstry", "Dementation", "Dominate", "Fortitude", "Obfuscate", "Potence", "Presence", "Protean", "Thaumaturgy: Lure of Flames", "Thaumaturgy: Path of Blood"],
  clans: ["Brujah", "Gangrel", "Nosferatu", "Toreador", "Ventrue"],
  elders: ["Auspex: Clairvoyance", "Potence: Earth Shock"],
};

type Sent = components["schemas"]["PastedNpcIn"];
type Source = StatBlockSourceOut;

const SIZES: Record<string, [string, number | null]> = { alpha: ["Alpha", 3], beta: ["Beta", 5], delta: ["Delta", 10], omega: ["Omega", null] };

/** A Stock NPC as the server gives it for its stat block. */
export function stockSource(sent: Partial<Sent> & { name: string; npc_kind: string; rating: number }, changes: Source["changes"] = []): Source {
  const { rating, count = 1, specializations = [], numbers = {} as Partial<Sent["numbers"]>, custom_kind: custom } = sent;
  const k = BOOK.kinds.find((x) => x.key === sent.npc_kind)!;
  const resource = custom ? { ...custom.resource, sized: null } : k.resource;
  const n = (book: number, own?: number | null) => ({ book, own: own ?? null, now: own ?? book });
  const name = custom?.name ?? k.name;
  const size = sent.size ? SIZES[sent.size]! : null;
  return {
    character_id: "npc", name: sent.name, npc_kind_name: name, quick: false, items: [], sheet: null, celerity_rounds: 0, generation: null, powers: [],
    numbers: {
      health: [{ name: "Health levels", ...n(rating * k.health_per_rating, numbers.health?.["Health levels"]) }],
      willpower: n(0, numbers.willpower),
      resource_name: resource.name,
      resource_size: n(Number(resource.size), numbers.resource_size),
      resource_per_turn: n(Number(resource.per_turn), numbers.resource_per_turn),
      tracks: (numbers.tracks ?? []).map((t, i) => ({ ...t, id: `t${i}` })),
      heals: numbers.heals ?? "", resists: numbers.resists ?? "", members: numbers.members ?? {},
    },
    stock: {
      count, rating, notes: sent.notes ?? "", item_members: {}, npc_kind: sent.npc_kind, custom_kind: custom ?? null, specializations, kind: { ...k, name },
      stats: {
        rating, pool: rating * 2, health: rating * k.health_per_rating, willpower: 0, retests: false, rules: [], built_in: [], resource,
        pools: kindPools(k, rating, specializations).map((p) => ({ name: p.name, most: p.boxes })),
        size: size && { key: sent.size, name: size[0] }, attacks: size ? size[1] : 1,
        skill_pools: specializations.filter((s) => s.type === "skill").map((s) => ({ name: s.name, pool: rating * 2 + 5 })),
        powers: specializations.filter((s) => s.type === "power").map((s) => ({ name: s.name, dots: Math.ceil(rating / 2) })),
      },
    } as unknown as Source["stock"],
    changes: [
      ...changes.filter((c) => !sent.put_back?.includes(c.line)),
      ...(sent.lines ?? []).map((l) => ({ line: l.line, label: l.label, text: l.text, explained: l.explained, replaced: l.replaced, for_good: true })),
    ],
  };
}
