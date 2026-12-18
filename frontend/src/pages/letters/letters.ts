/**
 * Letters between characters (#1473): what the pages say of one and of a troupe's settings,
 * and a reply's quoting.
 */
import { api, unwrap } from "../../api/client";
import type { LetterSettingsOut, LetterSummaryOut, LetterTroupeOut, StaffLetterOut } from "../../api/types";
import { listed } from "../conversations/conversations";

/** Whether a troupe's characters write letters, as its settings offer it. */
export const LETTER_MODES = [
  { value: "open", label: "Yes" },
  { value: "approval", label: "Yes, once a storyteller approves each" },
  { value: "off", label: "No", hint: "Nobody but staff writes one. Letters already sent stay, and still go out." },
] as const;

/** The in-world touches a troupe turns on for its letters (#1474), each off by default. */
export const LETTER_TOUCHES = [
  {
    key: "languages",
    label: "Written in a language",
    words: "in a language",
    hint: "One of the character's languages. A recipient whose character doesn't know it sees who sent it, and not its words, until they learn it.",
  },
  {
    key: "aliases",
    label: "Under an alias, or unsigned",
    words: "under an alias or unsigned",
    hint: "Signed as one of the character's Alternate Identities, or not at all. Its recipients never learn who wrote it; an alias can be answered, an unsigned letter can't.",
  },
  { key: "seals", label: "Sealed", words: "sealed", hint: "With a description of the seal. Before delivery, staff can break it as a story event." },
  {
    key: "couriers",
    label: "Sent by courier",
    words: "by courier",
    hint: "One of the character's Retainers carries it. Before delivery, staff can waylay the courier: the letter lost, or late.",
  },
] as const;

/**
 * The letter awards a troupe lets storytellers make from a downtime (#1494, backend:
 * horatio.letter_awards), each off by default, with what its (i) says.
 */
export const LETTER_AWARDS = [
  {
    key: "hidden",
    label: "Hidden letters",
    words: "may hide a letter",
    info: "On, a storyteller can award a character “May hide a letter” from its downtime response, for one letter until the next cycle opens. The character hides it away, to be delivered on a date or when staff say, and says how it's hidden. Its recipients learn nothing of it until then; staff see it under Game night › Letters. Off by default.",
  },
] as const;

/** The letter awards turned on, in words: "may hide a letter", or "none". */
export function awardsWords(s: Pick<LetterSettingsOut, "hidden">): string {
  const on = LETTER_AWARDS.filter((a) => s[a.key]).map((a) => a.words);
  return on.length ? on.join(", ") : "none";
}

/**
 * Letting a character burn a letter it received (#1498), off by default: the setting, the (i)
 * beside it, and the line the read-only settings add while it is on.
 */
export const LETTER_BURNING = {
  label: "Characters may destroy letters",
  info: "With it on, a character a letter came to can burn it from the letter's page. It is gone for that character, from its letters and notifications; its sender and other recipients keep theirs and aren't told. Staff still read it, marked burned, with when and by whom. The player can't undo it. Off by default.",
  words: "Characters may destroy the letters they receive.",
} as const;

/**
 * Packages (#1497, backend: horatio.letter_packages): a letter with an item or a letter
 * enclosed, off by default, and whether sending one takes a downtime action, on by default.
 * Each with what its (i) says.
 */
export const LETTER_PACKAGES = {
  packages: {
    label: "Packages",
    info: "On, a character can send a letter with something enclosed: an item it holds, or a letter it was sent. It goes to one character, and what it encloses moves to them when the letter is delivered, never before. Refused or stopped, nothing moves. A letter passed on is gone from the character who sent it. Off by default.",
  },
  package_downtime: {
    label: "Sending a package takes a downtime action",
    info: "On, the downtime form offers “Send a package”: the player writes the letter and chooses what to enclose, and it uses one of the character's actions. Staff accept or refuse it from its response; accepted, it goes out as letters do. Off, the write-letter page offers “Enclose something” instead, and the package waits for approval as letters do. On by default.",
  },
} as const;

/** Packages, in words: "" while off, else a sentence for the read-only settings. */
export function packagesWords(s: Pick<LetterSettingsOut, "packages" | "package_downtime">): string {
  if (!s.packages) return "";
  return s.package_downtime ? "Characters send packages, each a downtime action." : "Characters send packages with their letters.";
}

/** The touches turned on, in words: "in a language, sealed", or "none". */
export function touchesWords(s: Pick<LetterSettingsOut, "languages" | "aliases" | "seals" | "couriers">): string {
  const on = LETTER_TOUCHES.filter((t) => s[t.key]).map((t) => t.words);
  return on.length ? on.join(", ") : "none";
}

/** The allowance, in words: "3 letters each downtime cycle". */
export function allowanceWords(s: Pick<LetterSettingsOut, "allowance" | "allowance_count">): string {
  if (s.allowance === "none") return "No limit";
  const noun = s.allowance_count === 1 ? "letter" : "letters";
  return `${s.allowance_count} ${noun} each ${s.allowance === "cycle" ? "downtime cycle" : "week"}`;
}

/** How letters go out, in words, after "delivered". */
export function deliveryWords(s: Pick<LetterSettingsOut, "delivery" | "delay_hours" | "days_before">): string {
  switch (s.delivery) {
    case "at_once":
      return "at once";
    case "delay":
      return `${s.delay_hours} ${s.delay_hours === 1 ? "hour" : "hours"} after sending`;
    case "before_due":
      return s.days_before === 0 ? "together as downtimes are due" : `together ${s.days_before} ${s.days_before === 1 ? "day" : "days"} before downtimes are due`;
    default:
      return "by hand, by a storyteller";
  }
}

/** Where a letter stands, as its sender's side and staff read it. */
export function stateLabel(l: Pick<LetterSummaryOut, "state" | "held"> & Partial<Pick<LetterSummaryOut, "hidden">>): string {
  if (l.held && (l.state === "waiting" || l.state === "queued")) return "Held by the storytellers";
  if (l.hidden && l.state === "queued") return "Hidden";
  switch (l.state) {
    case "draft":
      return "Draft";
    case "waiting":
      return "Waiting for approval";
    case "queued":
      return "Waiting to be delivered";
    case "delivered":
      return "Delivered";
    case "refused":
      return "Refused";
    case "stopped":
      return "Stopped by the storytellers";
    case "lost":
      return "Lost on the way";
    case "ended":
      return "Ended by the storytellers";
    default:
      return "Couldn't be delivered";
  }
}

/**
 * When a letter waiting goes out, for its staff's queue (#1483), as the server works it out:
 * "goes out Fri 18 Dec, 7:00 pm", "goes out with the next cycle's batch", "held". `when`
 * writes a time; one already come goes "on the next round" of the delivery worker.
 */
export function goesOutWords(l: Pick<StaffLetterOut, "goes_out" | "goes_out_at">, delivery: LetterSettingsOut["delivery"], when: (at: string) => string, now: number = Date.now()): string {
  const at = l.goes_out_at;
  const timed = at ? (Date.parse(at) <= now ? "goes out on the next round" : `goes out ${when(at)}`) : null;
  const unTimed = delivery === "by_hand" ? "goes out when a storyteller delivers it" : "goes out with the next cycle's batch";
  switch (l.goes_out) {
    case "approval":
      return "goes out once approved";
    case "held":
      return "held";
    case "hidden":
      return at ? `hidden: ${timed}` : "hidden: goes out when staff deliver it";
    case "by_hand":
      return "goes out when a storyteller delivers it";
    case "late":
      return `late: ${timed ?? unTimed}`;
    case "batch":
      return timed ? `${timed}, with the batch` : unTimed;
    default:
      return timed ?? "goes out on the next round";
  }
}

/** Those a letter is to, the first `shown` by name: the rest are counted. */
export function shortTo(l: Pick<LetterSummaryOut, "recipients">, shown = 3): { names: string; more: number } {
  const names = l.recipients.map((r) => r.name);
  return { names: names.slice(0, shown).join(", "), more: Math.max(0, names.length - shown) };
}

/** Who a letter is to, as a sentence: "Cora Lind and Marcus Vale". */
export function toLine(l: Pick<LetterSummaryOut, "recipients">): string {
  return listed(l.recipients.map((r) => r.name));
}

/** Those it couldn't be delivered to, as they had died or retired. */
export function returnedLine(l: Pick<LetterSummaryOut, "recipients">): string | null {
  const gone = l.recipients.filter((r) => r.returned_why);
  if (!gone.length) return null;
  return `It couldn't be delivered to ${listed(gone.map((r) => r.name))}, who ${gone.length === 1 ? "has" : "have"} left the story, and doesn't count.`;
}

/** For staff (#1498): each recipient who burned it, when and by whom, as a sentence. */
export function burnedLines(l: Pick<LetterSummaryOut, "recipients">, when: (at: string) => string): string[] {
  return l.recipients.flatMap((r) => (r.burned_at ? [`${r.name} burned it on ${when(r.burned_at)}${r.burned_by ? `, by ${r.burned_by}` : ""}.`] : []));
}

/** A reply's subject: "Re: " once, before the one it answers. */
export function replySubject(subject: string): string {
  return /^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`.slice(0, 120);
}

/** The letter it answers, quoted at the top of a reply: each line after "> ". */
export function quoted(sender: string, body: string): string {
  const lines = body.trim().split("\n").map((line) => (line ? `> ${line}` : ">"));
  return `${sender} wrote:\n\n${lines.join("\n")}\n\n`;
}

/** The troupes where the viewer can write as the character now, and the one reason to show when they can't. */
export function writingTroupes(troupes: LetterTroupeOut[]): { can: LetterTroupeOut[]; why: string | null } {
  const shown = troupes.filter((t) => t.as_player || t.on_behalf);
  const can = shown.filter((t) => !t.why_not);
  const offered = shown.filter((t) => !t.unavailable || t.on_behalf);
  return { can, why: can.length ? null : (offered.find((t) => t.why_not)?.why_not ?? null) };
}

export type StaffAction = "approve" | "refuse" | "hold" | "release" | "stop" | "deliver" | "end";

/** A staff action on a letter, with the note its sender reads where it takes one. */
export function staffAct(letterId: string, action: StaffAction, note = "") {
  const path = { params: { path: { letter_id: letterId } } };
  switch (action) {
    case "approve":
      return unwrap(api.POST("/api/letters/{letter_id}/approve", path));
    case "refuse":
      return unwrap(api.POST("/api/letters/{letter_id}/refuse", { ...path, body: { note } }));
    case "hold":
      return unwrap(api.POST("/api/letters/{letter_id}/hold", { ...path, body: { note } }));
    case "release":
      return unwrap(api.POST("/api/letters/{letter_id}/release", path));
    case "stop":
      return unwrap(api.POST("/api/letters/{letter_id}/stop", { ...path, body: { note } }));
    case "end":
      return unwrap(api.POST("/api/letters/{letter_id}/end", { ...path, body: { note } }));
    default:
      return unwrap(api.POST("/api/letters/{letter_id}/deliver", path));
  }
}
