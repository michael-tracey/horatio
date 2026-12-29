// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// React Router's own setter from `useSearchParams` hands a change the params as the page
// was last drawn, so the second of two quick choices drops the first (#1030, #1699, #1715).
// `useSearchParamsUpdate` builds on the address as it now is: use it, and work out what
// builds on the current choice from the params it hands over. Reading the params alone,
// `const [params] = useSearchParams()`, is fine. Each file here was checked: what it sets
// is the whole search, worked out from the one choice, so there is nothing to lose.
const CHECKED: Record<string, string> = {
  "useSearchParamsUpdate.ts": "the hook itself",
  "pages/CycleArchivePrintPage.tsx": "one tick box, kept on the page too",
  "pages/blog/AuthorPage.tsx": "the page of articles alone",
  "pages/blog/BlogPage.tsx": "the page of articles alone",
  "pages/custodian/AuditTab.tsx": "a whole form, sent at once",
  "pages/custodian/BoonImportTab.tsx": "the troupe alone",
  "pages/custodian/YorickImportTab.tsx": "the troupe alone",
  "pages/help/HelpPage.tsx": "the search box alone",
  "pages/rules/RulesPage.tsx": "copied from what the page keeps itself",
  "pages/troupe/BondsTab.tsx": "one button, which clears it",
  "pages/troupe/ParticipantsTab.tsx": "which participants show, alone",
};

const src = new URL(".", import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Whether it calls `useSearchParams` for more than the params. */
function sets(text: string): boolean {
  const calls = text.match(/\buseSearchParams\(/g)?.length ?? 0;
  const reads = text.match(/\[\s*\w+\s*\]\s*=\s*useSearchParams\(/g)?.length ?? 0;
  return calls > reads;
}

describe("React Router's own search params setter", () => {
  it("is told from reading the params alone", () => {
    expect(sets("const [params] = useSearchParams();")).toBe(false);
    expect(sets("const [params, update] = useSearchParamsUpdate();")).toBe(false);
    expect(sets("const [params, setParams] = useSearchParams();")).toBe(true);
    expect(sets("const [params] = useSearchParams();\nconst [, setParams] = useSearchParams();")).toBe(true);
    expect(sets("const search = useSearchParams();")).toBe(true);
  });

  it("is used only where it can't lose a choice", () => {
    const found = files(src).filter((path) => sets(readFileSync(path, "utf8")));
    expect(found.map((path) => relative(src, path)).sort()).toEqual(Object.keys(CHECKED).sort());
  });
});
