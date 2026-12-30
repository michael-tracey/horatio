// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// A query read as `query.data ?? []` is empty until its answer comes, so a screen
// built on it can say "No characters match" while it is still asking (#568). Each
// one here was checked: it waits for the answer (isPending, <Loaded>, a `loading`
// prop), or what it feeds says nothing about there being none (a menu's options, a
// count). A new one fails this test until it has been checked the same way.
const CHECKED: Record<string, number> = {
  "components/LowerBackground.tsx": 1, // a menu's options; "no backgrounds to lower" only once answered
  "components/NamedLink.tsx": 1, // a menu's options, disabled until they're in
  "components/PatronPicker.tsx": 1, // the picker's `loading`
  "components/SiteSearch.tsx": 1, // "Searching…" until both have answered
  "pages/CharactersPage.tsx": 2, // shown once the troupes are in
  "pages/TroupesPage.tsx": 1, // isPending first
  "pages/blog/BlogPage.tsx": 1, // the tags to filter by, none shown until they're in
  "pages/character/BackgroundChanges.tsx": 1, // isPending first
  "pages/character/AddTraitPanel.tsx": 1, // free choices: the loader, and no adding, until answered (#576)
  "pages/character/Leaving.tsx": 1, // a warning, shown when there are titles
  "pages/character/PowerChoices.tsx": 1, // nothing shown for none
  "pages/character/ResultsTab.tsx": 1, // marks results seen
  "pages/character/Retainers.tsx": 1, // a menu's options
  "pages/character/TroupesTab.tsx": 1, // isPending first
  "pages/conversations/TalkPrivately.tsx": 2, // the pickers' `loading`
  "pages/custodian/AuditTab.tsx": 1, // isPending first
  "pages/letters/WriteLetter.tsx": 1, // the picker's `loading`
  "pages/maps/ClaimantFields.tsx": 1,
  "pages/maps/DomainEditors.tsx": 1, // the editor picker's `loading`
  "pages/maps/MapPage.tsx": 1, // isPending first: the map to open, once the troupe's maps are in
  "pages/maps/MapTools.tsx": 1, // the claimant picker's `loading`; "no territories" only once answered
  "pages/maps/TerritoryHolder.tsx": 3, // the clans' and characters' choices say "Loading…" first, from the roster or, for a domain's editor, the map's names
  "pages/blog/WritePage.tsx": 1, // the tags' chips, none shown until they're in
  "pages/custodian/BlogTab.tsx": 1, // the tags' chips, none shown until they're in
  "pages/news/StoryPlace.tsx": 1, // nothing shown till the maps are in
  "pages/news/PostsSection.tsx": 1, // isPending first
  "pages/nominations/NominationsAbout.tsx": 1, // nothing shown for none
  "pages/play/HarpyLedgerPage.tsx": 1, // useLoaded's `instead` first
  "pages/play/OnOthers.tsx": 1, // "No one else" only once answered
  "pages/play/Others.tsx": 1, // "No one" only once answered
  "pages/play/QuickStock.tsx": 1, // a menu's options
  "pages/play/ScenePage.tsx": 2, // names for Who started it?, a menu's options (#1369)
  "pages/rules/RulesPage.tsx": 1, // a menu's options
  "pages/settings/PreferencesPage.tsx": 1, // every tab offered until the troupes are in
  "pages/troupe/BookTraitsSection.tsx": 1, // isLoading first
  "pages/troupe/BoonsTab.tsx": 1, // a menu's options (At a game)
  "pages/troupe/CyclePage.tsx": 1, // facts, once the cycle is in
  "pages/troupe/EquipmentEditor.tsx": 1, // shown when there are some
  "pages/troupe/FeedingTerritories.tsx": 1, // isPending first
  "pages/troupe/HouseSplat.tsx": 1, // a picker, shown for two or more
  "pages/troupe/JoiningCards.tsx": 1, // isPending beside it
  "pages/troupe/MapsSetting.tsx": 1, // isPending first
  "pages/troupe/NewNpc.tsx": 1, // a menu's options
  "pages/troupe/PastHolders.tsx": 1, // the picker's characters; the holders' isPending first
  "pages/troupe/PlayersTab.tsx": 1, // staff roles beside names
  "pages/troupe/ProfileEditor.tsx": 1, // a menu's options
  "pages/troupe/QuestPage.tsx": 1, // menus' options
  "pages/troupe/QuestsTab.tsx": 1, // a menu's options
  "pages/troupe/RenameTroupe.tsx": 1, // a warning, shown when another troupe has the name
  "pages/troupe/ResponsesTab.tsx": 1, // menus' options
  "pages/troupe/RosterTab.tsx": 1, // only once the search has answered
  "pages/troupe/SettingStyle.tsx": 1, // a menu's options
  "pages/troupe/ShareSettingsTab.tsx": 1, // shown when there are some
  "pages/troupe/TitlesTab.tsx": 1, // isPending first
};

const src = new URL(".", import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("queries read as empty while they load", () => {
  it("are each checked for an empty state shown before the answer", () => {
    const found = Object.fromEntries(
      files(src)
        .map((path) => [relative(src, path), readFileSync(path, "utf8").match(/\.data \?\? \[\]/g)?.length ?? 0] as const)
        .filter(([, count]) => count > 0),
    );
    expect(found).toEqual(CHECKED);
  });
});
