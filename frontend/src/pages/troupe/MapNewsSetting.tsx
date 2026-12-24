import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { SettingCard, SettingForm, useSettingForm } from "../../components/SettingCard";
import { Field, Input } from "../../components/ui";
import { MOST_DAYS } from "../news/storyFade";
import { SETTINGS } from "./setupRegistry";

/** Whether the troupe's news stories show on its maps where they happened (#1639), and how many days one takes to fade from them. */
export function MapNewsSetting({ troupe, canEdit }: { troupe: TroupeOut; canEdit: boolean }) {
  const form = useSettingForm({ on: troupe.map_news, days: troupe.map_news_days }, ({ on, days }) =>
    unwrap(api.PATCH("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupe.id } }, body: { map_news: on, map_news_days: days } })),
  );
  const days = troupe.map_news_days === 1 ? "1 day" : `${troupe.map_news_days} days`;
  return (
    <SettingCard setting={SETTINGS.mapNews} readOnly={!canEdit}>
      {canEdit ? (
        <SettingForm form={form}>
          <Checkbox
            label="Show news stories on the map"
            hint="Each published story that was given a place, for everyone who can read it."
            checked={form.value.on}
            onChange={(on) => form.set({ on })}
          />
          <Field label="Days a story fades over" hint="Then it leaves the map, and stays in the News. 90 is about three months. A story can be given its own, or none, as it's written.">
            <Input type="number" min={1} max={MOST_DAYS} required value={form.value.days} onChange={(e) => form.set({ days: Number(e.target.value) })} className="min-h-11 w-28" />
          </Field>
        </SettingForm>
      ) : (
        <p className="text-sm">{troupe.map_news ? `News stories show on the map, fading over ${days}.` : "News stories don't show on the map."}</p>
      )}
    </SettingCard>
  );
}
