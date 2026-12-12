import type { WorkItemOut } from "../../api/types";

type Item = Pick<
  WorkItemOut,
  "id" | "character_id" | "character_name" | "question" | "status" | "assigned_to_user_id" | "assigned_to_any_narrator" | "keyword" | "step" | "step_name" | "resolution"
> &
  Partial<Pick<WorkItemOut, "progress_kind">>;

export type Status = "all" | "unassigned" | "assigned" | "written";

/** A status as a filter button or a badge says it. */
export const STATUS_NAMES: Record<Status, string> = { all: "All", unassigned: "Unassigned", assigned: "Assigned", written: "Written" };

/** Who a response is with: "none", "any" (any narrator) or a staff member's id. */
export function assigneeOf(item: Item): string {
  if (item.assigned_to_any_narrator) return "any";
  return item.assigned_to_user_id ?? "none";
}

/** `kind` is what the cycle's progress counts a response under (`progress_kind`): an action kind, "quest" or "custom". */
export type ResponseFilter = { status: Status; assignee: string; question: string; keyword: string; kind?: string };

/** Whether a response shows under the filter; an empty assignee, question, keyword or kind means any. */
export function shows(item: Item, filter: ResponseFilter): boolean {
  return (
    (filter.status === "all" || item.status === filter.status) &&
    (!filter.assignee || assigneeOf(item) === filter.assignee) &&
    (!filter.question || item.question === filter.question) &&
    (!filter.keyword || item.keyword === filter.keyword) &&
    (!filter.kind || item.progress_kind === filter.kind)
  );
}

const FILTER_KEYS = ["status", "assignee", "question", "keyword", "kind"] as const;

/**
 * The Responses tab's filter, from its address (#1431), so the Downtime dashboard can
 * link straight to the work: `?status=unassigned`, `?assignee=any`, `?kind=general`.
 * Anything missing or unknown means any.
 */
export function filterFromParams(params: URLSearchParams): Required<ResponseFilter> {
  const status = params.get("status");
  return {
    status: status && status in STATUS_NAMES ? (status as Status) : "all",
    assignee: params.get("assignee") ?? "",
    question: params.get("question") ?? "",
    keyword: params.get("keyword") ?? "",
    kind: params.get("kind") ?? "",
  };
}

/** The address's params for a filter, leaving out what means any; other params stay as they are. */
export function filterParams(filter: Partial<ResponseFilter>, now: URLSearchParams = new URLSearchParams()): URLSearchParams {
  const next = new URLSearchParams(now);
  for (const key of FILTER_KEYS) {
    const value = filter[key];
    if (value === undefined) continue;
    if (!value || (key === "status" && value === "all")) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

/** The kinds the responses are counted under, each once, in the order they first come. */
export function kindsOf(items: Item[]): string[] {
  return [...new Set(items.flatMap((i) => (i.progress_kind ? [i.progress_kind] : [])))];
}

/** The keywords the responses have (#509), each once, in the troupe's resolution order. */
export function keywordsOf(items: Item[]): string[] {
  return [...new Set([...items].sort((a, b) => a.resolution - b.resolution).map((i) => i.keyword))];
}

export type StepGroup<T extends Item> = { step: number; name: string; items: T[] };

/** Responses in the troupe's resolution order (#509), under each step of it. */
export function byStep<T extends Item>(items: T[]): StepGroup<T>[] {
  const groups: StepGroup<T>[] = [];
  for (const item of [...items].sort((a, b) => a.resolution - b.resolution)) {
    const last = groups[groups.length - 1];
    if (last && last.step === item.step) last.items.push(item);
    else groups.push({ step: item.step, name: item.step_name, items: [item] });
  }
  return groups;
}

/** The questions the responses answer, each once, in the order they first come. */
export function questionsOf(items: Item[]): string[] {
  return [...new Set(items.map((i) => i.question))];
}

export type CharacterGroup<T extends Item> = { characterId: string; name: string; items: T[] };

/** Responses by character, in the order they come (the server sorts them by name). */
export function byCharacter<T extends Item>(items: T[]): CharacterGroup<T>[] {
  const groups = new Map<string, CharacterGroup<T>>();
  for (const item of items) {
    let group = groups.get(item.character_id);
    if (!group) {
      group = { characterId: item.character_id, name: item.character_name, items: [] };
      groups.set(item.character_id, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

/** "3 responses", "1 response". */
export const responsesCount = (n: number) => (n === 1 ? "1 response" : `${n} responses`);

/**
 * An NPC's response, as staff see it marked (#1361): "NPC", and for running staff the
 * people it is assigned to, who filled it in. Null for a PC's.
 */
export function npcNote(item: { npc_played_by?: string[] | null }): string | null {
  const by = item.npc_played_by;
  if (by == null) return null;
  return by.length ? `NPC, played by ${by.map((h) => `@${h}`).join(", ")}` : "NPC";
}
