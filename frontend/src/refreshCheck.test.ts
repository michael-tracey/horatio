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
const count = (text: string) => text.match(CHECK)?.length ?? 0;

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

  it("isn't put aside for the error of a refresh", () => {
    const found = Object.fromEntries(
      files(src)
        .map((path) => [relative(src, path), count(readFileSync(path, "utf8"))] as const)
        .filter(([, times]) => times > 0),
    );
    expect(found).toEqual(ALLOWED);
  });
});
