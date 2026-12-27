import type { FlawHurt, FlawReminder, FlawRetest, PlayView } from "../../api/types";
import type { Challenge } from "./challenge";
import { beastOf, causeOf, incapacitated, makeTap, resultOf, type Shown, type ShownEntry, type Tap } from "./tracker";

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

/** The Beast traits a flaw gives as the character feeds (Conspicuous Consumption), as a tap to make with the Blood; null for none. */
export function beastFrom(view: Flawed & Pick<PlayView, "beast" | "panels">, what: TapWhat): TapWhat | null {
  if (what.kind !== "change" || !what.fed || !view.panels.beast) return null;
  const giving = (view.flaws?.beast ?? []).filter((f) => f.feeding);
  const amount = Math.min(giving.reduce((sum, f) => sum + f.feeding, 0), view.beast.most - view.beast.value);
  return amount > 0 ? { kind: "change", tracker: "beast", amount, note: giving.map((f) => f.name).join(", ") } : null;
}

type NamedNote = { name: string; page: string | null; note: string };

/** What the flaws say about Beast traits: those the evening began with, and those feeding brings (#1620). */
export function beastNotes(view: Flawed & Partial<Pick<PlayView, "beast_from">>): NamedNote[] {
  const began = view.beast_from ?? [];
  const held = view.flaws?.beast ?? [];
  return [
    ...held.map((f) => {
      const first = !f.start ? "" : began.some((b) => b.name === f.name) ? " This evening's first is counted." : " It has none from this evening's start: the first comes with the next game.";
      return { name: f.name, page: f.page, note: f.note + first };
    }),
    // Lost since the evening began.
    ...began
      .filter((b) => !held.some((f) => f.name === b.name))
      .map((b) => ({ name: b.name, page: b.page, note: `${b.traits} Beast trait${b.traits === 1 ? "" : "s"} as this evening began. The flaw has gone since, so the next game starts without.` })),
  ];
}

/**
 * The taps one tap makes: itself, the Beast trait a flaw gives with it, and the damage
 * a flaw does with either. Undoing any of them undoes them all.
 */
export function tapsFor(view: Shown | undefined, what: TapWhat, gameId: string | null | undefined, now: Date = new Date()): Tap[] {
  const first = makeTap(what, gameId, now);
  if (!view) return [first];
  if (what.kind === "undo" && what.undoes) {
    const cause = causeOf(what.undoes) ?? what.undoes;
    const others = [cause, beastOf(cause), resultOf(cause)].filter((id) => id !== what.undoes && view.log.some((e) => e.id === id && !e.undone));
    return [first, ...others.map((undoes) => makeTap({ kind: "undo", undoes }, gameId, now))];
  }
  const beast = beastFrom(view, what);
  const damage = damageFrom(view, beast ?? what);
  // Each a moment later, so the log always has it after what caused it.
  const results = [beast && { ...beast, id: beastOf(first.id) }, damage && { ...damage, id: resultOf(first.id) }].filter((t) => !!t && !!t.id) as TapWhat[];
  return [first, ...results.map((t, i) => makeTap(t, gameId, new Date(now.getTime() + 1 + i)))];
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
