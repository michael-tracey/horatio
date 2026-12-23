import type { PlayReference, PlayView, PowerSwitch } from "../../api/types";

/**
 * A night with no clan weakness (#1218): everyone who takes part in the Atra
 * Sacramentum suffers none until the next sunset (MET: VtM core pp. 438–439). Every
 * Sabbat vampire has its switch, and while it is on the Play View leaves out what the
 * weaknesses do: their parts of the pools and Frenzy, their notes, switches and
 * feeding notes, a Malkavian's lasting Derangement trait and the derangement named
 * with the clan (the Malkavian's, the Ravnos's Compulsion). The server sends the
 * pools as they stand with none (`without_weakness`), so it works with no signal.
 */

type Switches = readonly Pick<PowerSwitch, "on" | "lifts_weakness">[];

/** The switch on that lifts the clan weakness, if any. A view kept on the phone from before has none. */
export function liftedBy<P extends Switches[number]>(powers: readonly P[] | undefined): P | undefined {
  return powers?.find((p) => p.on && p.lifts_weakness);
}

/** The reference as the Play View shows it: with no clan weakness while a switch lifts it. */
export function asShown(reference: PlayReference, powers: Switches): PlayReference {
  const without = reference.without_weakness;
  if (!without || !liftedBy(powers)) return reference;
  return { ...reference, pools: without.pools, frenzy: without.frenzy, notes: without.notes, maneuvers: without.maneuvers, feeding_notes: [] };
}

/** The switches to show: a weakness's own (the Assamite's tasted vampire blood) go while it is lifted. */
export function switchesShown<P extends Pick<PowerSwitch, "on" | "lifts_weakness" | "weakness">>(powers: P[]): P[] {
  return liftedBy(powers) ? powers.filter((p) => !p.weakness) : powers;
}

/** The fewest Derangement traits now: a Malkavian's 1 goes while the weakness is lifted. */
export function derangementsLeast(view: { derangements: Pick<PlayView["derangements"], "least">; powers?: Switches }): number {
  return liftedBy(view.powers) ? 0 : view.derangements.least;
}

/** The derangements its clan weaknesses give (#1218), as named with the clan: none while a switch lifts the weakness. A view kept on the phone from before has none. */
export function weaknessDerangements(view: { derangements: Partial<Pick<PlayView["derangements"], "weakness">>; powers?: Switches }): PlayView["derangements"]["weakness"] {
  return liftedBy(view.powers) ? [] : (view.derangements.weakness ?? []);
}
