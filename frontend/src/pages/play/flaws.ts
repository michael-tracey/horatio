import type { FlawHurt, FlawReminder, FlawRetest, PlayView } from "../../api/types";
import type { Challenge } from "./challenge";
import { causeOf, incapacitated, makeTap, resultOf, type Shown, type ShownEntry, type Tap } from "./tracker";

/**
 * What the character's flaws do at a game beyond a pool (#1617), from the rules data
 * by way of the Play View (horatio/flaws_in_play.py): damage to itself, dearer healing
 * and the retests it can't take. What only the table can judge is said, not enforced.
 */

type TapWhat = Parameters<typeof makeTap>[0];
/** A view kept on the phone from before has no flaws. */
type Flawed = Partial<Pick<PlayView, "flaws">>;

/** The flaws that hurt the character as Blood is spent, or Beast traits are gained. */
export function hurtsOn(view: Flawed, on: FlawHurt["on"]): FlawHurt[] {
  return (view.flaws?.hurts ?? []).filter((h) => h.on === on);
}

/** The damage a flaw does with a change, as a tap to make with it; null for none. */
export function damageFrom(view: Flawed & Pick<PlayView, "blood" | "beast" | "panels">, what: TapWhat): TapWhat | null {
  if (what.kind !== "change" || what.unhurt) return null;
  const amount = what.amount ?? 0;
  // What it really changes: no more Blood than is left, nor traits than there is room for.
  const [on, changed] =
    what.tracker === "blood"
      ? (["blood", Math.min(-amount, view.blood.value)] as const)
      : what.tracker === "beast" && view.panels.beast
        ? (["beast", Math.min(amount, view.beast.most - view.beast.value)] as const)
        : ([null, 0] as const);
  const hurt = on && changed > 0 ? hurtsOn(view, on)[0] : undefined;
  return hurt ? { kind: "change", tracker: "health", amount: hurt.each ? changed : 1, damage: hurt.damage, note: hurt.name } : null;
}

/**
 * The taps one tap makes: itself, and the damage a flaw does with it. Undoing either
 * of the two undoes both.
 */
export function tapsFor(view: Shown | undefined, what: TapWhat, gameId: string | null | undefined, now: Date = new Date()): Tap[] {
  const first = makeTap(what, gameId, now);
  if (!view) return [first];
  if (what.kind === "undo" && what.undoes) {
    const other = causeOf(what.undoes) ?? resultOf(what.undoes);
    const paired = view.log.some((e) => e.id === other && !e.undone);
    return paired ? [first, makeTap({ kind: "undo", undoes: other }, gameId, now)] : [first];
  }
  const damage = damageFrom(view, what);
  const id = damage && resultOf(first.id);
  // A moment later, so the log always has it after what caused it.
  return damage && id ? [first, makeTap({ ...damage, id }, gameId, new Date(now.getTime() + 1))] : [first];
}

/** The extra Blood for each point the character heals of its own damage with Blood. */
export function healingExtra(view: Flawed): number {
  return (view.flaws?.healing ?? []).reduce((sum, h) => sum + h.blood, 0);
}

/** What the flaws say beside a tracker now: some only while Incapacitated. */
export function remindersAt(view: Flawed & Parameters<typeof incapacitated>[0], at: FlawReminder["at"]): FlawReminder[] {
  return (view.flaws?.reminders ?? []).filter((r) => r.at === at && (r.when !== "incapacitated" || incapacitated(view)));
}

/** The note on a Willpower retest's spend, for a flaw that makes a game's first one dearer. */
export const RETEST = "a retest";

/** What the flaws do to retests now, for the Throws tab. */
export type Retesting = {
  limits: FlawRetest[];
  /** The next Willpower retest is the game's first, and dearer; `unsure` where only the player knows if it is. */
  first: { willpower: number; unsure: boolean } | null;
  reminders: FlawReminder[];
};

/** Whether the game's first Willpower retest costs more, so each is noted as one. */
export function countsRetests(view: Flawed): boolean {
  return (view.flaws?.retests ?? []).some((r) => r.first_willpower);
}

const isRetest = (e: ShownEntry) => e.kind === "change" && e.tracker === "willpower" && e.amount < 0 && !e.undone && e.note === RETEST;

export function retesting(view: Shown): Retesting {
  const limits = view.flaws?.retests ?? [];
  const dear = view.log.some(isRetest) ? undefined : limits.find((r) => r.first_willpower);
  return { limits, first: dear ? { willpower: dear.first_willpower!, unsure: dear.unsure } : null, reminders: remindersAt(view, "willpower") };
}

/** The flaws to say beside this player's open retests: those about resisting only when defending. */
export function limitsNow(limits: FlawRetest[], c: Pick<Challenge, "kind" | "role">, open: { by: string; side: string }[]): FlawRetest[] {
  const mine = open.filter((o) => o.side === "me");
  if (mine.length === 0) return [];
  const defends = c.kind === "opposed" && c.role === "defender";
  return limits.filter((l) => (!l.defending || defends) && (l.by !== "willpower" || mine.some((o) => o.by === "willpower")));
}
