import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Me } from "./api/types";
import { DEFAULT_PREFERENCES } from "./hooks";
import { withLoadingScreen } from "./loaders/indexHtml";
import { applyTheme, BAR_COLOUR, cachedTheme, rememberTheme, THEME_KEY, THROW_PANEL, themeOnLoad } from "./theme";
import { useTheme } from "./useTheme";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.head.innerHTML = '<meta name="theme-color" content="#141016" />';
});
afterEach(cleanup);

const theme = () => document.documentElement.getAttribute("data-theme");
const bar = () => document.querySelector('meta[name="theme-color"]')!.getAttribute("content");

describe("a theme", () => {
  it("shows on <html> and in the browser's bar, and Dark takes it away", () => {
    applyTheme("ultragoth");
    expect(theme()).toBe("ultragoth");
    expect(bar()).toBe(BAR_COLOUR.ultragoth);
    applyTheme("raven");
    expect(theme()).toBe("raven");
    expect(bar()).toBe("#1c1427");
    applyTheme("goblet");
    expect(theme()).toBe("goblet");
    expect(bar()).toBe("#2a1c11");
    applyTheme("dark");
    expect(theme()).toBeNull();
    expect(bar()).toBe("#141016");
  });

  it("is kept on the device, Dark by keeping nothing", () => {
    expect(cachedTheme()).toBe("dark");
    rememberTheme("ultragoth");
    expect(cachedTheme()).toBe("ultragoth");
    rememberTheme("dark");
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    localStorage.setItem(THEME_KEY, "light");
    expect(cachedTheme()).toBe("dark");
    const refusing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } as unknown as Storage;
    expect(cachedTheme(refusing)).toBe("dark");
    expect(() => rememberTheme("ultragoth", refusing)).not.toThrow();
  });
});

describe("index.html", () => {
  it("sets the theme last shown on this device before anything shows", () => {
    const load = () => new Function(themeOnLoad())();
    load();
    expect(theme()).toBeNull();
    rememberTheme("ultragoth");
    load();
    expect(theme()).toBe("ultragoth");
    expect(bar()).toBe(BAR_COLOUR.ultragoth);
    // Raven (#1338) too, so a reload doesn't flash Dark.
    rememberTheme("raven");
    load();
    expect(theme()).toBe("raven");
    expect(bar()).toBe(BAR_COLOUR.raven);
    // And Goblet (#1339).
    rememberTheme("goblet");
    load();
    expect(theme()).toBe("goblet");
    expect(bar()).toBe(BAR_COLOUR.goblet);
    document.documentElement.removeAttribute("data-theme");
    localStorage.setItem(THEME_KEY, '"><script>');
    load();
    expect(theme()).toBeNull();
  });

  it("runs that script in its head, after the bar's colour", () => {
    const page = withLoadingScreen('<head><meta name="theme-color" /><!-- theme --><!-- loaders.css --></head><body><div id="root"><!-- loading screen --></div></body>', "");
    const head = page.slice(0, page.indexOf("</head>"));
    expect(head).toContain(`<meta name="theme-color" /><script>${themeOnLoad()}</script>`);
  });
});

describe("the signed-in person's theme", () => {
  function Shows() {
    useTheme();
    return null;
  }
  const me = (theme: "dark" | "ultragoth") => ({ id: "u1", handle: "agnes", preferences: { ...DEFAULT_PREFERENCES, theme } }) as unknown as Me;

  it("shows, and is kept for next time; until it is known, the device's stays", async () => {
    rememberTheme("ultragoth");
    applyTheme("ultragoth");
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    // The cache tells its screens on the next tick.
    const set = (key: string[], value: unknown) =>
      act(async () => {
        client.setQueryData(key, value);
        await new Promise((tick) => setTimeout(tick, 0));
      });
    render(
      <QueryClientProvider client={client}>
        <Shows />
      </QueryClientProvider>,
    );
    expect(theme()).toBe("ultragoth");
    await set(["me"], me("dark"));
    expect(theme()).toBeNull();
    expect(cachedTheme()).toBe("dark");
    await set(["me"], me("ultragoth"));
    expect(theme()).toBe("ultragoth");
    expect(cachedTheme()).toBe("ultragoth");
    // Signed out, the device keeps the last one shown.
    await set(["me"], null);
    expect(theme()).toBe("ultragoth");
  });
});

const CSS = readFileSync(join(__dirname, "index.css"), "utf8");

/**
 * A theme's colours, as index.css has them: its tokens, and the colour a blood
 * button turns as it is pointed at (`hover:bg-blood-bright`, held darker by a rule).
 */
function palette(tokens: RegExp, hover: RegExp): Record<string, string> {
  const block = tokens.exec(CSS)![1]!;
  const colours = Object.fromEntries([...block.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
  colours["blood-hover"] = hover.exec(CSS)![1]!;
  return colours;
}

/**
 * Goblet's parchment sheets (#1339): every panel on its desk takes colours of its
 * own, over the desk's (its blood is the desk's).
 */
function sheets(desk: Record<string, string>): Record<string, string> {
  const block = /html\[data-theme="goblet"\] :is\(\.bg-dusk[^{]*\{([^}]*)\}/.exec(CSS)![1]!;
  const own = Object.fromEntries([...block.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
  return { ...desk, ...own };
}

/** The words on a blood fill: parchment, unless the theme names its own, as Goblet does (#1339). */
const onBlood = (tokens: RegExp) => /--on-blood:\s*(#[0-9a-f]{6})/.exec(tokens.exec(CSS)![1]!)?.[1];
const GOBLET = /html\[data-theme="goblet"\] \{([^}]*)\}/;
const pointedAt = (scope: string) => new RegExp(`^${scope}\\.hover\\\\:bg-blood-bright:hover[^{]*\\{\\s*background-color:\\s*(#[0-9a-f]{6})`, "m");
const THEMES = {
  Dark: palette(/@theme \{([^}]*)\}/, pointedAt("")),
  "Ultra goth": palette(/html\[data-theme="ultragoth"\] \{([^}]*)\}/, pointedAt('html\\[data-theme="ultragoth"\\] ')),
  Raven: palette(/html\[data-theme="raven"\] \{([^}]*)\}/, pointedAt('html\\[data-theme="raven"\\] ')),
  Goblet: palette(GOBLET, pointedAt('html\\[data-theme="goblet"\\] ')),
  "Goblet's sheets": sheets(palette(GOBLET, pointedAt('html\\[data-theme="goblet"\\] '))),
};
type Palette = keyof typeof THEMES;
/** Each theme's own words on a blood fill, and the rule that puts them there. */
const ON_BLOOD: Partial<Record<Palette, { words: string; scope: string }>> = {
  Goblet: { words: onBlood(GOBLET)!, scope: 'html[data-theme="goblet"]' },
  "Goblet's sheets": { words: onBlood(GOBLET)!, scope: 'html[data-theme="goblet"]' },
};
/** The browser's bar, in the page's own night: a theme's sheets have none of their own. */
const BAR: Partial<Record<Palette, string>> = { Dark: BAR_COLOUR.dark, "Ultra goth": BAR_COLOUR.ultragoth, Raven: BAR_COLOUR.raven, Goblet: BAR_COLOUR.goblet };
/** Where the Throws tab is drawn: in Goblet, on a sheet. */
const PANEL: Partial<Record<Palette, { dusk: string; gold: string }>> = {
  Dark: THROW_PANEL.dark,
  "Ultra goth": THROW_PANEL.ultragoth,
  Raven: THROW_PANEL.raven,
  "Goblet's sheets": THROW_PANEL.goblet,
};

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const luminance = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** A colour at `alpha` over another, as bg-gold/20 shows on dusk. */
const over = (top: string, alpha: number, under: string) => hex(rgb(top).map((v, i) => v * alpha + rgb(under)[i]! * (1 - alpha)));

describe.each(Object.entries(THEMES))("%s's colours", (theme, c) => {
  const grounds = { night: c.night!, dusk: c.dusk!, ash: c.ash! };
  const nightAndDusk = { night: c.night!, dusk: c.dusk! };

  it("has every colour Dark has", () => {
    expect(Object.keys(c).sort()).toEqual(["ash", "blood", "blood-bright", "blood-hover", "dusk", "gold", "line", "mist", "night", "parchment"]);
  });

  it("keeps text at 4.5:1 on every background it sits on", () => {
    for (const text of ["parchment", "mist", "gold", "blood-bright"])
      for (const [name, ground] of Object.entries(grounds)) expect(contrast(c[text]!, ground), `${text} on ${name}`).toBeGreaterThanOrEqual(4.5);
    for (const [name, ground] of Object.entries(nightAndDusk)) {
      // A chosen button, a note, a warning, a refusal in its box.
      expect(contrast(c.gold!, over(c.gold!, 0.2, ground)), `gold on gold/20 over ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.parchment!, over(c.gold!, 0.1, ground)), `parchment on gold/10 over ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c["blood-bright"]!, over(c.blood!, 0.1, ground)), `blood-bright on blood/10 over ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c["blood-bright"]!, over(c.blood!, 0.15, ground)), `blood-bright on blood/15 over ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.parchment!, over(c.blood!, 0.15, ground)), `parchment on blood/15 over ${name}`).toBeGreaterThanOrEqual(4.5);
    }
    // A removed line in a backstory's changes.
    expect(contrast(c.mist!, over(c.blood!, 0.2, c.dusk!)), "mist on blood/20 over dusk").toBeGreaterThanOrEqual(4.5);
    // A button on blood, and pointed at.
    const words = ON_BLOOD[theme as Palette]?.words ?? c.parchment!;
    expect(contrast(words, c.blood!), "words on blood").toBeGreaterThanOrEqual(4.5);
    expect(contrast(words, c["blood-hover"]!), "words on a blood button pointed at").toBeGreaterThanOrEqual(4.5);
  });

  it("turns a blood button darker as it is pointed at, not brighter", () => {
    expect(luminance(c["blood-hover"]!)).toBeLessThan(luminance(c.blood!));
  });

  it("keeps lines and filled boxes at 3:1 on night and dusk", () => {
    for (const [name, ground] of Object.entries(nightAndDusk)) {
      expect(contrast(c.line!, ground), `line on ${name}`).toBeGreaterThanOrEqual(3);
      expect(contrast(c.blood!, ground), `a Blood box on ${name}`).toBeGreaterThanOrEqual(3);
      expect(contrast(c.mist!, ground), `a mist box on ${name}`).toBeGreaterThanOrEqual(3);
      expect(contrast(over(c.gold!, 0.7, ground), ground), `a gold/70 box on ${name}`).toBeGreaterThanOrEqual(3);
      expect(contrast(c.gold!, ground), `the focus ring, and the Play View header's edge (#1036), on ${name}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("puts its own words for a blood fill on every one, as it is pointed at too", () => {
    const own = ON_BLOOD[theme as Palette];
    if (!own) return;
    expect(CSS).toContain(`${own.scope} :is(.bg-blood, .hover\\:bg-blood:hover, .hover\\:bg-blood-bright:hover:not(:disabled)) {\n  color: var(--on-blood);`);
  });

  it("is never a light theme: no ground anywhere is paper white (#1339)", () => {
    // Light is the sunrise's alone (#1340). Goblet's parchment sheets are the palest
    // grounds Horatio has, and still a long way from white.
    for (const ground of [c.night!, c.dusk!, c.ash!]) expect(luminance(ground)).toBeLessThan(0.7);
  });

  it("paints the browser's bar in the page's night, a dark one", () => {
    const bar = BAR[theme as Palette];
    if (!bar) return;
    expect(bar).toBe(c.night);
    expect(luminance(bar)).toBeLessThan(luminance("#d2b48c"));
  });

  it("previews throw pictures in its own dusk and gold", () => {
    const panel = PANEL[theme as Palette];
    if (!panel) return;
    expect(panel).toEqual({ dusk: c.dusk, gold: c.gold });
  });
});
