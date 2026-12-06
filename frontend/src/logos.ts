import type { Theme } from "./theme";

/**
 * A theme's logo (#1338): the files for every place Horatio's logo shows, all in
 * public/. Each is a picture only, with no lettering: the name is beside or under it.
 */
export type Logo = {
  /** What index.css calls it, as the header's mark's and the sign-in logo's data-logo: it draws each one's light. */
  name: string;
  /** The loading screen's logo, 512px square (loaders/splash.tsx). */
  splash: string;
  /** The sign-in page's logo, two layers 384px square: the still picture, and its light behind it, which moves. */
  signIn: { still: string; light: string };
  /**
   * The header's mark, two layers 96 x 124 in the skull's frame (index.css): the
   * mark at rest, a letter of the name, and the light that comes round it when it
   * is pointed at or focused.
   */
  mark: { rest: string; light: string };
};

/** The skull in its flames (branding/make_graphics.py): Horatio's own, and its icons'. */
const SKULL: Logo = {
  name: "skull",
  splash: "/logo.webp",
  signIn: { still: "/logo-skull.webp", light: "/logo-flames.webp" },
  mark: { rest: "/mark-skull.png", light: "/mark-flames.png" },
};

/** The raven on its moon in a Gothic arch (branding/make_raven.py): its stars glint. */
const RAVEN: Logo = {
  name: "raven",
  splash: "/raven-logo.webp",
  signIn: { still: "/raven-logo-still.webp", light: "/raven-logo-glints.webp" },
  mark: { rest: "/raven-mark-rest.png", light: "/raven-mark-lit.png" },
};

/**
 * The goblet between its two candles, from the sketch (branding/make_goblet.py):
 * the mark is the goblet, and the candles stand lit beside it; their flames flicker.
 */
const GOBLET: Logo = {
  name: "goblet",
  splash: "/goblet-logo.webp",
  signIn: { still: "/goblet-logo-still.webp", light: "/goblet-logo-flames.webp" },
  mark: { rest: "/goblet-mark-rest.png", light: "/goblet-mark-lit.png" },
};

/**
 * Each theme's logo: every place a logo shows takes it from here. The favicons,
 * app icons and link previews are the skull whatever the theme: they are the
 * site's, not a setting.
 */
export const LOGOS: Record<Theme, Logo> = { dark: SKULL, ultragoth: SKULL, raven: RAVEN, goblet: GOBLET };

/**
 * The loading screen's logo in each theme, as CSS: index.html shows the screen
 * before the app starts, so the theme it set (themeOnLoad) picks the picture. As
 * a background, only the theme's own picture is fetched.
 */
export function splashLogoCss(): string {
  const rule = (scope: string, logo: Logo) => `${scope}.splash .splash-logo{background-image:url(${JSON.stringify(logo.splash)})}`;
  const others = (Object.entries(LOGOS) as [Theme, Logo][]).filter(([theme, logo]) => theme !== "dark" && logo.splash !== LOGOS.dark.splash);
  return [rule("", LOGOS.dark), ...others.map(([theme, logo]) => rule(`html[data-theme="${theme}"] `, logo))].join("\n");
}
