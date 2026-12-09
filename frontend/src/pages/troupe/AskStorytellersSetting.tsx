import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { SettingCard, useSaveOnChange } from "../../components/SettingCard";
import { Toggle } from "../../components/Toggle";
import { ErrorText } from "../../components/ui";
import { SETTINGS } from "./settingsIndex";

/** Whether the troupe's players can ask the storytellers at its games (#1371): off by default. */
export function AskStorytellersSetting({
  troupe,
  canEdit,
}: {
  troupe: TroupeOut;
  canEdit: boolean;
}) {
  const save = useSaveOnChange((on: boolean) =>
    unwrap(
      api.PATCH("/api/troupes/{troupe_id}", {
        params: { path: { troupe_id: troupe.id } },
        body: { at_game_requests: on },
      }),
    ),
  );
  const on = troupe.at_game_requests ?? false;
  return (
    <SettingCard setting={SETTINGS.askStorytellers} readOnly={!canEdit}>
      {!canEdit ? (
        <p className="text-sm">
          {on
            ? "Players can ask the storytellers at games."
            : "Off: players find their storytellers at the game."}
        </p>
      ) : (
        <div className="flex flex-col gap-2 text-sm">
          <Toggle
            label="Players can ask the storytellers at game"
            hint="A Contacts or Allies ask spends one of its uses for the game, given back if the player withdraws it before anyone claims it. Requests still open when the game ends go unanswered."
            checked={on}
            disabled={save.isPending}
            onChange={(next) => save.mutate(next)}
          />
          <ErrorText error={save.error} />
        </div>
      )}
    </SettingCard>
  );
}
