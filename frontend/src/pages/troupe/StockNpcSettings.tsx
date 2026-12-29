import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { SettingCard, SettingForm, useSettingForm } from "../../components/SettingCard";
import { useLoaded } from "../../loaded";
import { kindPages } from "./npcKinds";
import { SETTINGS } from "./setupRegistry";

type Draft = { epic: boolean; vol2: string[] };

/**
 * The troupe's Stock NPC options (#1382): Epic Stock NPCs, the optional rule that
 * rates them up to 10 with Willpower (Vol. 2 p. 315; Issue 1 p. 113), and which
 * hunters it plays by Volume 2's rewrite of them rather than the core book's
 * (Vol. 2 pp. 316–325). Both off unless chosen.
 */
export function StockNpcSettings({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const troupe = useQuery({ queryKey: ["troupe", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", path)) });
  const kinds = useQuery({ queryKey: ["npc-kinds"], queryFn: () => unwrap(api.GET("/api/npc-kinds")), staleTime: Infinity });
  const troupeLoaded = useLoaded(troupe);
  const kindsLoaded = useLoaded(kinds);
  if (troupeLoaded.instead) return troupeLoaded.instead;
  if (kindsLoaded.instead) return kindsLoaded.instead;
  const rewritten = kindsLoaded.data.filter((k) => k.vol2);
  return (
    <SettingCard setting={SETTINGS.stockNpcs} readOnly={!canEdit}>
      {canEdit ? (
        <OptionsForm troupe={troupeLoaded.data} rewritten={rewritten} />
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          <li>{troupeLoaded.data.stock_epic ? "Epic Stock NPCs: rated up to 10, with Willpower from 6." : "Stock NPCs are rated 1 to 5, as the core book has them."}</li>
          {rewritten.map((k) => (
            <li key={k.key}>
              {k.name}: {troupeLoaded.data.vol2_npc_kinds.includes(k.key) ? `Volume 2's, ${k.vol2?.name}` : "the core book's"}
            </li>
          ))}
        </ul>
      )}
    </SettingCard>
  );
}

function OptionsForm({ troupe, rewritten }: { troupe: TroupeOut; rewritten: { key: string; name: string; vol2?: { name: string; page: number; to_page: number | null } | null }[] }) {
  const form = useSettingForm<Draft>({ epic: troupe.stock_epic, vol2: troupe.vol2_npc_kinds }, (value) =>
    unwrap(api.PUT("/api/troupes/{troupe_id}/stock-npcs", { params: { path: { troupe_id: troupe.id } }, body: { epic: value.epic, vol2_kinds: value.vol2 } })),
  );
  const draft = form.value;
  const pick = (key: string, on: boolean) => form.set({ vol2: on ? [...draft.vol2.filter((k) => k !== key), key] : draft.vol2.filter((k) => k !== key) });
  return (
    <SettingForm form={form}>
      <Checkbox
        label="Epic Stock NPCs"
        hint="Rated up to 10, with a test pool of twice that, and Willpower equal to the rating from 6 (Vol. 2 p. 315). A supernatural one may take the elder specialisation (Issue 1 p. 113). Switched off, NPCs already rated higher keep their ratings until they are changed."
        checked={draft.epic}
        onChange={(epic) => form.set({ epic })}
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm text-mist">Hunters by Volume 2 (Vol. 2 pp. 316–325). Unticked, a kind plays by the core book's. NPCs of a kind change with it.</legend>
        {rewritten.map((k) => (
          <Checkbox
            key={k.key}
            label={`${k.name}: play Volume 2's`}
            hint={k.vol2 && `${k.vol2.name} (${kindPages({ ...k.vol2, book: "Vol. 2" })})`}
            checked={draft.vol2.includes(k.key)}
            onChange={(on) => pick(k.key, on)}
          />
        ))}
      </fieldset>
    </SettingForm>
  );
}
