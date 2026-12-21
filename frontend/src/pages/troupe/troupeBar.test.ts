// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// On a phone, staff's troupe pages have a bar of shortcuts fixed at the foot of the screen
// (#1517). Anything else stuck or fixed at the foot of the screen there sits on top of it,
// with `--troupe-bar-h` as its `bottom` (#1539): a `sticky bottom-0` still sticks to the
// screen's foot, under the bar, whatever room the page leaves at its end.
const src = new URL("../../", import.meta.url);
const files = ["pages/troupe/", "components/", "offline/"].flatMap((dir) =>
  (readdirSync(new URL(dir, src), { recursive: true }) as string[])
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
    .map((file) => `${dir}${file}`),
);

// Left at the foot of the screen, and why.
const allowed: Record<string, string> = {
  // The bar itself.
  "pages/troupe/TroupeNav.tsx": "troupe-shortcuts",
  // A toast shown in a modal dialog, which covers the bar.
  "components/Toast.tsx": "bottom-[calc(5.5rem",
};

describe("the troupe's bottom bar on a phone (#1539)", () => {
  it("has its height as a variable, 0 where there is no bar", () => {
    const css = readFileSync(new URL("index.css", src), "utf8");
    expect(css).toMatch(/:root \{\s*--troupe-bar-h: 0px;/);
    expect(css).toContain("--troupe-bar-h: calc(3.75rem + 1px + env(safe-area-inset-bottom, 0px));");
  });

  it("lifts whatever else is stuck or fixed at the foot of the screen above it", () => {
    const found: string[] = [];
    for (const file of files) {
      const text = readFileSync(new URL(file, src), "utf8");
      for (const [classes] of text.matchAll(/"[^"\n]*"/g)) {
        if (!/\b(sticky|fixed)\b/.test(classes) || !/\bbottom-/.test(classes)) continue;
        if (allowed[file] && classes.includes(allowed[file])) continue;
        if (!classes.includes("--troupe-bar-h")) found.push(`${file}: ${classes}`);
      }
    }
    expect(found).toEqual([]);
  });

  it("lifts the responses' bar and the update prompt", () => {
    const read = (file: string) => readFileSync(new URL(file, src), "utf8");
    expect(read("pages/troupe/ResponsesTab.tsx")).toContain('className="sticky bottom-(--troupe-bar-h) ');
    expect(read("offline/UpdatePrompt.tsx")).toContain('className="fixed bottom-[calc(0.75rem+var(--troupe-bar-h))] ');
  });
});
