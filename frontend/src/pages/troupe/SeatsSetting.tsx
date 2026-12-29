import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { useClanName } from "../../components/ClanNames";
import { Checkbox } from "../../components/Checkbox";
import { SettingCard } from "../../components/SettingCard";
import { Button, ErrorText } from "../../components/ui";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { SETTINGS } from "./setupRegistry";

/**
 * Which clans have a seat at the troupe's court (issue #267). Until staff choose,
 * the clans whose Primogen is held here do, or every clan where no one holds it.
 * On the Who's Who, characters of the others are under Other, each with who
 * represents them. In Setup › Court (#1515); its storytellers change it.
 */
export function SeatsSetting({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const seats = useQuery({ queryKey: ["seats", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/seats", path)) });
  const save = useAction((clans: string[] | null) => unwrap(api.PUT("/api/troupes/{troupe_id}/seats", { ...path, body: { clans } })));
  const named = useClanName();
  const loaded = useLoaded(seats);
  if (loaded.instead) return loaded.instead;
  const { clans, seated, chosen, primogen } = loaded.data;
  const now = seated ?? clans;
  const toggle = (clan: string, on: boolean) => save.mutate(on ? [...now, clan] : now.filter((c) => c !== clan));
  return (
    <SettingCard setting={SETTINGS.seats} readOnly={!canEdit}>
      <p className="mb-3 text-sm">
        {chosen
          ? "You chose these clans."
          : primogen.length > 0
            ? "Until you choose, the clans whose Primogen is held here have a seat."
            : "Until you choose, every clan has a seat, as no one holds Primogen here."}
      </p>
      {!canEdit ? (
        <p className="text-sm">{now.map(named).join(", ")}</p>
      ) : (
        <fieldset aria-label="Clans with a seat at court" className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
          {clans.map((clan) => {
            const on = now.includes(clan);
            return (
              <Checkbox
                key={clan}
                label={named(clan)}
                checked={on}
                // At least one clan keeps a seat.
                disabled={save.isPending || (on && now.length === 1)}
                onChange={(next) => toggle(clan, next)}
              />
            );
          })}
        </fieldset>
      )}
      {canEdit && chosen && (
        <Button variant="secondary" className="mt-3" disabled={save.isPending} onClick={() => save.mutate(null)}>
          Go back to who holds Primogen
        </Button>
      )}
      <ErrorText error={save.error} />
    </SettingCard>
  );
}
