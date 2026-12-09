import type { UpkeepIn, UpkeepOut } from "../../api/types";

/** Actions of `kind` the character's own upkeep spends this cycle (#1375): those it pays itself. */
export function upkeepSpent(lines: UpkeepOut[], kind: string): number {
  return lines.filter((u) => u.paid === "self" && u.action_kind === kind).reduce((n, u) => n + u.actions, 0);
}

/** Every line's choice as sent, with one changed. */
export function withChoice(lines: UpkeepOut[], change: UpkeepIn): UpkeepIn[] {
  return lines.map((u) => (u.flaw === change.flaw ? change : { flaw: u.flaw, paid: u.paid, delegate: u.delegate ?? "" }));
}

/** The lines as they will be once `sent` is saved: shown while it saves. */
export function pending(lines: UpkeepOut[], sent: UpkeepIn[] | undefined): UpkeepOut[] {
  if (!sent) return lines;
  return lines.map((u) => {
    const s = sent.find((x) => x.flaw === u.flaw);
    return s ? { ...u, paid: s.paid, delegate: s.delegate ?? "" } : u;
  });
}

/** "1 general action", "2 general actions". */
export function actionsText(u: UpkeepOut): string {
  return `${u.actions} ${u.action_kind.replace(/_/g, " ")} ${u.actions === 1 ? "action" : "actions"}`;
}

/** How a line stands, for staff: "paid (1 general action)", "done for them by Agnes", "waived this cycle". */
export function upkeepStanding(u: UpkeepOut): string {
  if (u.waived) return "waived this cycle";
  if (u.paid === "self") return `paid (${actionsText(u)})`;
  if (u.paid === "delegated") return `done for them by ${u.delegate}`;
  return `not paid: ${u.unpaid_text.charAt(0).toLowerCase()}${u.unpaid_text.slice(1)}`;
}
