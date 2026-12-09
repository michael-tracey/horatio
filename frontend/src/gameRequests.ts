import type { GameRequestOut } from "./api/types";

/** Asking the storytellers at a game (#1371): what a request is, said in words. */

export type RequestKind = GameRequestOut["kind"];

/** The kinds a player picks from, in the order the Play View offers them. */
export const REQUEST_KINDS: {
  value: RequestKind;
  label: string;
  hint: string;
}[] = [
  {
    value: "scene",
    label: "A scene",
    hint: "Somewhere you want to be, or someone to meet.",
  },
  {
    value: "rules",
    label: "A rules question",
    hint: "A ruling you need before you act.",
  },
  {
    value: "contacts",
    label: "Contacts",
    hint: "One piece of information about a plot, or an influence action last month: one use this game.",
  },
  {
    value: "allies",
    label: "Allies",
    hint: "Call on a group of allies for help that suits them: one use this game.",
  },
  {
    value: "other",
    label: "Something else",
    hint: "Anything else for a storyteller.",
  },
];

const KIND_LABELS: Record<RequestKind, string> = {
  scene: "Scene",
  rules: "Rules question",
  contacts: "Contacts",
  allies: "Allies",
  other: "Something else",
};

/** What was asked for: its kind, or the Contacts or Allies it went through. */
export function requestWhat(
  r: Pick<GameRequestOut, "kind" | "trait_label">,
): string {
  return r.trait_label || KIND_LABELS[r.kind];
}

/** Whether a kind spends a use of a background. */
export const spendsUse = (kind: RequestKind) =>
  kind === "contacts" || kind === "allies";

/** Whether staff can still work on it. */
export const isOpen = (r: Pick<GameRequestOut, "status">) =>
  r.status === "waiting" || r.status === "claimed";

/** Where a request stands, as its player and staff read it. */
export function requestStatus(
  r: Pick<GameRequestOut, "status" | "claimed_by" | "kind" | "use_returned">,
): string {
  switch (r.status) {
    case "waiting":
      return "Waiting for a storyteller";
    case "claimed":
      return r.claimed_by ? `${r.claimed_by.display_name} has it` : "Taken";
    case "answered":
      return "Answered";
    case "closed":
      return "Closed with no answer";
    case "withdrawn":
      return spendsUse(r.kind)
        ? r.use_returned
          ? "Withdrawn, its use given back"
          : "Withdrawn, its use spent"
        : "Withdrawn";
    case "unanswered":
      return "Unanswered: the game ended";
  }
}
