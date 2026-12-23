import type { PlayReference, PoolPart } from "../../api/types";
import { changed, holds } from "./pools";

type Frenzy = PlayReference["frenzy"];
/** Resisting frenzy as the reference sends it: a view kept on the phone from before may lack what came later. */
export type Resist = Pick<Frenzy, "parts" | "beast"> & Partial<Pick<Frenzy, "beast_least" | "switched_beast" | "switched" | "notes"> & { against: readonly (PoolPart & { unless?: string | null })[] }>;

const signed = (label: string, value: number) => (value < 0 ? `− ${label} ${-value}` : `+ ${label} ${value}`);

/**
 * Resisting frenzy with the character's own numbers (MET: VtM core p. 302; issue
 * #371): Mental + Willpower now, with what merits add, against 10 + Beast traits,
 * counting the ones a merit, flaw or clan weakness adds or takes away, what makes it
 * harder without counting as Beast traits (the core book's Brujah weakness, p. 45;
 * #1197), and 5 more at Humanity 2 or less (p. 303). What a switch on adds to the pool
 * counts too (the Followers of Set's −2 in bright light, p. 48; #1218), and its change to
 * Mental, as in the pools (Horrid Form's −3, #1283). "You: 9 against 14", with the
 * working of each side. Uncontrollable counts at least 2 Beast traits of the
 * character's own, before the weakness's (Vol. 2 p. 270; #1616), and a switch can take
 * away what makes it harder (Temperament of Storms, near dark). `counted` is the Beast traits it counts as, for whether a
 * frenzy can come at all.
 */
export function frenzyNumbers(
  resist: Resist,
  willpower: number,
  beast: number,
  morality: { name: string; value: number } | null,
  on: readonly string[] = [],
): { pool: number; against: number; counted: number; poolParts: string; againstParts: string } {
  const [first, ...own] = resist.parts;
  const switchedOn = (resist.switched ?? []).filter((p) => holds(p, on));
  // A view kept on the phone from before has no attribute changes.
  const mental = first && changed(first, switchedOn.filter((p) => p.attribute));
  const more = [...own, ...switchedOn.filter((p) => !p.attribute)];
  const pool = [mental, ...more].reduce((sum, p) => sum + (p?.value ?? 0), 0) + willpower;
  // Those that hold while a switch is on: Heart of Darkness's removed heart (#822). A view kept on the phone from before has none.
  const switched = (resist.switched_beast ?? []).filter((p) => holds(p, on));
  // Counted as having at least so many of its own: what that adds is a part.
  const least = (resist.beast_least ?? []).reduce<PoolPart | null>((most, p) => (p.value > (most?.value ?? beast) ? p : most), null);
  const beastParts = [...(least ? [{ label: least.label, value: least.value - beast }] : []), ...resist.beast, ...switched];
  const counted = Math.max(0, beast + beastParts.reduce((sum, p) => sum + p.value, 0));
  const harder = (resist.against ?? []).filter((p) => !p.unless || !on.includes(p.unless));
  const low = morality?.name === "Humanity" && morality.value <= 2 ? 5 : 0;
  const poolParts = [`${mental?.label ?? "Mental"} ${mental?.value ?? 0}`, ...more.map((p) => signed(p.label, p.value)), `+ Willpower ${willpower}`].join(" ");
  const againstParts = ["10", `+ Beast traits ${beast}`, ...[...beastParts, ...harder].map((p) => signed(p.label, p.value)), ...(low ? ["+ 5 (Humanity 2 or less)"] : [])].join(" ");
  return { pool, against: 10 + counted + harder.reduce((sum, p) => sum + p.value, 0) + low, counted, poolParts, againstParts };
}
