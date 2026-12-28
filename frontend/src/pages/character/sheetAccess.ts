import type { CharacterOut } from "../../api/types";

/**
 * Whether the viewer changes the character's sheet for its player (#1677): staff of the
 * troupe it is being built for, or the custodian with custodian access on. The server says
 * so (`sheet_access`). The sheet alone: what else is the player's isn't offered to them.
 */
export function editsForPlayer(c: Pick<CharacterOut, "sheet_access">): boolean {
  return c.sheet_access === "build" || c.sheet_access === "custodian";
}
