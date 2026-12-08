import type { WorkItemOut } from "../../api/types";

type Item = Pick<
  WorkItemOut,
  "id" | "character_id" | "character_name" | "question" | "status" | "assigned_to_user_id" | "assigned_to_any_narrator" | "keyword" | "step" | "step_name" | "resolution"
>;

export type Status = "all" | "unassigned" | "assigned" | "written";

/** A status as a filter button or a badge says it. */
export const STATUS_NAMES: Record<Status, string> = { all: "All", unassigned: "Unassigned", assigned: "Assigned", written: "Written" };

/** Who a response is with: "none", "any" (any narrator) or a staff member's id. */
export function assigneeOf(item: Item): string {
  if (item.assigned_to_any_narrator) return "any";
  return item.assigned_to_user_id ?? "none";
}

export type ResponseFilter = { status: Status; assignee: string; question: string; keyword: string };

/** Whether a response shows under the filter; an empty assignee, question or keyword means any. */
export function shows(item: Item, filter: ResponseFilter): boolean {
  return (
    (filter.status === "all" || item.status === filter.status) &&
    (!filter.assignee || assigneeOf(item) === filter.assignee) &&
    (!filter.question || item.question === filter.question) &&
    (!filter.keyword || item.keyword === filter.keyword)
  );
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
