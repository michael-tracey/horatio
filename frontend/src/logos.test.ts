import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOGOS, splashLogoCss } from "./logos";
import { THEMES } from "./theme";

const PUBLIC = join(__dirname, "..", "public");

describe("each theme's logo (#1338)", () => {
  it("has every file it names, in public/", () => {
    for (const theme of THEMES) {
      const logo = LOGOS[theme];
      for (const file of [logo.splash, logo.signIn.still, logo.signIn.light, logo.mark.rest, logo.mark.light]) {
        expect(existsSync(join(PUBLIC, file)), `${theme}: ${file}`).toBe(true);
      }
    }
  });

  it("is the skull in Dark and Ultra goth, the raven in Raven, and the goblet in Goblet", () => {
    expect(LOGOS.dark.name).toBe("skull");
    expect(LOGOS.ultragoth).toBe(LOGOS.dark);
    expect(LOGOS.raven.name).toBe("raven");
    expect(LOGOS.goblet.name).toBe("goblet");
  });

  it("keeps Goblet's mark still for reduce motion, its flames' glow too (#1339)", () => {
    const css = readFileSync(join(__dirname, "index.css"), "utf8");
    const still = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    expect(still).toContain('.header-mark[data-logo][data-mark="lit"] .mark-fire::before');
    expect(still).toContain('.header-mark[data-logo][data-mark="lit"] .mark-fire::after');
    expect(still).toContain('html[data-theme="goblet"] body::before');
  });

  it("is drawn by index.css's light for its mark and sign-in logo", () => {
    const css = readFileSync(join(__dirname, "index.css"), "utf8");
    for (const { name } of Object.values(LOGOS)) {
      if (name === "skull") continue;
      expect(css).toContain(`.header-mark[data-logo="${name}"]`);
      expect(css).toContain(`.flickering-logo[data-logo="${name}"]`);
    }
  });

  it("gives the loading screen the theme's picture, Dark's where no theme is set", () => {
    const css = splashLogoCss();
    expect(css.split("\n")[0]).toBe('.splash .splash-logo{background-image:url("/logo.webp")}');
    expect(css).toContain('html[data-theme="raven"] .splash .splash-logo{background-image:url("/raven-logo.webp")}');
    expect(css).toContain('html[data-theme="goblet"] .splash .splash-logo{background-image:url("/goblet-logo.webp")}');
  });

  it("leaves the favicons, app icons and link previews the skull's", () => {
    const manifest = readFileSync(join(PUBLIC, "site.webmanifest"), "utf8");
    const page = readFileSync(join(__dirname, "..", "index.html"), "utf8");
    for (const name of ["raven", "goblet"]) {
      expect(manifest).not.toContain(name);
      expect(page).not.toContain(name);
    }
  });
});
