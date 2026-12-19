/**
 * Private conversations between characters (#1465), on Discord or held in Horatio
 * (#1510): what the pages say of one, and a chosen name as Discord will write it.
 */
import type { ConversationOut, ConversationRequestOut, ConversationTroupeOut, RequestAnswerOut } from "../../api/types";

/** How often a conversation held in Horatio is asked for again while its page is open. */
export const CONVERSATION_REFRESH = 10_000;

/** How many of its latest messages its page shows, before asking for earlier ones. */
export const SHOWN = 200;

/** The most characters a chosen name keeps, as Discord allows in a channel's name. */
const NAME_LIMIT = 90;

/**
 * A name as Discord writes a text channel's, as Horatio makes it
 * (horatio.connectors.discord.channel_slug): lower case, no accents or punctuation,
 * words joined by hyphens, at most 90 characters. "The Boathouse!" is "the-boathouse".
 * Empty when it has no letter or digit.
 */
export function channelSlug(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return words.join("-").slice(0, NAME_LIMIT);
}

/** Where a conversation stands, in words: as its list and page say it. */
export function stateLabel(c: Pick<ConversationOut, "state" | "waiting_for"> & { place?: ConversationOut["place"]; held_at?: string | null }): string {
  if (c.state === "waiting") return "Waiting for approval";
  // Waiting for its busy characters to join it (#1508).
  if (c.state === "asking") return "Waiting to be joined";
  if (c.state === "queued") return "Queued";
  if (c.state === "closed") return "Closed";
  if (c.held_at) return "On hold";
  if (c.place === "horatio") return "Open";
  return c.waiting_for.some((w) => w.status === "absent") ? "Waiting for someone to join a server" : "Made";
}

/** Where a troupe holds conversations, in words. */
export const PLACE_LABEL = { discord: "On Discord", horatio: "In Horatio" } as const;

/** Why someone isn't in a conversation's channel yet. */
export function waitingLine(w: { name: string; status: string }): string {
  if (w.status === "absent") return `${w.name} has an invite to the server, and is let in once they've joined.`;
  if (w.status === "confirm") return `${w.name} is let in once a storyteller confirms their Discord username.`;
  return `${w.name} has no Discord account in Horatio: they can link one in Account › Sign-in.`;
}

/** Why a conversation is to close. */
export function closingWhy(reason: string | null | undefined): string {
  switch (reason) {
    case "departed":
      return "a character in it has died or retired";
    case "archived":
      return "someone in it chose to archive it";
    case "alone":
      return "it has one character left";
    case "duplicate":
      return "its characters have another conversation";
    case "idle":
      return "nobody has written in it for a while";
    case "by_hand":
      return "the troupe's staff closed it";
    case "ended":
      return "a member ended it";
    case "held":
      return "kept as it went on hold";
    default:
      return "it is being closed";
  }
}

/** Where a request for a busy character stands (#1508), in words. */
export function requestStateLabel(state: ConversationRequestOut["state"]): string {
  return { waiting: "Waiting", joined: "Joined", turned_away: "Turned away", lapsed: "Lapsed", withdrawn: "Withdrawn" }[state];
}

/** What one busy character's player did with a request (#1508), in words. */
export function answerLabel(a: Pick<RequestAnswerOut, "answer" | "kept_at">, request: ConversationRequestOut["state"]): string {
  if (a.answer === "joined") return "Joined";
  if (a.answer === "turned_away") return "Turned away";
  if (request === "lapsed") return a.kept_at ? "Kept waiting, then lapsed" : "Lapsed";
  if (request !== "waiting") return a.kept_at ? "Kept waiting" : "Didn't answer";
  return a.kept_at ? "Kept waiting" : "Waiting";
}

/** Why a character left a conversation. */
export function leftWhy(why: string | null | undefined): string {
  if (why === "final_death") return "met Final Death";
  if (why === "retired") return "retired";
  return "taken out";
}

/** The characters' names as a sentence lists them: "Agnes, Bram and Cora". */
export function listed(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The troupes where the viewer can ask now, and the one reason to show when they can't. */
export function askingTroupes(troupes: ConversationTroupeOut[]): { can: ConversationTroupeOut[]; why: string | null } {
  const shown = troupes.filter((t) => !t.unavailable && (t.as_player || t.on_behalf));
  const can = shown.filter((t) => !t.why_not);
  return { can, why: can.length ? null : (shown.find((t) => t.why_not)?.why_not ?? null) };
}
