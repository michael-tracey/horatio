import type { IdentityTestOut, InvestigationOut } from "./api/types";

/** The identity select's value for "no identity: nothing to find". */
// A trait's detail is trimmed, so no identity's name starts with a space.
export const NO_IDENTITY = " none";

export const actionsText = (n: number) => (n === 1 ? "1 action" : `${n} actions`);

const dotsText = (n: number) => (n === 1 ? "1 dot" : `${n} dots`);

/** An identity to choose, as the count's form offers it: "Mr Smith (2 dots)". */
export function identityChoiceText(identity: { name: string; dots: number }): string {
  return `${identity.name || "Alternate Identity"} (${dotsText(identity.dots)})`;
}

/**
 * What a response counts toward, and how far the investigation has got (#1376):
 * "Basil's Mr Smith (2 dots): this counts for 1 action; 1 of 2 spent so far."
 */
export function investigationText(inv: InvestigationOut): string {
  const tested = !!inv.test;
  const counts = `this ${tested ? "counted" : "counts"} for ${actionsText(inv.actions)}`;
  if (inv.identity === null) {
    const spent = tested ? "" : `; ${actionsText(inv.spent)} spent so far`;
    return `${inv.target_name}, with no identity to find: ${counts}${spent}.`;
  }
  const whose = `${inv.target_name}'s ${inv.identity_name}`;
  if (inv.dots === null) return `${whose}, no longer on the sheet: ${counts}.`;
  const spent = tested ? "" : `; ${inv.spent} of ${inv.dots} spent so far`;
  return `${whose} (${dotsText(inv.dots)}): ${counts}${spent}.`;
}

/** A test as staff recorded it: "Tested in October 2026: the cover held after 2 actions." */
export function testText(test: Pick<IdentityTestOut, "result" | "actions" | "cycle_name">): string {
  const when = test.cycle_name ? ` in ${test.cycle_name}` : "";
  return `Tested${when}: the cover ${test.result === "broken" ? "was broken" : "held"} after ${actionsText(test.actions)}.`;
}
