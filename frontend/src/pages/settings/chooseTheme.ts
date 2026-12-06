import { drawCurtains } from "../../components/Curtains";
import { useToast } from "../../components/Toast";
import { usePreferences } from "../../hooks";
import { useOnline } from "../../offline/connection";
import { THEME_NAMES, type Theme } from "../../theme";
import { useSaveSetting } from "./PreferenceControls";

/**
 * Every change of theme, between any two (#1337): the curtains close, in the new
 * theme's velvet, it is saved behind them, and they open on it. Saving needs the
 * server, so with no connection it is refused: offline, the curtains would open on
 * the old theme again. Choosing the theme already on does nothing.
 *
 * Light is not a theme but the sunrise (Sunrise.tsx), with its own effect and no
 * curtains; it never comes here.
 */
export function chooseTheme(now: Theme, to: Theme, { online, refuse, save }: { online: boolean; refuse: (message: string) => void; save: () => void }) {
  if (to === now) return;
  if (!online) refuse("Changing the theme needs a connection.");
  else drawCurtains(to, save);
}

/** Choose a theme for the signed-in person, as chooseTheme says. */
export function useChooseTheme(): (to: Theme) => void {
  // A person's settings kept on this device before there were themes have none.
  const now = usePreferences().theme ?? "dark";
  const saveSetting = useSaveSetting();
  const toast = useToast();
  const online = useOnline();
  return (to) =>
    chooseTheme(now, to, {
      online,
      refuse: (message) => toast({ message }),
      save: () => saveSetting({ theme: to }, `Theme: ${THEME_NAMES[to]}`),
    });
}
