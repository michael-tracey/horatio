import { renderToStaticMarkup } from "react-dom/server";
import { splashLogoCss } from "../logos";
import { themeOnLoad } from "../theme";
import { chooseOnLoad, MOTIFS } from "./motifs";
import { SplashScreen } from "./splash";

/**
 * index.html with its loading screen put in (#568): the loaders' styles, the
 * screen with every motif in it, and a script that picks the one last seen on this
 * device, all before the app's own CSS and script arrive. With them, the script that
 * sets the theme last shown here (#635), so the page never flashes Dark first, and
 * the theme's logo for the screen (#1338).
 * vite.config.ts runs this as the page is served and built.
 */
export function withLoadingScreen(html: string, css: string): string {
  const screen = renderToStaticMarkup(<SplashScreen motifs={MOTIFS} />);
  return html
    .replace("<!-- theme -->", `<script>${themeOnLoad()}</script>`)
    .replace("<!-- loaders.css -->", `<style>\n${css}</style><style>\n${splashLogoCss()}\n</style>`)
    .replace("<!-- loading screen -->", `${screen}<script>${chooseOnLoad()}</script>`);
}
