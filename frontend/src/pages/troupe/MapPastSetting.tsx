import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { SettingCard, SettingForm, useSettingForm } from "../../components/SettingCard";
import { SETTINGS } from "./setupRegistry";

/** Whether the troupe's players may look back through its maps (#1640), as staff always may. */
export function MapPastSetting({ troupe, canEdit }: { troupe: TroupeOut; canEdit: boolean }) {
  const form = useSettingForm({ on: troupe.map_past }, ({ on }) =>
    unwrap(api.PATCH("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupe.id } }, body: { map_past: on } })),
  );
  return (
    <SettingCard setting={SETTINGS.mapPast} readOnly={!canEdit}>
      {canEdit ? (
        <SettingForm form={form}>
          <Checkbox
            label="Let players look back through the map"
            hint="They will see, for the first time, public domain claims that have ended, who claimed them, who held each feeding territory before, and public places and news that have left the map. Never a secret claim, who controlled a location, or another player's Haven."
            checked={form.value.on}
            onChange={(on) => form.set({ on })}
          />
        </SettingForm>
      ) : (
        <p className="text-sm">{troupe.map_past ? "Players can look back through the map." : "Only staff can look back through the map."}</p>
      )}
    </SettingCard>
  );
}
