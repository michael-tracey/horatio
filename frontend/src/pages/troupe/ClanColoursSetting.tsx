import { useEffect, useRef, useState } from "react";
import { api, unwrap } from "../../api/client";
import { useClanName } from "../../components/ClanNames";
import { SettingCard, useSaveOnChange } from "../../components/SettingCard";
import { Button, ErrorText, Loading } from "../../components/ui";
import { useClanColours } from "../maps/TerritoryHolder";
import { SETTINGS } from "./setupRegistry";

/** What the maps are drawn on: the dark real-world map's land, and a light picture (horatio.map_colours). */
const DARK_MAP = "#1f1f1f";
const LIGHT_PICTURE = "#ffffff";
/** What a shape's border needs against what is behind it (WCAG, for graphics). */
const ENOUGH = 3;

function luminance(colour: string): number {
  const channel = (at: number) => {
    const c = parseInt(colour.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** The contrast ratio of two colours, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Where a colour is hard to see, if anywhere: on a dark map, a light picture, or both. */
export function hardToSee(colour: string): string | null {
  const dark = contrast(colour, DARK_MAP) < ENOUGH;
  const light = contrast(colour, LIGHT_PICTURE) < ENOUGH;
  if (dark && light) return "Hard to see on any map";
  if (dark) return "Hard to see on a dark map";
  if (light) return "Hard to see on a light picture";
  return null;
}

/**
 * The colours the troupe's maps show each clan's feeding territories in (#1543):
 * Horatio's own, picked to be told apart and to stand out on a dark map and a light
 * picture alike, or the troupe's, with one tap to put Horatio's back.
 */
export function ClanColoursSetting({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const colours = useClanColours(troupeId);
  const named = useClanName();
  const save = useSaveOnChange(
    ({ clan, colour }: { clan: string; colour: string | null }) =>
      unwrap(api.PUT("/api/troupes/{troupe_id}/clan-colours", { params: { path: { troupe_id: troupeId } }, body: { clan, colour } })),
    { message: ({ clan, colour }) => (colour ? `${named(clan)} territories are shown in ${colour} now.` : `${named(clan)} territories are shown in Horatio's colour again.`) },
  );
  const editable = canEdit && !!colours.data?.can_edit;
  return (
    <SettingCard setting={SETTINGS.clanColours} readOnly={!editable && "The troupe's storytellers and assistant storytellers choose these."}>
      {colours.isPending && <Loading />}
      <ErrorText error={colours.error ?? save.error} />
      <ColourList
        label="Clan colours"
        editable={editable}
        saving={save.isPending}
        rows={(colours.data?.clans ?? []).map((c) => ({ key: c.clan, name: named(c.clan), colour: c.colour, changed: c.changed }))}
        onChange={(clan, colour) => save.mutate({ clan, colour })}
      />
    </SettingCard>
  );
}

/** What has a colour on the maps, a clan or a sect: its colour, the troupe's own or Horatio's. */
export type ColourRow = { key: string; name: string; colour: string; changed: boolean };

/** Each clan's or sect's colour, to pick one or to put Horatio's back (`null`); it warns of one that is hard to see. */
export function ColourList({
  label: listLabel,
  rows,
  editable,
  saving,
  onChange,
}: {
  label: string;
  rows: ColourRow[];
  editable: boolean;
  saving: boolean;
  onChange: (key: string, colour: string | null) => void;
}) {
  return (
    <ul aria-label={listLabel} className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-x-4">
      {rows.map((c) => {
        const warning = hardToSee(c.colour);
        const label = `${c.name}'s colour`;
        return (
          <li key={c.key} aria-label={c.name} className="flex min-h-11 items-center gap-3 border-b border-ash py-1 text-sm">
            {editable ? (
              <ColourInput label={label} value={c.colour} disabled={saving} onPick={(colour) => colour !== c.colour && onChange(c.key, colour)} />
            ) : (
              <span aria-label={label} role="img" className="h-6 w-6 shrink-0 rounded border border-ash" style={{ background: c.colour }} />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-parchment">{c.name}</span>
              {(c.changed || warning) && (
                <span className="text-xs text-mist">
                  {[c.changed && "The troupe's own", warning].filter(Boolean).join(" · ")}
                </span>
              )}
            </span>
            {editable && c.changed && (
              <Button variant="ghost" className="min-h-11 px-2" aria-label={`Put back Horatio's colour for ${c.name}`} disabled={saving} onClick={() => onChange(c.key, null)}>
                Reset
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A colour to pick, saved once it is picked (the picker closed), not at each step of a drag through it. */
function ColourInput({ label, value, disabled, onPick }: { label: string; value: string; disabled: boolean; onPick: (colour: string) => void }) {
  const box = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(value);
  const picked = useRef(onPick);
  picked.current = onPick;
  useEffect(() => setShown(value), [value]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const done = () => picked.current(el.value);
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  return (
    <input
      ref={box}
      type="color"
      aria-label={label}
      value={shown}
      disabled={disabled}
      className="h-11 w-11 shrink-0 cursor-pointer rounded border border-ash bg-transparent p-1"
      onChange={(e) => setShown(e.target.value)}
    />
  );
}
