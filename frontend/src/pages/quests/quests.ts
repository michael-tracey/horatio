/**
 * Quests (issue #323; MET: VTM Vol. II Issue 1, pp. 99-110): the words shown for
 * them, and the alternatives a quest requirement is built from.
 */
import type { RequirementIn } from "../../api/types";
import { tabCrumbs, type Crumb } from "../../components/Breadcrumb";

/** The trail to a troupe's Quests, above its list of quests, a quest and a new one (#1344). */
export function questsCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return tabCrumbs(troupeId, troupeName, "Quests", "quests");
}

export type Option = RequirementIn["options"][number];
export type OptionKind = Option["kind"];

/** What a requirement's alternative can be, as the builder offers them. */
export const OPTION_KINDS: { value: OptionKind; label: string }[] = [
  { value: "trait", label: "A trait at a rating" },
  { value: "aspect", label: "A clan, bloodline or sect" },
  { value: "influence", label: "Expend influence" },
  { value: "background", label: "Expend background dots" },
  { value: "status", label: "Expend a status trait" },
  { value: "pool", label: "Expend Willpower or Blood" },
  { value: "action", label: "Expend a downtime action" },
  { value: "item", label: "Lend an item" },
  { value: "text", label: "Something else, in words" },
];

export const TRAIT_KINDS: { value: string; label: string }[] = [
  { value: "skills", label: "Skill" },
  { value: "focus", label: "Attribute focus" },
  { value: "backgrounds", label: "Background" },
  { value: "merits", label: "Merit" },
  { value: "flaws", label: "Flaw" },
  { value: "disciplines", label: "Discipline" },
  { value: "power", label: "Discipline power" },
  { value: "techniques", label: "Technique" },
  { value: "rituals", label: "Ritual" },
];

/** One alternative as the builder's form holds it: every field, as typed. */
export type OptionDraft = {
  kind: OptionKind;
  category: string;
  name: string;
  rating: string;
  specialization: string;
  aspect: string;
  type: string;
  level: string;
  area: string;
  dots: string;
  pool: string;
  amount: string;
  action_kind: string;
  item: string;
  text: string;
};

export function emptyDraft(kind: OptionKind = "trait"): OptionDraft {
  return {
    kind,
    category: "skills",
    name: "",
    rating: "1",
    specialization: "",
    aspect: "clan",
    type: "elite",
    level: "1",
    area: "",
    dots: "1",
    pool: "willpower",
    amount: "1",
    action_kind: "general",
    item: "",
    text: "",
  };
}

/** The most the server takes (horatio.quest_requirements; RequirementIn in api/quests.py):
 * refused as it is added, not when the quest it waits for is built. */
export const MOST = { rating: 10, pool: 20, alternatives: 6, name: 200, action: 100, words: 500 };

const whole = (value: string, least: number): number | null => {
  const n = Number(value);
  return Number.isInteger(n) && n >= least ? n : null;
};

/** The alternative to send, or what is missing. */
export function optionFrom(d: OptionDraft): Option | string {
  const name = d.name.trim();
  switch (d.kind) {
    case "trait": {
      const rating = whole(d.rating, 0);
      if (!name) return "Name the trait.";
      if (rating === null) return "Give the rating as a number.";
      if (rating > MOST.rating) return `The rating is ${MOST.rating} at most.`;
      return { kind: "trait", category: d.category as "skills", name, rating, specialization: d.specialization.trim() };
    }
    case "aspect":
      if (!name) return "Name the clan, bloodline or sect.";
      return { kind: "aspect", aspect: d.aspect as "clan", name };
    case "influence": {
      const level = whole(d.level, 1);
      if (level === null) return "Give the level as a number.";
      if (level > MOST.rating) return `The level is ${MOST.rating} at most.`;
      return { kind: "influence", type: d.type as "elite", level, area: d.area.trim() };
    }
    case "background": {
      const dots = whole(d.dots, 1);
      if (!name) return "Name the background.";
      if (dots === null) return "Give the dots as a number.";
      if (dots > MOST.rating) return `The dots are ${MOST.rating} at most.`;
      return { kind: "background", name, dots };
    }
    case "status":
      return { kind: "status", name };
    case "pool": {
      const amount = whole(d.amount, 1);
      if (amount === null) return "Give the amount as a number.";
      if (amount > MOST.pool) return `The amount is ${MOST.pool} at most.`;
      return { kind: "pool", pool: d.pool as "willpower", amount };
    }
    case "action":
      return { kind: "action", action_kind: d.action_kind.trim() || "general" };
    case "item":
      if (!d.item.trim()) return "Say what is lent.";
      return { kind: "item", item: d.item.trim() };
    case "text":
      if (!d.text.trim()) return "Say what is needed.";
      return { kind: "text", text: d.text.trim() };
  }
}

/** All the alternatives, or the first thing missing ("Alternative 2: Name the trait."). */
export function optionsFrom(drafts: OptionDraft[]): Option[] | string {
  if (drafts.length > MOST.alternatives) return `A requirement has ${MOST.alternatives} alternatives at most.`;
  const found: Option[] = [];
  for (const [i, d] of drafts.entries()) {
    const option = optionFrom(d);
    if (typeof option === "string") return drafts.length > 1 ? `Alternative ${i + 1}: ${option}` : option;
    found.push(option);
  }
  return found;
}

/** Whether anything in the form would be lost: a field filled in, or a kind chosen that needs nothing more. */
export function requirementStarted(drafts: OptionDraft[]): boolean {
  return drafts.some((d) => {
    const empty = emptyDraft(d.kind);
    return (Object.keys(empty) as (keyof OptionDraft)[]).some((key) => d[key].trim() !== empty[key]) || typeof optionFrom(d) !== "string";
  });
}

const INFLUENCE: Record<string, string> = { elite: "Elite", underworld: "Underworld" };
const POOLS: Record<string, string> = { willpower: "Willpower", blood: "Blood" };

/** An alternative as the quest will show it, before the server has it (the words of `label` in horatio.quest_requirements). */
export function optionLabel(o: Option): string {
  switch (o.kind) {
    case "trait": {
      const special = o.specialization ? ` (${o.specialization})` : "";
      const rating = o.rating > 1 || !special ? ` ${o.rating}` : "";
      return `${o.name}${special}${rating}`;
    }
    case "aspect":
      return `${o.name} (${o.aspect})`;
    case "influence":
      return `Expend ${INFLUENCE[o.type] ?? o.type} ${o.level}${o.area ? ` (${o.area})` : ""}`;
    case "background":
      return `Expend ${o.name} ${o.dots}`;
    case "status":
      return o.name ? `Expend ${o.name} status` : "Expend a status trait";
    case "pool":
      return `Expend ${o.amount} ${POOLS[o.pool] ?? o.pool}`;
    case "action": {
      const kind = o.action_kind.replaceAll("_", " ");
      return kind === "general" ? "Expend a downtime action" : `Expend a ${kind} action`;
    }
    case "item":
      return `Lend ${o.item}`;
    case "text":
      return o.text;
  }
}

/** "Medicine 3 or Science (Biology)". */
export function requirementLabel(options: Option[]): string {
  return options.map(optionLabel).join(" or ");
}

const REQUEST_STATUS: Record<string, string> = {
  waiting: "Waiting",
  new: "New",
  working: "Being worked on",
  answered: "Answered",
  withdrawn: "Withdrawn",
};

/** A request's status as the player or staff read it. */
export function requestStatus(status: string): string {
  return REQUEST_STATUS[status] ?? status;
}

/** How staff answered, as a word. */
export function outcomeText(outcome: string | null | undefined): string {
  if (outcome === "quest") return "with a quest";
  if (outcome === "not_needed") return "not needed";
  if (outcome === "refused") return "refused";
  if (outcome === "done") return "done";
  return "";
}

const QUEST_STATUS: Record<string, string> = {
  draft: "Being built",
  active: "Under way",
  completed: "Completed",
  failed: "Failed",
  closed: "Closed",
};

export function questStatus(status: string): string {
  return QUEST_STATUS[status] ?? status;
}

const CATEGORY: Record<string, string> = { simple: "Simple", complex: "Complex", epic: "Epic" };

/** "Complex 2", as the troupe writes a quest's type; "Simple 4 · Downtime only" for one run only through downtime. */
export function questType(q: { category: string; difficulty: number; downtime_only?: boolean }): string {
  const type = `${CATEGORY[q.category] ?? q.category} ${q.difficulty}`;
  return q.downtime_only ? `${type} · Downtime only` : type;
}

/** A quest offered to a Quest action: "The Lost Journal: Complex 2 · scenario 1 of 2 · choosing it joins the party". */
export function questChoiceText(q: {
  name: string;
  category: string;
  difficulty: number;
  downtime_only: boolean;
  role: string;
  scenario?: number | null;
  scenario_count: number;
}): string {
  const parts = [questType(q)];
  if (q.scenario) parts.push(`scenario ${q.scenario} of ${q.scenario_count}`);
  if (q.role === "invited" || q.role === "offered") parts.push("choosing it joins the party");
  return `${q.name}: ${parts.join(" · ")}`;
}

/** What the book gives a quest being built (pp. 99-100), before the server has it to say. */
export function bookGuidance(category: string, difficulty: number): { requirements: number; scenarios: number } {
  const per: Record<string, [number, number]> = { simple: [1, 0], complex: [2, 1], epic: [3, 2] };
  const [r, s] = per[category] ?? [1, 0];
  return { requirements: r * difficulty, scenarios: Math.max(1, s * difficulty) };
}

/** The book's guide for a quest of this type (pp. 99-100), never a limit. */
export function guidanceText(g: { requirements: number; scenarios: number }): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return `The book gives this ${plural(g.requirements, "requirement")} and ${plural(g.scenarios, "scenario")}.`;
}

/** How many requirements a quest being built has, said after the book's guide. */
export function soFarText(requirements: number): string {
  if (requirements === 0) return "It has no requirements yet.";
  return `It has ${requirements} ${requirements === 1 ? "requirement" : "requirements"} so far.`;
}

const ROLES: Record<string, string> = {
  leader: "Leader",
  joined: "In the party",
  invited: "Shared with you",
  offered: "Open to join",
  left: "Left",
};

export function roleText(role: string): string {
  return ROLES[role] ?? role;
}

const OFFERS: Record<string, string> = {
  character: "For one character",
  chosen: "Offered to chosen characters",
  unlocked: "Unlocked by another quest",
  troupe: "Posted to the troupe",
};

export function offerText(offer: string): string {
  return OFFERS[offer] ?? offer;
}

/** "1 of 4 requirements met", as staff glance at a character's quests (#614). */
export function requirementsMetText(requirements: { met: boolean }[]): string {
  if (requirements.length === 0) return "No requirements yet";
  const met = requirements.filter((r) => r.met).length;
  return `${met} of ${requirements.length} ${requirements.length === 1 ? "requirement" : "requirements"} met`;
}

/** "Scenario 2: passed". */
export function resultText(r: { number: number; result: string | null }): string {
  return `Scenario ${r.number}: ${r.result === "passed" ? "passed" : "failed"}`;
}

/** Who meets one alternative now, of the party's checks. */
export function meetsNow(checks: { name: string; meets: (boolean | null)[] }[], option: number): string[] {
  return checks.filter((c) => c.meets[option] === true).map((c) => c.name);
}

// --- running a scenario (#1378; Vol. II Issue 1, pp. 101-105) ---------------------------------

export type Outcome = "win" | "tie" | "loss";

export const OUTCOMES: { value: Outcome; label: string }[] = [
  { value: "win", label: "Win: succeeds" },
  { value: "tie", label: "Tie: succeeds, with a consequence" },
  { value: "loss", label: "Loss: fails, with a consequence" },
];

const SAID: Record<string, string> = { win: "won", tie: "tied", loss: "lost" };

/** "Bram tied". */
export function testedText(name: string, outcome: string): string {
  return `${name} ${SAID[outcome] ?? outcome}`;
}

/** The book's half rule (p. 101): passed if at least half the party succeed, by a win or a tie. */
export function halfRule(outcomes: string[]): "passed" | "failed" {
  const successes = outcomes.filter((o) => o === "win" || o === "tie").length;
  return successes * 2 >= outcomes.length ? "passed" : "failed";
}

/** "2 of 3 succeed: it passes". */
export function halfRuleText(outcomes: string[]): string {
  const successes = outcomes.filter((o) => o === "win" || o === "tie").length;
  return `${successes} of ${outcomes.length} succeed: it ${halfRule(outcomes) === "passed" ? "passes" : "fails"}`;
}

type Consequence = { key: string; needs?: string | null; amount: number; backgrounds: string[] };
type Losable = { items: unknown[]; backgrounds: { trait: string; dots: number }[] };

/** Whether the book lets this member be given it: the item and backgrounds ones only to one with that to lose. */
export function canLose(c: Consequence, member: Losable): boolean {
  if (c.needs === "item") return member.items.length > 0;
  if (c.needs === "backgrounds") return member.backgrounds.filter((b) => c.backgrounds.includes(b.trait)).reduce((n, b) => n + b.dots, 0) >= c.amount;
  return true;
}

/**
 * Why a consequence can't be chosen for this member now, or null if it can: a type already
 * suffered in the scenario waits until every type has been (p. 101), counting only those the
 * member could be given.
 */
export function refusedWhy(c: Consequence, all: Consequence[], used: Record<string, number>, member: Losable): string | null {
  if (!canLose(c, member)) return "nothing to lose";
  const counts = all.filter((x) => canLose(x, member)).map((x) => used[x.key] ?? 0);
  const least = Math.min(...counts);
  return (used[c.key] ?? 0) > least ? "suffered already" : null;
}

/** How often each consequence has been suffered: in earlier runs of the scenario, and chosen above. */
export function usedCounts(keys: (string | null | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of keys) if (k) out[k] = (out[k] ?? 0) + 1;
  return out;
}
