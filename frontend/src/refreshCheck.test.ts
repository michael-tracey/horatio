// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// `if (query.error) return …` puts the error in place of a page that had already loaded
// when a refresh behind it fails, and what someone was typing on it goes (#1689, #1700):
// `useLoaded` (loaded.tsx) keeps the page. These have the check for a reason, each with
// how many times.
const ALLOWED: Record<string, number> = {
  "Home.tsx": 1, // only once there is no `me.data`
  "RequireSignIn.tsx": 1, // only once there is no `me.data`
  "components/ui.tsx": 1, // `Loaded`: only once there is no `query.data`
  "pages/BoonAuditPrintPage.tsx": 1, // print pages: nothing on them to lose
  "pages/PrintPage.tsx": 3,
  "pages/SettingPrintPage.tsx": 1,
  "pages/StoryBiblePrintPage.tsx": 1,
  "pages/WhosWhoPrintPage.tsx": 1,
  "pages/character/Backup.tsx": 1, // a mutation, sent once
  "pages/character/CharacterWayBack.tsx": 1, // the plain way back, only while there is no trail
  "pages/troupe/DiscordEmoji.tsx": 1, // a 409: the troupe's Discord is no longer connected
  "pages/troupe/PlayHere.tsx": 1, // it only sends them on
};

// The same inside a page (#1717): `query.error ? <ErrorText … /> : …` puts the error in place
// of what had loaded. These choose on an error for a reason, each with how many times.
const CHOSEN: Record<string, number> = {
  "components/PersonPicker.tsx": 1, // a line under the people found, which stay
  "pages/ClaimPage.tsx": 1, // only once there is no `me.data`
  "pages/ConfirmEmailPage.tsx": 1, // a mutation, sent once
  "pages/CycleArchivePrintPage.tsx": 1, // a print page: nothing on it to lose
  "pages/character/BackstoryWizard.tsx": 1, // saving the answers, beside them
  "pages/character/CartPanel.tsx": 1, // a price not known yet, beside its trait
  "pages/character/LeaveHome.tsx": 1, // only once there is no `found.data`
  "pages/character/creation/InClanPicker.tsx": 2, // a line under the choice, which stays
  "pages/custodian/AuditTab.tsx": 1, // a line under the characters found, which stay
  "pages/maps/MapTools.tsx": 1, // an Undo refused: a mutation
  "pages/pasteNpcs/PasteNpcsPage.tsx": 1, // beside the pasted NPCs, which stay
  "pages/troupe/ShareSettingsTab.tsx": 1, // a mutation, sent once
};

const src = new URL(".", import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** An `if` on a query's error that returns, on its line, the next, or in a block. */
const CHECK = /\bif \((?:(?!\) return)[^\n{}])*?\b(?<!this\.)\w+\??\.(?:error|isError)\b[^\n{}]*?\)(?: return\b|\n\s*return\b| \{\n(?:\s*(?:const|\/\/) .*\n)*\s*return\b)/g;
/** Something drawn when a query has an error, chosen with `?`. */
const CHOICE = /\b\w+\??\.(?:error|isError)\b(?: (?:&&|\|\|) [^?\n{}]*?)? \?(?![?.]) ?(?:\(\s*)?(?:\/\/.*\s*)?</g;
const count = (text: string, shape = CHECK) => text.match(shape)?.length ?? 0;
const inSource = (shape: RegExp) =>
  Object.fromEntries(
    files(src)
      .map((path) => [relative(src, path), count(readFileSync(path, "utf8"), shape)] as const)
      .filter(([, times]) => times > 0),
  );

describe("a page that has loaded", () => {
  it.each([
    ["if (query.error) return <ErrorText error={query.error} />;", 1],
    ["if (one.error || two.error) return <ErrorText error={one.error ?? two.error} />;", 1],
    ["if (query.isError)\n    return <SessionCheckFailed />;", 1],
    ["if (query.error) {\n    const missing = isMissing(query.error);\n    return <Missing />;\n  }", 1],
    ["if (this.state.error) return <Broken />;", 0],
    ["if (!query.data) return <ErrorText error={query.error} />;", 0],
    ["if (loaded.instead) return loaded.instead;", 0],
  ])("is known to be put aside by: %s", (text, times) => expect(count(text)).toBe(times));

  it("isn't put aside for the error of a refresh", () => expect(inSource(CHECK)).toEqual(ALLOWED));

  it.each([
    [") : query.error ? (\n  <ErrorText error={query.error} />\n) : (", 1],
    ["{one.error || two.error ? <ErrorText error={one.error ?? two.error} /> : <List />}", 1],
    [") : me.isError ? (\n  // Not known.\n  <SessionCheckFailed />\n) : (", 1],
    ["{query.error && <ErrorText error={query.error} />}", 0],
    ["<ErrorText error={save.error ?? query.error} />", 0],
    ["{loaded.instead ? loaded.instead : <List />}", 0],
  ])("is known to have a part of it put aside by: %s", (text, times) => expect(count(text, CHOICE)).toBe(times));

  it("has no part of it put aside for the error of a refresh", () => expect(inSource(CHOICE)).toEqual(CHOSEN));
});
