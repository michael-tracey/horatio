import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { Checkbox } from "../../components/Checkbox";
import { RadioList } from "../../components/RadioList";
import { SettingCard, SettingForm, useSettingForm } from "../../components/SettingCard";
import { Field, Input } from "../../components/ui";
import { CATCH_UP_DEFAULTS, catchUpText } from "./catchUp";
import { SETTINGS } from "./settingsIndex";

/**
 * Catch-up XP (#1235), off unless switched on: a character more than the gap below the XP
 * ceiling gets extra XP with each award (a game's at check-in, Award XP for the whole
 * troupe, a downtime's for completing it), a set amount more or double, until it is within
 * the gap. Its own entry in the character's XP history.
 */
export function CatchUpXp({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const troupe = useQuery({ queryKey: ["troupe", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", path)) });
  const saved = troupe.data?.catch_up ?? CATCH_UP_DEFAULTS;
  const form = useSettingForm(saved, (catchUp) => unwrap(api.PATCH("/api/troupes/{troupe_id}", { ...path, body: { catch_up: catchUp } })), {
    first: [["troupe", troupeId]],
  });
  if (!troupe.data) return null;
  if (!canEdit)
    return (
      <SettingCard setting={SETTINGS.catchUpXp} state={saved.on ? "On" : "Off"} readOnly>
        <p className="text-sm">{catchUpText(saved)}</p>
      </SettingCard>
    );
  const v = form.value;
  const number = (key: "gap" | "plus", label: string, max: number) => (
    <Input type="number" min={1} max={max} required aria-label={label} value={v[key]} onChange={(e) => form.set({ [key]: Number(e.target.value) })} className="w-20" />
  );
  return (
    <SettingCard setting={SETTINGS.catchUpXp} state={saved.on ? "On" : "Off"}>
      <SettingForm form={form}>
        <Checkbox label="Give catch-up XP" hint={`The ceiling is ${troupe.data.xp_ceiling} XP now.`} checked={v.on} onChange={(on) => form.set({ on })} />
        {v.on && (
          <>
            <Field label="Gap below the ceiling" hint="A character more than this below the ceiling catches up, until it is within it.">
              {number("gap", "Gap below the ceiling", 10000)}
            </Field>
            <RadioList
              label="Extra with each award"
              value={v.extra}
              options={[
                {
                  value: "plus",
                  label: "A set amount more",
                  hint: "The same extra with every award.",
                  children: <span className="flex items-center gap-2">{number("plus", "XP more with each award", 100)} XP more</span>,
                },
                { value: "double", label: "Double", hint: "As much again as the award gave." },
              ]}
              onChange={(extra) => form.set({ extra })}
            />
            <p className="text-mist">{catchUpText(v)}</p>
          </>
        )}
      </SettingForm>
    </SettingCard>
  );
}
