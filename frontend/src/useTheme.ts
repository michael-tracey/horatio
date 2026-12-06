import { useEffect, useSyncExternalStore } from "react";
import { useMe } from "./hooks";
import { applyTheme, isTheme, rememberTheme, type Theme } from "./theme";

/**
 * Shows the signed-in person's theme, and keeps it on this device for index.html
 * next time. Until the account is known (or with no signal and nothing kept), and
 * once signed out, the page keeps the one index.html set: the theme last shown here.
 */
export function useTheme() {
  const me = useMe();
  const theme = me.data?.preferences.theme;
  useEffect(() => {
    if (!isTheme(theme)) return;
    applyTheme(theme);
    rememberTheme(theme);
  }, [theme]);
}

function shown(): Theme {
  const theme = document.documentElement.getAttribute("data-theme");
  return isTheme(theme) ? theme : "dark";
}

function watch(changed: () => void) {
  const watcher = new MutationObserver(changed);
  watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => watcher.disconnect();
}

/**
 * The theme the page is showing, from <html>'s data-theme, whoever set it: index.html
 * as the page loads, the account's (useTheme), or a change behind the curtains. For
 * what follows the theme beyond its colours, such as the logo (logos.ts).
 */
export function useShownTheme(): Theme {
  return useSyncExternalStore(watch, shown, () => "dark");
}
