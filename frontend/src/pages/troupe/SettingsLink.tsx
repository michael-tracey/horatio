import { Link } from "react-router";
import { settingLink, type SettingKey } from "./setupRegistry";

/**
 * A working tab's way to its settings (#1515): "Settings ›", right-aligned above the tab's
 * content, opening the card in Setup that holds them. What changes in play stays on the tab.
 */
export function SettingsLink({ troupeId, setting }: { troupeId: string; setting: SettingKey }) {
  return (
    <div className="mb-3 flex justify-end">
      <Link to={settingLink(troupeId, setting)} className="inline-flex min-h-11 items-center text-sm text-mist underline hover:text-parchment">
        Settings ›
      </Link>
    </div>
  );
}
