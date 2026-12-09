/**
 * Backgrounds raised or lowered for a while (backend: horatio.downtime_effects): Crafts
 * and Performance raise Resources and Fame by 1 for the month; overtaxed Resources are
 * 2 lower for six games or three months, whichever is later; staff lower any other
 * background for a while (#1373, horatio.lowered_backgrounds); and an Old Boy's Club
 * Elysium gives a dot of Fame for a month or two games, whichever is longer (#1379).
 */
import type { BackgroundNowOut } from "./api/types";
import type { Dates } from "./dates";
import { lastsText } from "./influenceEffects";

const SOURCES: Record<string, string> = { crafts: "Crafts", performance: "Performance", overtaxed: "overtaxed", elysium: "from an Elysium" };

type Change = BackgroundNowOut["changes"][number];

function signed(n: number): string {
  return n < 0 ? `−${-n}` : `+${n}`;
}

function games(n: number): string {
  return n === 1 ? "1 more game" : `${n} more games`;
}

/** "Allies", or for one bought once each, "Retainers (Igor)". */
export function backgroundName(b: { trait: string; detail?: string | null }): string {
  return b.detail ? `${b.trait} (${b.detail})` : b.trait;
}

/** When a lowered background's dots come back: "a dot back on 7 Jan 2027, or after 2 more games if that is later", "all back on 7 Jan 2027", "until staff give it back". */
export function backText(c: Pick<Change, "recovery" | "ends_at" | "games_left">, dates: Pick<Dates, "date">, now: Date = new Date()): string {
  if (c.recovery === "staff" || !c.ends_at) return "until staff give it back";
  if (c.recovery === "date") return `all back on ${dates.date(c.ends_at)}`;
  const dated = new Date(c.ends_at) > now;
  if (!c.games_left) return `a dot back on ${dates.date(c.ends_at)}`;
  if (!dated) return `a dot back after ${games(c.games_left)}`;
  return `a dot back on ${dates.date(c.ends_at)}, or after ${games(c.games_left)} if that is later`;
}

/** One change: "+1 this month, Crafts"; "−2 lowered, a dot back on 7 Jan 2027 — their gang was broken up". */
export function changeText(c: Change, dates: Pick<Dates, "date">, now: Date = new Date()): string {
  if (c.source === "lowered") return `${signed(c.delta)} lowered, ${backText(c, dates, now)}${c.reason ? ` — ${c.reason}` : ""}`;
  const source = SOURCES[c.source] ?? c.source;
  if (c.ends_at === null) return `${signed(c.delta)} this month, ${source}`;
  return `${signed(c.delta)} ${source}, ${lastsText({ ends_at: c.ends_at, games_left: c.games_left }, dates, now)}`;
}

/** "Resources 3 (+1 this month, Crafts)"; "Resources 1 (−2 overtaxed, until 7 Feb 2027, or 6 more games if that is later)". */
export function changedText(b: BackgroundNowOut, dates: Pick<Dates, "date">, now: Date = new Date()): string {
  return `${backgroundName(b)} ${b.now} (${b.changes.map((c) => changeText(c, dates, now)).join("; ")})`;
}
