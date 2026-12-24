import { api, unwrap } from "../../api/client";
import { SettingCard, useSaveOnChange } from "../../components/SettingCard";
import { ErrorText, Loading } from "../../components/ui";
import { useSectColours } from "../maps/TerritoryHolder";
import { ColourList } from "./ClanColoursSetting";
import { SETTINGS } from "./setupRegistry";

/**
 * The colours the troupe's maps show each sect's domains in (#1628), changed as the clans'
 * are: Horatio's own, or the troupe's, with one tap to put Horatio's back.
 */
export function SectColoursSetting({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const colours = useSectColours(troupeId);
  const save = useSaveOnChange(
    ({ sect, colour }: { sect: string; colour: string | null }) =>
      unwrap(api.PUT("/api/troupes/{troupe_id}/sect-colours", { params: { path: { troupe_id: troupeId } }, body: { sect, colour } })),
    { message: ({ sect, colour }) => (colour ? `${sect} domains are shown in ${colour} now.` : `${sect} domains are shown in Horatio's colour again.`) },
  );
  const editable = canEdit && !!colours.data?.can_edit;
  return (
    <SettingCard setting={SETTINGS.sectColours} readOnly={!editable && "The troupe's storytellers and assistant storytellers choose these."}>
      {colours.isPending && <Loading />}
      <ErrorText error={colours.error ?? save.error} />
      <ColourList
        label="Sect colours"
        editable={editable}
        saving={save.isPending}
        rows={(colours.data?.sects ?? []).map((s) => ({ key: s.sect, name: s.sect, colour: s.colour, changed: s.changed }))}
        onChange={(sect, colour) => save.mutate({ sect, colour })}
      />
    </SettingCard>
  );
}
