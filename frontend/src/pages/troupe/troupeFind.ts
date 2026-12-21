import type { TroupeOut } from "../../api/types";
import type { abilities } from "./roles";
import { plain, settingsIndex, type SettingEntry } from "./settingsIndex";
import type { TabGroup, TroupeTab } from "./troupeTabs";

/**
 * What the troupe's own search finds (#1517), kept apart from the screen so it can be
 * tested: its pages, from the sidebar's own links and their lines, and its settings.
 */

/** A page found: its link, and the heading it is under in the sidebar. */
export type PageFound = { tab: TroupeTab; group: string };

/**
 * The pages that have every word typed, in their name, their line or their heading: those
 * named by what was typed first, then those whose name has every word, then the rest, each
 * in the sidebar's order. A link nested under another (a Setup section, #1515) is found too,
 * under the heading of the link it is nested in.
 */
export function findPages(groups: TabGroup[], query: string): PageFound[] {
  const q = plain(query.trim());
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = groups.flatMap((g) =>
    g.tabs.flatMap((tab) => [
      { tab, group: g.label },
      ...(tab.children ?? []).map((child) => ({
        tab: child,
        group: tab.label,
      })),
    ]),
  );
  const rank = ({ tab }: PageFound) => {
    const name = plain(tab.label);
    if (name.startsWith(q)) return 0;
    if (words.every((w) => name.includes(w))) return 1;
    return 2;
  };
  return all
    .filter(({ tab, group }) => {
      const text = plain(`${tab.label} ${tab.about} ${group}`);
      return words.every((w) => text.includes(w));
    })
    .map((found, at) => ({ found, at, rank: rank(found) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ found }) => found);
}

/**
 * Every setting the troupe's search can find, for someone who may open them. The one place
 * the search reads settings from: `settingsIndex` for now, Setup's list of every setting
 * once it comes (#1515).
 */
export function troupeSettings(troupe: TroupeOut, can: ReturnType<typeof abilities>): SettingEntry[] {
  return settingsIndex(troupe, can);
}
