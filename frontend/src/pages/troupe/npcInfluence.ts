/** A cycle's NPC influence tab's spends, warnings and words (#1363; backend: horatio.npc_influence). */
import type { InfluenceActionOut, InfluenceEntryOut, NpcInfluenceRowOut, NpcSpendIn } from "../../api/types";
import { TYPE_NAMES, type InfluenceType } from "../../influence";
import { targetBody, targetForm, type TargetForm } from "./InfluenceEffects";

/** A spend not saved yet, on one NPC's row. */
export type Spend = {
  key: string;
  character_id: string;
  type: InfluenceType;
  action_key: string;
  specialization: string;
  purpose: string;
  times: number;
  target: TargetForm;
};

/** What a spend says, without whose it is: what Give the selected gives each. */
export type SpendFields = Omit<Spend, "key" | "character_id">;

export const BLANK: SpendFields = { type: "elite", action_key: "", specialization: "", purpose: "", times: 1, target: targetForm(undefined) };

let made = 0;
/** A key for a new spend, unique on the page. */
export function newKey(): string {
  made += 1;
  return `s${made}`;
}

/** A spend for an NPC, from the fields given, or a blank one of the type it has most of. */
export function spendFor(row: NpcInfluenceRowOut, fields?: SpendFields): Spend {
  const best = [...row.types].sort((a, b) => b.rating - a.rating)[0]?.type ?? "elite";
  return { key: newKey(), character_id: row.character_id, ...(fields ?? { ...BLANK, type: best as InfluenceType }) };
}

/** A spend entered for the cycle before, to enter again. */
export function fromEntry(entry: InfluenceEntryOut, characterId: string): Spend {
  return {
    key: newKey(),
    character_id: characterId,
    type: entry.type,
    action_key: entry.action_key ?? "",
    specialization: entry.specialization,
    purpose: entry.purpose,
    times: entry.times,
    target: targetForm(entry),
  };
}

/** Assigned NPCs take no spends here: their assignees spend in their downtime. */
export function takesSpends(row: NpcInfluenceRowOut): boolean {
  return row.assigned_to.length === 0;
}

/** Copy last cycle: each NPC's spends entered on the tab in the cycle before, for those that take spends. */
export function copyLast(rows: NpcInfluenceRowOut[]): Spend[] {
  return rows.filter(takesSpends).flatMap((row) => row.previous.map((entry) => fromEntry(entry, row.character_id)));
}

/** The spend to send. */
export function spendBody(spend: Spend): NpcSpendIn {
  return {
    character_id: spend.character_id,
    type: spend.type,
    action_key: spend.action_key,
    specialization: spend.specialization,
    purpose: spend.purpose,
    times: spend.times,
    target: targetBody(spend.target, spend.action_key),
  };
}

/** A spend is ready to save once it has an action and is taken at least once. */
export function ready(spend: Spend): boolean {
  return !!spend.action_key && spend.times >= 1;
}

/**
 * What the row's spends would do that staff may not mean, as the backend warns
 * after saving: an action above the NPC's rating (one less with one of its own
 * specialisations, MET: VtM core p. 512), or more actions than it has this cycle.
 * Warnings, never refusals.
 */
export function rowWarnings(row: NpcInfluenceRowOut, spends: Spend[], actions: Record<InfluenceType, InfluenceActionOut[]>, cycleName: string): string[] {
  const found: string[] = [];
  const mine = spends.filter((s) => s.character_id === row.character_id);
  for (const spend of mine) {
    const action = actions[spend.type]?.find((a) => a.key === spend.action_key);
    const use = row.types.find((t) => t.type === spend.type);
    if (!action || action.level == null || !use) continue;
    const specialised = !!spend.specialization && use.specializations.includes(spend.specialization);
    if (action.level > use.rating + (specialised ? 1 : 0)) {
      const type = TYPE_NAMES[spend.type];
      found.push(`${row.name}: ${action.label} needs ${type} ${action.level}, or ${action.level - 1} with one of its ${type} specialisations; it has ${type} ${use.rating}.`);
    }
  }
  for (const use of row.types) {
    const adding = mine.filter((s) => s.type === use.type).reduce((n, s) => n + s.times, 0);
    const total = use.logged + adding;
    if (adding && total > use.actions) {
      const type = TYPE_NAMES[use.type as InfluenceType];
      found.push(`${row.name} has ${use.actions} ${type} ${use.actions === 1 ? "action" : "actions"} in ${cycleName}, and this makes ${total}.`);
    }
  }
  return found;
}

/** Where an assigned NPC's downtime stands in the cycle. */
export function downtimeText(state: NpcInfluenceRowOut["downtime"]): string | null {
  switch (state) {
    case "not_taking_part":
      return "Not in this cycle";
    case "not_started":
      return "Downtime not started";
    case "draft":
      return "Downtime in draft";
    case "submitted":
      return "Downtime submitted";
    default:
      return null;
  }
}

/** "Elite 3 · 1 of 3 actions used". */
export function useText(use: NpcInfluenceRowOut["types"][number]): string {
  return `${TYPE_NAMES[use.type as InfluenceType]} ${use.rating} · ${use.logged} of ${use.actions} ${use.actions === 1 ? "action" : "actions"} used`;
}

/** The rows to show: whose names have the text in them, and with a rating in the type if one is chosen. */
export function shownRows(rows: NpcInfluenceRowOut[], text: string, type: "" | InfluenceType): NpcInfluenceRowOut[] {
  const q = text.trim().toLocaleLowerCase();
  return rows.filter((r) => (!q || r.name.toLocaleLowerCase().includes(q)) && (!type || (r.types.find((t) => t.type === type)?.rating ?? 0) > 0));
}

/** "Saved E1, E2 and E3; added to E4." */
export function savedText(made: string[], addedTo: string[]): string {
  const list = (ids: string[]) => (ids.length > 1 ? `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}` : (ids[0] ?? ""));
  const parts = [made.length ? `Logged ${list(made)}` : "", addedTo.length ? `added to ${list(addedTo)}` : ""].filter(Boolean);
  const text = parts.join("; ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
