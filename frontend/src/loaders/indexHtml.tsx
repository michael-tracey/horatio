import { renderToStaticMarkup } from "react-dom/server";
import { splashLogoCss } from "../logos";
import { fontsOnLoad } from "../fonts";
import { themeOnLoad } from "../theme";
import { sayIfScriptsFail } from "./failed";
import { chooseOnLoad, MOTIFS } from "./motifs";
import { SplashFailed, SplashScreen } from "./splash";

/**
 * index.html with its loading screen put in (#568): the loaders' styles, the
 * screen with every motif in it, and a script that picks the one last seen on this
 * device, all before the app's own CSS and script arrive. With them, the script that
 * sets the theme last shown here (#635), so the page never flashes Dark first, and
 * the theme's logo for the screen (#1338), and asks for the fonts without the page
 * waiting for them (#1760); and the one that says so if the app's own
 * scripts don't load (#1679), in the head to be listening before they are asked for.
 * vite.config.ts runs this as the page is served and built.
 */
export function withLoadingScreen(html: string, css: string): string {
  const screen = renderToStaticMarkup(
    <SplashScreen motifs={MOTIFS}>
      <SplashFailed />
    </SplashScreen>,
  );
  return html
    .replace("<!-- theme -->", `<script>${themeOnLoad()}${fontsOnLoad()}</script><script>${sayIfScriptsFail()}</script>`)
    .replace("<!-- loaders.css -->", `<style>\n${css}</style><style>\n${splashLogoCss()}\n</style>`)
    .replace("<!-- loading screen -->", `${screen}<script>${chooseOnLoad()}</script>`);
}
