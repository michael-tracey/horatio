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

const SPECIAL: Record<string, [string, string]> = { lore_specializations: ["skills", "Lore"], linguistics_specializations: ["skills", "Linguistics"], contacts_specializations: ["backgrounds", "Contacts"] };
/** What a sheeted NPC's block is read against, by category: its name, whether it is rated, and the traits, some with the only rating they have. */
const SHEET: Record<string, [string, boolean, (string | [string, number])[]]> = {
  clan: ["Clan", false, ["Assamite", "Brujah", "Gangrel", "Nosferatu", "Toreador", "Ventrue"]],
  sect: ["Sect", false, ["Anarch", "Camarilla", "Sabbat"]],
  archetype: ["Archetype", false, ["Architect", "Fighter", "Loner"]],
  attributes: ["Attributes", true, ["Physical", "Social", "Mental"]],
  focus_physicals: ["Physical Focus", true, ["Strength", "Dexterity", "Stamina"]],
  focus_socials: ["Social Focus", true, ["Charisma", "Manipulation", "Appearance"]],
  focus_mentals: ["Mental Focus", true, ["Perception", "Intelligence", "Wits"]],
  skills: ["Skills", true, [
    "Academics", "Animal Ken", "Athletics", "Awareness", "Brawl", "Computer", "Crafts", "Dodge", "Drive", "Empathy", "Firearms", "Intimidation", "Investigation",
    "Leadership", "Linguistics", "Lore", "Medicine", "Melee", "Occult", "Performance", "Science", "Security", "Stealth", "Streetwise", "Subterfuge", "Survival",
  ]],
  lore_specializations: ["Lore Specialisations", true, ["Camarilla", "Custom"]],
  linguistics_specializations: ["Languages", true, ["French", "Latin", "Custom"]],
  disciplines: ["Disciplines", true, ["Animalism", "Auspex", "Celerity", "Dominate", "Fortitude", "Obfuscate", "Potence", "Presence", "Protean", "Thaumaturgy: Lure of Flames", "Thaumaturgy: Path of Blood"]],
  techniques: ["Techniques", true, [["Quick Hands, Quick Work", 1], ["Iron Grip", 1]]],
  rituals: ["Rituals", true, ["Thaumaturgy: Kiss of the Asp (Assamite)", "Thaumaturgy: Ward"]],
  paths: ["Path of Enlightenment/Humanity", true, ["Humanity", "Path of Caine"]],
  backgrounds: ["Backgrounds", true, ["Allies", "Contacts", "Generation", "Haven", "Resources", "Retainers"]],
  contacts_specializations: ["Contacts Specialisations", true, ["Police", "Custom"]],
  merits: ["Merits", true, [["Ambidextrous", 2], "Lucky"]],
  flaws: ["Flaws", true, [["Lesser Generation 1", 2], ["Lesser Generation 2", 4], "Addiction (Sedatives)", "Dark Secret"]],
};
/** What a troupe calling the clan by its later name sees (clanNames.ts). */
export const NAMED = (text: string) => text.replaceAll("Assamite", "Banu Haqim");

export const BOOK: Book = {
  traits: Object.entries(SHEET).flatMap(([category, [, rated, names]]) => names.map((t) => (typeof t === "string" ? { category, name: t, shown: NAMED(t), rated, fixed: null } : { category, name: t[0], shown: NAMED(t[0]), rated, fixed: t[1] }))),
  categories: Object.entries(SHEET).map(([key, [name]]) => ({ key, name, specializes: SPECIAL[key] ? { category: SPECIAL[key][0], name: SPECIAL[key][1] } : null })),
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

const POWERS: Record<string, string[]> = { Celerity: ["Alacrity", "Swiftness", "Rapidity", "Legerity", "Fleetness"], Potence: ["Prowess", "Might", "Vigor", "Intensity", "Puissance"], Auspex: ["Heightened Senses", "Aura Perception"] };
const DOTS_GENERATION = [undefined, 11, 9, 8, 7, 6];

/** A sheeted NPC as the server gives it for its stat block: its pools worked out from its traits, more simply than the server does. */
export function sheetSource(sent: Pick<Sent, "name" | "npc_kind"> & Partial<Sent>): Source {
  const numbers = sent.numbers ?? ({} as Partial<Sent["numbers"]>);
  const traits = sent.traits ?? [];
  const at = (category: string, name: string) => traits.find((t) => t.category === category && t.name === name)?.rating ?? 0;
  const k = BOOK.kinds.find((x) => x.key === sent.npc_kind)!;
  const n = (book: number, own?: number | null) => ({ book, own: own ?? null, now: own ?? book });
  const [physical, social, mental] = ["Physical", "Social", "Mental"].map((a) => at("attributes", a));
  const pool = (key: string, parts: [string, number][], more = {}) => ({ key, name: key, group: "", parts: parts.map(([label, value]) => ({ label, value })), total: parts.reduce((s, p) => s + p[1], 0), versus: null, adds_willpower: false, willpower_floor: 0, variants: [], notes: [], damage: null, switched: [], switch: null, challenge: null, swaps: [], ...more });
  const lesser = traits.find((t) => t.name.startsWith("Lesser Generation"))?.name;
  const generation = lesser ? (lesser.endsWith("2") ? 13 : at("backgrounds", "Generation") === 2 ? 10 : 12) : DOTS_GENERATION[at("backgrounds", "Generation")];
  return {
    character_id: "npc", name: sent.name, npc_kind_name: sent.custom_kind?.name ?? k.name, quick: false, items: [], stock: null, celerity_rounds: 0, generation: generation ?? null,
    numbers: {
      health: ["Healthy", "Injured", "Incapacitated"].map((name) => ({ name, ...n(3, numbers.health?.[name]) })),
      willpower: n(6, numbers.willpower),
      resource_name: sent.custom_kind?.resource.name ?? k.resource.name, resource_size: n(10, numbers.resource_size), resource_per_turn: n(1, numbers.resource_per_turn),
      tracks: (numbers.tracks ?? []).map((t, i) => ({ ...t, id: `t${i}` })), heals: numbers.heals ?? "", resists: numbers.resists ?? "", members: {},
    },
    powers: traits.filter((t) => t.category === "disciplines").flatMap((t) => (POWERS[t.name] ?? []).slice(0, t.rating ?? 0).map((name) => ({ key: `power:${t.name}/${name}`, of: t.name, name, note: `What ${name} does.`, page: "p. 122" }))),
    sheet: {
      blood: { most: 10, per_turn: 1, pool: null }, modifiers: [], equipment: [], equipped: [],
      traits: traits.map((t) => ({ ...t, detail: t.detail ?? "", category_name: SHEET[t.category]![0], group: "", attribute: null, pending_from: null, house: null, specializes: SPECIAL[t.category] ? { category: SPECIAL[t.category]![0], name: SPECIAL[t.category]![1] } : null })),
      pools: [
        pool("initiative", [["Physical", physical!]]), pool("dodge", [["Physical", physical!], ["Dodge", at("skills", "Dodge")]]),
        pool("attack:Brawl", [["Physical", physical!], ["Brawl", at("skills", "Brawl")]]),
        ...([["Mental", mental], ["Social", social], ["Physical", physical]] as const).map(([a, v]) => pool(`defense:${a}`, [[a, v!]], { adds_willpower: true })),
      ],
    } as unknown as Source["sheet"],
    changes: (sent.lines ?? []).map((l) => ({ line: l.line, label: l.label, text: l.text, explained: l.explained, replaced: l.replaced, for_good: true })),
  };
}
