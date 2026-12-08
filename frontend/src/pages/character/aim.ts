import type { TargetChoiceOut } from "../../api/types";

/** An action's extra fields, as the form keeps them. */
type Fields = Record<string, unknown> | undefined;

export type Counter = "cancel" | "observe";
export const COUNTER_NAMES: Record<Counter, string> = { cancel: "Cancel", observe: "Observe" };

/** The characters an action is aimed at, by id (#507). */
export function aimedAt(fields: Fields): string[] {
  const raw = fields?.aimed_at;
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

/** Those not listed an action is aimed at, in the player's words (#1362). */
export function namedOf(fields: Fields): string[] {
  const raw = fields?.aimed_at_named;
  return Array.isArray(raw) ? raw.filter((w): w is string => typeof w === "string" && w !== "") : [];
}

/** How many an action is aimed at, listed or not. */
export function aimCount(fields: Fields): number {
  return aimedAt(fields).length + namedOf(fields).length;
}

/** The most an action names people not listed, and the longest name (backend: horatio.targets). */
export const MOST_NAMED = 5;
export const NAMED_LENGTH = 200;

export function counterOf(fields: Fields): Counter | null {
  const raw = fields?.counter;
  return raw === "cancel" || raw === "observe" ? raw : null;
}

export function projectOf(fields: Fields): string {
  return typeof fields?.project_id === "string" ? fields.project_id : "";
}

/** The fields with `key` set, or left out when `value` is empty. */
function withField(fields: Fields, key: string, value: unknown): Record<string, unknown> {
  const { [key]: _old, ...rest } = fields ?? {};
  const empty = value == null || value === "" || (Array.isArray(value) && value.length === 0);
  return empty ? rest : { ...rest, [key]: value };
}

/**
 * The fields aimed at `ids`. A Cancel or Observe is aimed at one character, so it goes
 * when there is any other number of them, listed or not.
 */
export function withTargets(fields: Fields, ids: string[]): Record<string, unknown> {
  const aimed = withField(fields, "aimed_at", ids);
  return aimCount(aimed) === 1 ? aimed : withField(aimed, "counter", null);
}

/**
 * The fields aimed at someone not listed, in `words`: trimmed, each once whatever its
 * case. As with characters, a Cancel or Observe goes unless it is aimed at one.
 */
export function withNamed(fields: Fields, words: string[]): Record<string, unknown> {
  const kept: string[] = [];
  for (const w of words.map((w) => w.split(/\s+/).filter(Boolean).join(" "))) {
    if (w && !kept.some((k) => k.toLowerCase() === w.toLowerCase())) kept.push(w);
  }
  const aimed = withField(fields, "aimed_at_named", kept);
  return aimCount(aimed) === 1 ? aimed : withField(aimed, "counter", null);
}

export function withCounter(fields: Fields, counter: Counter | null): Record<string, unknown> {
  return withField(fields, "counter", counter);
}

export function withProject(fields: Fields, projectId: string): Record<string, unknown> {
  return withField(fields, "project_id", projectId);
}

/**
 * The actions an answer costs: two when it is aimed at someone whose Haven doubles
 * it (MET: VTM p. 102), unless staff say it isn't against them.
 */
export function actionCost(fields: Fields, targets: TargetChoiceOut[], notAgainst = false): number {
  if (notAgainst) return 1;
  const ids = new Set(aimedAt(fields));
  return targets.some((t) => ids.has(t.id) && t.cost > 1) ? 2 : 1;
}
