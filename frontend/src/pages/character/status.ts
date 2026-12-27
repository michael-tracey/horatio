import type { BanOut, DerivedOut, EndingOut, JurisdictionOut, PassivesLostOut, PatronChoiceOut, SectDatesOut, SuppressionOut } from "../../api/types";
import { pageLabel } from "../../components/TraitInfo";

/** What a status no book describes (the Independent Alliance's) does. */
export const NO_RULES_YET = "No rules yet: no book describes it, so the storytellers say what it does.";

/** The flaw that takes the passive bonuses of fleeting status, with its page: "Notoriety (MET: VTM p. 264)"; null without it. */
export function lostText(lost: PassivesLostOut | null | undefined): string | null {
  if (!lost) return null;
  const page = pageLabel(lost.page);
  return page ? `${lost.name} (${page})` : lost.name;
}

/**
 * What a status does while held. A fleeting one does nothing for a character with
 * Notoriety, and says so in place of the bonus: spending it is unchanged. Abiding and
 * innate status keep theirs, whatever the name.
 */
export function heldText(passive: string | undefined, type: string, lost: PassivesLostOut | null | undefined): string | null {
  if (!passive) return null;
  const why = type === "Fleeting" && passive !== "None." ? lostText(lost) : null;
  return why ? `Held: no bonus, with ${why}. Spending it still works.` : `Held: ${passive}`;
}

/** "2 more games", "1 more game". */
function games(n: number): string {
  return `${n} more game${n === 1 ? "" : "s"}`;
}

/**
 * When a held status ends, in a line: "Ends after 2 more games, and not before 26
 * Nov 2026", "Ends with the game it was given at", "Lasts while Warned is held; then
 * after 2 more games". `day` writes an API day ("2026-11-26").
 */
export function endingText(ending: EndingOut, day: (d: string) => string): string {
  if (ending.boonbreaker) return ending.text;
  if (ending.this_game) return ending.games_left ? "Ends with the game it was given at" : "Ends now";
  const after = [
    ending.games_left ? `after ${games(ending.games_left)}` : "",
    ending.not_before ? `not before ${day(ending.not_before)}` : "",
  ].filter(Boolean);
  const then = after.length ? after.join(", and ") : "once nothing else holds it";
  if (ending.while_held) return `Lasts while ${ending.while_held} is held; then ends ${then}`;
  return after.length ? `Ends ${then}` : "Ends now";
}

/**
 * What suppresses the fleeting status, and when it comes back: "Fleeting status
 * suppressed for defying a Commander (Defied the Prince): back after 2 more games,
 * and not before 26 Nov 2026."
 */
export function suppressedText(s: Pick<SuppressionOut, "text" | "reason" | "ending">, day: (d: string) => string): string {
  const why = `Fleeting status suppressed ${s.text}${s.reason ? ` (${s.reason})` : ""}`;
  if (!s.ending) return `${why}.`;
  const back = s.ending.this_game ? "back when the game ends" : endingText(s.ending, day).replace(/^Ends /, "back ");
  return `${why}: ${back}.`;
}

/**
 * Why the fleeting cap is what it is, when it is not the usual 5: "Cap: a lesser
 * ban: 3 · Tainted Embrace: 1 less". Empty when nothing changes it.
 */
export function capText(why: string[] | undefined): string {
  return why?.length ? `Cap: ${why.join(" · ")}` : "";
}

/** A character no sect has Accepted, holding a sect's fleeting status through a merit. */
export function outsiderText(s: { outsider_sect?: string | null; outsider_through?: string | null }): string {
  return `Accepted by no sect. As ${s.outsider_through ?? "a merit"} allows, it holds fleeting ${s.outsider_sect} status.`;
}

/**
 * A held status that takes status away, in a line: "Agnes holds Bloodhunted: its
 * titles, social age and merits give it no status while it does, and it holds no
 * fleeting status."
 */
export function takenText(name: string, by: string): string {
  return `${name} holds ${by}: its titles, social age and merits give it no status while it does, and it holds no fleeting status.`;
}

/** The kinds of status, in the order the Status & Titles tab lists them. */
const TYPES = ["Accepted", "Abiding", "Innate", "Fleeting", "Negative"];

/** Where a status's type comes in the list: unknown types last. */
export function typeOrder(type: string): number {
  const i = TYPES.indexOf(type);
  return i < 0 ? TYPES.length : i;
}

/**
 * Where a derived status comes from, in words: "the title Seneschal (while the
 * Prince is absent)", "the social age Elder", "the Loyalist faction", or the merit
 * that gives it. `home` is the home troupe's name: a title held elsewhere says where.
 */
export function sourceText(d: Pick<DerivedOut, "kind" | "source" | "condition" | "troupe_name">, home: string | null): string {
  const where = d.troupe_name && d.troupe_name !== home ? ` in ${d.troupe_name}` : "";
  const what =
    d.kind === "title"
      ? `the title ${d.source}${where}`
      : d.kind === "social_age"
        ? `the social age ${d.source}`
        : d.kind === "faction"
          ? `the ${d.source} faction`
          : d.source;
  return d.condition ? `${what} (${d.condition})` : what;
}

/** A status the character's title, social age, faction or merits give, with every source of it. */
export type DerivedLine = { name: string; type: string; sources: string[] };

/**
 * Derived status as the list shows it, a line per status: the same status from a
 * title and a social age is one line naming both. Abiding before innate, and
 * otherwise in the order given.
 */
export function derivedLines(derived: DerivedOut[], home: string | null): DerivedLine[] {
  const found = new Map<string, DerivedLine>();
  for (const d of derived) {
    const key = `${d.type}/${d.name}`;
    const line = found.get(key) ?? { name: d.name, type: d.type, sources: [] };
    const source = sourceText(d, home);
    if (!line.sources.includes(source)) line.sources.push(source);
    found.set(key, line);
  }
  return [...found.values()].sort((a, b) => typeOrder(a.type) - typeOrder(b.type));
}

/** A patron as the list shows it: "Elena Varga (Prince)", or the name alone. */
export function patronLabel(choice: Pick<PatronChoiceOut, "name" | "title">): string {
  return choice.title ? `${choice.name} (${choice.title})` : choice.name;
}

/** The patrons matching what was typed, by name or title, those starting with it first. */
export function findPatrons<T extends Pick<PatronChoiceOut, "name" | "title">>(choices: T[], typed: string): T[] {
  const q = typed.trim().toLocaleLowerCase();
  if (!q) return choices;
  const found = choices.filter((c) => patronLabel(c).toLocaleLowerCase().includes(q));
  const starts = (c: T) => (c.name.toLocaleLowerCase().startsWith(q) ? 0 : 1);
  return [...found].sort((a, b) => starts(a) - starts(b));
}

/**
 * Status is used only on characters in the user's jurisdiction in the last 30 days
 * (MET: VTM p. 314): the warning when the character has not checked in at the troupe
 * in that time, or null when it has. Never a refusal.
 */
export function jurisdictionText(name: string, j: JurisdictionOut | null | undefined, day: (d: string) => string): string | null {
  if (!j || j.within) return null;
  const last = j.last_check_in ? `last checked in at ${j.troupe_name} on ${day(j.last_check_in)}` : `has never checked in at ${j.troupe_name}`;
  return `${name} ${last}. Status is used only on characters in the user's jurisdiction in the last 30 days (MET: VTM p. 314): be sure ${name} was.`;
}

/** A character's sect dates in a line, or null when none is recorded: "Joined 3 Mar 2026 · before that Sabbat, left 1 Feb 2026". */
export function sectDatesText(dates: SectDatesOut | null | undefined, day: (d: string) => string): string | null {
  if (!dates) return null;
  const parts = [dates.joined_on ? `Joined ${day(dates.joined_on)}` : "", dates.former_sect && dates.left_on ? `before that ${dates.former_sect}, left ${day(dates.left_on)}` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** Why a ban judged by the sect dates holds or not. */
export function datedBanText(name: string, ban: Pick<BanOut, "by_sheet" | "lapses_on">, day: (d: string) => string): string {
  if (ban.by_sheet && ban.lapses_on) return `It applies by ${name}'s sect dates, until ${day(ban.lapses_on)}: then it lapses by itself.`;
  return `It does not apply: ${name}'s sect dates say so.`;
}
