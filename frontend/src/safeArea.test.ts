// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The screen's safe area on an iPhone (#1535): the notch or Dynamic Island, the rounded
// corners and the home indicator. Playwright can't draw them, so these check what would
// let a page slip under them: the viewport tag, the utilities that keep clear of them, and
// what is fixed or sticky at the screen's edges.

const src = __dirname;
const read = (...path: string[]) => readFileSync(join(src, ...path), "utf8");

describe("the viewport", () => {
  const page = read("..", "index.html");

  it("asks iOS for the safe area's insets with viewport-fit=cover", () => {
    const tag = page.match(/<meta name="viewport" content="([^"]*)"/);
    expect(tag?.[1]?.split(/,\s*/)).toEqual(["width=device-width", "initial-scale=1.0", "viewport-fit=cover"]);
  });

  it("draws an installed iPhone app under a translucent status bar", () => {
    expect(page).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(page).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />');
  });
});

describe("the safe-area utilities", () => {
  const css = read("index.css");

  it.each([
    ["pt-safe", "padding-top", "top"],
    ["pb-safe", "padding-bottom", "bottom"],
    ["top-safe", "top", "top"],
  ])("%s is the inset alone", (name, property, edge) => {
    expect(css).toContain(`@utility ${name} {\n  ${property}: env(safe-area-inset-${edge}, 0px);\n}`);
  });

  it.each([
    ["pt-safe", "padding-top", "top"],
    ["pb-safe", "padding-bottom", "bottom"],
    ["top-safe", "top", "top"],
    ["bottom-safe", "bottom", "bottom"],
    ["left-safe", "left", "left"],
    ["right-safe", "right", "right"],
  ])("%s-* adds the inset to the spacing", (name, property, edge) => {
    expect(css).toContain(`@utility ${name}-* {\n  ${property}: calc(var(--spacing) * --value(number) + env(safe-area-inset-${edge}, 0px));\n}`);
  });

  it("keeps the page clear of the notch sideways, and the status bar's ground solid", () => {
    expect(css).toMatch(/ {2}body \{[^}]*padding-left: env\(safe-area-inset-left, 0px\);\s*padding-right: env\(safe-area-inset-right, 0px\);/);
    expect(css).toMatch(/body::after \{[^}]*position: fixed;[^}]*height: env\(safe-area-inset-top, 0px\);/);
  });

  it("stops what is scrolled to clear of the bars and the insets", () => {
    expect(css).toContain("scroll-padding-bottom: env(safe-area-inset-bottom, 0px);");
    expect(css).toContain("scroll-padding-bottom: calc(4rem + env(safe-area-inset-bottom, 0px));");
    expect(css).toContain("scroll-padding-top: calc(4.5rem + env(safe-area-inset-top, 0px));");
    expect(css).toContain("scroll-padding-bottom: calc(4.5rem + env(safe-area-inset-bottom, 0px));");
  });

  it("puts the Play View's header under the status bar", () => {
    expect(css).toMatch(/@utility play-header \{[^}]*padding-top: env\(safe-area-inset-top, 0px\);/);
  });
});

/** Every class list in the app's source (string literals with a space in them). */
function classLists(): { file: string; classes: string[] }[] {
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx") && !f.includes(".test.") && !f.startsWith("api"));
  return files.flatMap((file) =>
    [...read(file).matchAll(/"([^"\n]*)"|`([^`]*)`/g)].map((m) => ({
      file,
      // The utility without its variants: max-lg:sticky is sticky.
      classes: (m[1] ?? m[2] ?? "").split(/\s+/).map((c) => c.replace(/^(?:[a-z-]+:)+/, "")),
    })),
  );
}

describe("what is fixed or sticky at an edge of the screen", () => {
  const lists = classLists().filter(({ classes }) => classes.includes("fixed") || classes.includes("sticky"));

  it("finds them", () => {
    expect(lists.length).toBeGreaterThan(15);
  });

  it("keeps a bar at the foot clear of the home indicator", () => {
    const bad = lists.filter(({ classes }) => classes.includes("bottom-0") && !classes.some((c) => c.startsWith("pb-safe")));
    expect(bad).toEqual([]);
  });

  it("keeps a bar across the screen clear of the notch sideways", () => {
    const bad = lists.filter(({ classes }) => classes.includes("fixed") && classes.includes("inset-x-0") && !classes.some((c) => c.startsWith("px-safe")));
    expect(bad).toEqual([]);
  });

  it("offsets from an edge with the safe-area utilities", () => {
    const bad = lists.filter(({ classes }) =>
      classes.some((c) => (classes.includes("sticky") && /^top-\d/.test(c)) || (classes.includes("fixed") && /^(?:top|bottom|left|right|inset-x|inset-y)-[1-9]/.test(c))),
    );
    expect(bad).toEqual([]);
  });
});

describe("the key fixed and sticky elements", () => {
  it.each([
    ["the site's header", "components/Layout.tsx", /<header className="[^"]*\bpt-safe\b/],
    ["a troupe's bottom bar on a phone", "pages/troupe/TroupeNav.tsx", /aria-label="Shortcuts" className="[^"]*\bpx-safe pb-safe\b/],
    ["a troupe's top bar on a phone", "pages/troupe/TroupeNav.tsx", /className="sticky top-safe z-20/],
    ["the troupe menu", "pages/troupe/TroupeNav.tsx", /bg-dusk p-0 px-safe pt-safe[^"]*"[\s\S]*pb-safe-8/],
    ["the troupe's sidebar", "pages/troupe/TroupeNav.tsx", /<aside className="sticky top-safe-4/],
    ["a full-screen dialog on a phone", "components/Dialog.tsx", /const PHONE_FULL =\s*"[^"]*max-sm:px-safe max-sm:pt-safe max-sm:pb-safe/],
    ["a dialog's sheet on a phone", "components/Dialog.tsx", /const PHONE_SHEET = "[^"]*max-sm:px-safe max-sm:pb-safe"/],
    ["a dialog in the middle", "components/Dialog.tsx", /const HIGH = "max-h-\[calc\(100%-2em-6px-env\(safe-area-inset-top,0px\)-env\(safe-area-inset-bottom,0px\)\)\]"/],
    ["the cart's bar", "pages/character/CartPanel.tsx", /data-cart-bar className="[^"]*px-safe-4 py-2 pb-safe-2/],
    ["the Play View's drawer bar", "pages/play/SwitchesDrawer.tsx", /bg-dusk\/95 px-safe-4 py-2 pb-safe-2/],
    ["the Play View's page, above that bar", "pages/play/PlayPage.tsx", /min-h-screen bg-night pb-safe-16/],
    ["a toast", "components/Toast.tsx", /bottom: `max\(5\.5rem \+ env\(safe-area-inset-bottom, 0px\)/],
    ["Back to top", "components/BackToTop.tsx", /fixed right-safe-4 bottom-safe-4/],
    ["a letter's Skip as it opens", "pages/letters/opening.css", /bottom: calc\(1rem \+ env\(safe-area-inset-bottom, 0px\)\)/],
    ["a letter's Skip as it goes", "pages/letters/sending.css", /bottom: calc\(1rem \+ env\(safe-area-inset-bottom, 0px\)\)/],
  ])("%s", (_, file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
});
