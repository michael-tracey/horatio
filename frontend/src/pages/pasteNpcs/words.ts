/**
 * Reading words staff typed by hand (#1693): what a trait, a kind or a label is, through
 * abbreviations and misspellings. Plain rules over short strings, so nothing pasted can make
 * it slow: a name is compared only up to NAME_MAX letters, and each pattern matches in one pass.
 */

const NAME_MAX = 60;

/** Its words alone, to compare by: "Animal-Ken " is "animal ken". */
export const plain = (text: string) =>
  text
    .slice(0, 400)
    .normalize("NFD")
    .replace(/[\p{M}'’]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();

/** The rules' names as plain has them, which are read against over and over. */
const plainNames = new Map<string, string>();
const plainName = (name: string) => {
  const known = plainNames.get(name);
  if (known !== undefined) return known;
  if (plainNames.size > 20_000) plainNames.clear();
  plainNames.set(name, plain(name));
  return plainNames.get(name)!;
};

/** How many letters apart two words are, up to `most`; more than that is `most` + 1. */
export function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most || a.length > NAME_MAX || b.length > NAME_MAX) return most + 1;
  let before = Array.from({ length: b.length + 1 }, (_, i) => i);
  let earlier: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let least = Math.min(before[j]! + 1, row[j - 1]! + 1, before[j - 1]! + same);
      // Two letters swapped are one slip, as in "Celeirty".
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) least = Math.min(least, earlier[j - 2]! + 1);
      row.push(least);
    }
    if (Math.min(...row) > most) return most + 1;
    earlier = before;
    before = row;
  }
  return Math.min(before[b.length]!, most + 1);
}

const SMALL = new Set(["the", "of", "a", "an", "and"]);
/** Without its small words: "Movement of the Mind" is "movement mind". */
const bare = (said: string) => said.split(" ").filter((w) => !SMALL.has(w)).join(" ");

/** How many slips a word this long is still known by. */
const slips = (word: string) => (word.length >= 9 ? 2 : word.length >= 5 ? 1 : 0);

/** What some words were taken for, and whether that is a guess for staff to check. */
export type Match<T> = { value: T; guess: boolean };

/**
 * The one of `names` some words mean: by name, whatever the case; by another name for it
 * (`also`); by the end of it ("Lure of Flames"); without its small words; by its start, if only one starts so; or with a
 * letter or two wrong, if only one is that near.
 */
export function nameMeant(text: string, names: readonly string[], also: Readonly<Record<string, string>> = {}): Match<string> | null {
  const said = plain(text);
  if (!said || said.length > NAME_MAX) return null;
  const exact = names.find((n) => plainName(n) === said);
  if (exact) return { value: exact, guess: false };
  const other = Object.hasOwn(also, said) ? also[said] : undefined;
  if (other && names.includes(other)) return { value: other, guess: true };
  const only = (found: string[]) => (found.length === 1 ? { value: found[0]!, guess: true } : null);
  const ends = only(names.filter((n) => n.includes(": ") && plainName(n.slice(n.indexOf(": ") + 2)) === said));
  if (ends) return { value: ends.value, guess: false };
  const words = bare(said);
  const less = words.includes(" ") ? only(names.filter((n) => bare(plainName(n)) === words || (n.includes(": ") && bare(plainName(n.slice(n.indexOf(": ") + 2))) === words))) : null;
  if (less) return less;
  if (said.length >= 3) {
    const starts = names.filter((n) => plainName(n).startsWith(said));
    if (starts.length) return only(starts);
  }
  const most = slips(said);
  if (!most) return null;
  const near = names.map((n) => ({ n, at: apart(said, plainName(n), most) })).filter((x) => x.at <= most);
  const best = Math.min(...near.map((x) => x.at));
  return only(near.filter((x) => x.at === best).map((x) => x.n));
}

/** Other names for skills and disciplines, as staff shorten them. */
export const ALSO: Record<string, string> = {
  ath: "Athletics", thrown: "Athletics", throwing: "Athletics", archery: "Athletics", bow: "Athletics", "thrown or bow": "Athletics",
  unarmed: "Brawl", fists: "Brawl", brawling: "Brawl", "hand to hand": "Brawl",
  guns: "Firearms", shooting: "Firearms", swords: "Melee", blades: "Melee",
  sneak: "Stealth", sneaking: "Stealth", hiding: "Stealth", driving: "Drive", lying: "Subterfuge", computers: "Computer", craft: "Crafts",
  "first aid": "Medicine", perform: "Performance", dodging: "Dodge", intim: "Intimidation", invest: "Investigation", lead: "Leadership",
  investigate: "Investigation", investigating: "Investigation", intimidate: "Intimidation", intimidating: "Intimidation",
  ani: "Animalism", animal: "Animalism", dem: "Dementation", dom: "Dominate", pro: "Protean", obf: "Obfuscate", pot: "Potence", sec: "Security",
  med: "Medicine", per: "Performance", dement: "Dementation",
};

/** Other names for the kinds of NPC, by the kind's key. */
export const KINDS_ALSO: Record<string, string> = {
  vamp: "vampire", vampires: "vampire", vampiric: "vampire", kindred: "vampire", cainite: "vampire", shovelhead: "vampire", shovelheads: "vampire",
  ghouls: "ghoul", ghouled: "ghoul", revenant: "ghoul",
  mortals: "mortal", human: "mortal", humans: "mortal", kine: "mortal", civilian: "mortal",
  inquisitor: "hunter_inquisition", inquisition: "hunter_inquisition", arcanum: "hunter_arcanum", twilight: "hunter_twilight", "project twilight": "hunter_twilight",
  drone: "twilight_drone", simulacrum: "arcanum_simulacrum",
  werewolves: "werewolf", garou: "werewolf", lupine: "werewolf", lupines: "werewolf",
  magus: "mage", wizard: "mage", magi: "mage", mages: "mage",
  faerie: "fae", fairy: "fae", changeling: "fae", faeries: "fae",
  ghost: "wraith", ghosts: "wraith", wraiths: "wraith", demons: "demon",
};

/** Those of a kind that go by a name of their own, one or many of them: its tribes, traditions and the like. */
const OF_KINDS: Record<string, string[]> = {
  werewolf: [
    "black fury", "black furies", "bone gnawer", "bone gnawers", "child of gaia", "children of gaia", "fianna", "get of fenris", "glass walker", "glass walkers", "red talon", "red talons",
    "shadow lord", "shadow lords", "silent strider", "silent striders", "silver fang", "silver fangs", "stargazer", "stargazers", "uktena", "wendigo", "black spiral dancer", "black spiral dancers", "black spiral", "black spirals",
  ],
  mage: [
    "akashic brotherhood", "akashic brother", "akashic", "celestial chorus", "cult of ecstasy", "cultist of ecstasy", "dreamspeaker", "dreamspeakers", "euthanatos", "order of hermes", "hermetic", "hermetics",
    "sons of ether", "son of ether", "verbena", "virtual adept", "virtual adepts", "hollow one", "hollow ones", "nephandi", "nephandus", "technocrat", "technocrats", "technocracy",
  ],
  fae: ["boggan", "boggans", "eshu", "nocker", "nockers", "pooka", "pookas", "redcap", "redcaps", "satyr", "satyrs", "sidhe", "sluagh", "troll", "trolls", "kithain"],
  wraith: ["spectre", "spectres", "specter", "specters"],
};
export const KIND_WITHIN: Record<string, string> = Object.fromEntries(Object.entries(OF_KINDS).flatMap(([kind, names]) => names.map((n) => [n, kind])));
