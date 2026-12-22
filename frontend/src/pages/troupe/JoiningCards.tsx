import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { SettingCard, useSaveOnChange } from "../../components/SettingCard";
import { ErrorText, Loading } from "../../components/ui";
import { useCatalogue } from "../../catalogue";
import { SETTINGS } from "./setupRegistry";

/** Who may join (#908): the splats and sects player characters may be, in Setup › Joining & creation (#1515). */

/** "Vampire and Ghoul": the splats whose player characters may join, in words. */
export function useSplatsText(troupe: TroupeOut) {
  const splats = useQuery({
    queryKey: ["splats"],
    queryFn: () => unwrap(api.GET("/api/rules")),
    staleTime: 5 * 60_000,
  });
  const label = (splat: string) => splats.data?.find((s) => s.splat === splat)?.label ?? splat;
  const named = troupe.allowed_splats.map(label);
  return {
    splats,
    text: named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}` : named[0],
  };
}

/** Which sects' player characters may join, in a sentence. */
export function sectsText(allowed: string[]) {
  return allowed.length ? `Player characters from ${allowed.join(", ")} may join.` : "Player characters from any sect may join.";
}

/** Which sects' player characters may join. None ticked means any may. */
export function SectsCard({ troupe, canEdit }: { troupe: TroupeOut; canEdit: boolean }) {
  // The book's sects alone: nothing else on this page needs the catalogue.
  const catalogue = useCatalogue("vampire", null, {
    category: "sect",
    enabled: canEdit,
  });
  const save = useSaveOnChange(
    (allowed_sects: string[]) =>
      unwrap(
        api.PATCH("/api/troupes/{troupe_id}", {
          params: { path: { troupe_id: troupe.id } },
          body: { allowed_sects },
        }),
      ),
    { rules: true },
  );
  const allowed = troupe.allowed_sects;
  const sects = (catalogue.data?.traits ?? []).filter((t) => t.category === "sect").map((t) => t.name);

  return (
    <SettingCard setting={SETTINGS.sects} about={canEdit ? undefined : null} readOnly={!canEdit}>
      {!canEdit ? (
        <p className="text-sm">{sectsText(allowed)}</p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">Which sects may player characters join from?</legend>
          {/* Two a row where the card has room, beside Splats on a wider screen (#1551). */}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-6 gap-y-2">
            {sects.map((sect) => (
              <Checkbox
                key={sect}
                label={sect}
                checked={allowed.includes(sect)}
                disabled={save.isPending}
                onChange={(on) => save.mutate(on ? [...allowed, sect] : allowed.filter((s) => s !== sect))}
              />
            ))}
          </div>
          <ErrorText error={save.error ?? catalogue.error} />
        </fieldset>
      )}
    </SettingCard>
  );
}

/** Which splats' player characters may join, and be built for the troupe: Vampire, Ghoul. At least one. */
export function SplatsCard({ troupe, canEdit }: { troupe: TroupeOut; canEdit: boolean }) {
  const { splats, text } = useSplatsText(troupe);
  const save = useSaveOnChange((allowed_splats: string[]) =>
    unwrap(
      api.PATCH("/api/troupes/{troupe_id}", {
        params: { path: { troupe_id: troupe.id } },
        body: { allowed_splats },
      }),
    ),
  );
  const allowed = troupe.allowed_splats;

  return (
    <SettingCard setting={SETTINGS.splats} about={canEdit ? undefined : null} readOnly={!canEdit}>
      {!canEdit ? (
        <p className="text-sm">{text} player characters may join.</p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">Which splats may player characters be?</legend>
          {splats.isPending && <Loading compact />}
          {(splats.data ?? []).map(({ splat, label }) => (
            <Checkbox
              key={splat}
              label={label}
              checked={allowed.includes(splat)}
              disabled={save.isPending || (allowed.length === 1 && allowed.includes(splat))}
              onChange={(on) => save.mutate(on ? [...allowed, splat] : allowed.filter((s) => s !== splat))}
            />
          ))}
          <ErrorText error={save.error ?? splats.error} />
        </fieldset>
      )}
    </SettingCard>
  );
}
