import { useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import type { LocationOut, MapOut, MapPinOut } from "../../api/types";
import { Markdown } from "../../components/Markdown";
import { Toggle } from "../../components/Toggle";
import { Button, Field, Select, Textarea } from "../../components/ui";
import { useDraft } from "../../draft";
import { drawing, type MapChanges } from "./mapChanges";
import { added, type MapPinIn } from "./mapEdit";
import { ToolIcon } from "./mapParts";
import { DatesForm } from "./PlaceDates";
import { PIN_TYPE_KEYS, PIN_TYPES, pinTypeName, type PinType } from "./pinTypes";
import { PictureField, pictureForm, TappedPicture, type Saver } from "./PlacePicture";

/*
 * What a pin says of its place: its type, its description, its picture and its dates (#1637). A labelled
 * pin has its own (#1549); a location's pin shows its location's (#1608), the same on
 * every map, which staff change from the pin's panel as from the location's page. And
 * what whoever may see them sees on the pin's card.
 */

const small = "min-h-11";

/** A labelled pin's picture. */
export const pinPicture = {
  upload: (mapId: string, pinId: string, file: Blob) =>
    unwrap(
      api.POST("/api/maps/{map_id}/pins/{pin_id}/picture", {
        params: { path: { map_id: mapId, pin_id: pinId } },
        body: pictureForm(file) as never,
        bodySerializer: (b: unknown) => b as FormData,
      }),
    ),
  remove: (mapId: string, pinId: string) => unwrap(api.DELETE("/api/maps/{map_id}/pins/{pin_id}/picture", { params: { path: { map_id: mapId, pin_id: pinId } } })),
};

type Details = { description?: string; pin_type?: PinType | null; details_shown?: boolean; starts_on?: string | null; ends_on?: string | null; fade_days?: number | null };

/** What a location's pins show of it, changed on the location. */
export const locationDetails = {
  change: (locationId: string, body: Details) =>
    // Only what is given changes: the rest is left out, though the API's type names it all.
    unwrap(api.PATCH("/api/locations/{location_id}", { params: { path: { location_id: locationId } }, body: body as components["schemas"]["LocationChange"] })),
  upload: (locationId: string, file: Blob) =>
    unwrap(
      api.POST("/api/locations/{location_id}/picture", {
        params: { path: { location_id: locationId } },
        body: pictureForm(file) as never,
        bodySerializer: (b: unknown) => b as FormData,
      }),
    ),
  remove: (locationId: string) => unwrap(api.DELETE("/api/locations/{location_id}/picture", { params: { path: { location_id: locationId } } })),
};

/** Undo of taking a pin off: place it again, and give a labelled one back its picture. */
export function placeAgain(mapId: string, again: MapPinIn, picture: Blob | null) {
  return async (after: MapOut): Promise<MapOut> => {
    const back = await drawing.addPin(mapId, again);
    const made = added(after.pins, back.pins);
    return picture && made ? pinPicture.upload(mapId, made.id, picture) : back;
  };
}

/** Where a place's details are changed: each answers with what `Saver` takes. */
type Source<T> = { change: (body: Details) => Promise<T>; upload: (file: Blob) => Promise<T>; remove: () => Promise<T> };

/** On the pin's panel: its type, description, picture and dates, each saved with Undo. */
export function PinDetailsForm({ map, pin, changes }: { map: MapOut; pin: MapPinOut; changes: MapChanges }) {
  const client = useQueryClient();
  const locationId = pin.location_id;
  /** A location changed: the map as it is now, and whatever else shows the location asked again. */
  const thenMap = async (changed: Promise<unknown>): Promise<MapOut> => {
    await changed;
    void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "map" || q.queryKey[1] !== map.id });
    return unwrap(api.GET("/api/maps/{map_id}", { params: { path: { map_id: map.id } } }));
  };
  const source: Source<MapOut> = locationId
    ? {
        change: (body) => thenMap(locationDetails.change(locationId, body)),
        upload: (file) => thenMap(locationDetails.upload(locationId, file)),
        remove: () => thenMap(locationDetails.remove(locationId)),
      }
    : {
        change: (body) => drawing.changePin(map.id, pin.id, body),
        upload: (file) => pinPicture.upload(map.id, pin.id, file),
        remove: () => pinPicture.remove(map.id, pin.id),
      };
  const saver: Saver<MapOut> = { run: (change) => void changes.run(change), saving: changes.saving };
  const place = { ...pin, troupe_id: map.troupe_id, name: pin.name || "Unnamed" };
  return (
    <div className="flex flex-col gap-3">
      <TypeField place={place} source={source} changes={saver} />
      <Description place={place} source={source} changes={saver} location={!!locationId} />
      <PictureField name={place.name} picture={pin.picture} changes={saver} upload={source.upload} remove={source.remove} />
      {locationId && <ShownSwitch place={place} source={source} changes={saver} />}
      <DatesForm place={place} change={source.change} changes={saver} hint={locationId ? "The location's own, the same on every map." : undefined} />
    </div>
  );
}

/** On a location's page: what its pins show of it, but its description, which is in its form. */
export function LocationPinDetails({ location, changes }: { location: { id: string; name: string; pin_type: PinType | null; picture: string | null; details_shown: boolean }; changes: Saver<unknown> }) {
  const source: Source<unknown> = {
    change: (body) => locationDetails.change(location.id, body),
    upload: (file) => locationDetails.upload(location.id, file),
    remove: () => locationDetails.remove(location.id),
  };
  return (
    <div className="flex flex-col gap-3">
      <PictureField name={location.name} picture={location.picture} changes={changes} upload={source.upload} remove={source.remove} />
      <TypeField place={location} source={source} changes={changes} />
      <ShownSwitch place={location} source={source} changes={changes} />
    </div>
  );
}

/** On a location's page: the days it is there (#1637), and its fade on the maps. */
export function LocationDates({ location, changes }: { location: Pick<LocationOut, "id" | "troupe_id" | "name" | "starts_on" | "ends_on" | "fade_days">; changes: Saver<unknown> }) {
  return (
    <DatesForm
      place={location}
      change={(body) => locationDetails.change(location.id, body)}
      changes={changes}
      hint="For a place that opened, closed or burnt down. Once it has ended it stays on the Locations list, but it's off today's maps, gives its controller nothing, and no new quest or game can be held there."
    />
  );
}

/** What kind of place it is. */
function TypeField<T>({ place, source, changes }: { place: { name: string; pin_type: PinType | null }; source: Source<T>; changes: Saver<T> }) {
  const was = place.pin_type;
  const save = (to: PinType | null) =>
    changes.run({
      save: () => source.change({ pin_type: to }),
      message: to ? `${place.name} is shown as: ${pinTypeName(to).toLowerCase()}.` : `Took the type off ${place.name}.`,
      undo: () => source.change({ pin_type: was }),
    });
  return (
    <Field label="Type of pin" hint="An icon in its pin, and in words on its card. Whoever sees the pin sees it.">
      <Select className={`${small} sm:max-w-xs`} value={was ?? ""} disabled={changes.saving} onChange={(e) => save((e.target.value || null) as PinType | null)}>
        <option value="">None</option>
        {PIN_TYPE_KEYS.map((key) => (
          <option key={key} value={key}>
            {PIN_TYPES[key].label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Whether players who see a location on the map see its description and picture there. */
function ShownSwitch<T>({ place, source, changes }: { place: { name: string; details_shown: boolean }; source: Source<T>; changes: Saver<T> }) {
  return (
    <Toggle
      end
      className="min-h-11"
      label="Players who see it on the map see its description and picture"
      checked={place.details_shown}
      disabled={changes.saving}
      onChange={(on) =>
        changes.run({
          save: () => source.change({ details_shown: on }),
          message: on ? `Players who see ${place.name} on the map see its description and picture now.` : `Players who see ${place.name} on the map no longer see its description and picture.`,
          undo: () => source.change({ details_shown: !on }),
        })
      }
    />
  );
}

function Description<T>({ place, source, changes, location }: { place: { name: string; description: string }; source: Source<T>; changes: Saver<T>; location: boolean }) {
  const { name } = place;
  const [text, setText, settle] = useDraft(place.description);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const was = place.description;
    changes.run({
      save: async () => {
        const after = await source.change({ description: text });
        settle(text);
        return after;
      },
      message: text.trim() ? `Saved the description of ${name}.` : `Took the description off ${name}.`,
      undo: () => source.change({ description: was }),
    });
  };
  return (
    <form aria-label={`Description of ${name}`} className="flex flex-col gap-2" onSubmit={save}>
      <Field
        label="Description"
        hint={`${location ? "The location's own, the same on every map." : "Players who see the pin read it on its card."} Markdown: **bold**, *italics*, lists and links.`}
      >
        <Textarea rows={4} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <Button type="submit" variant="secondary" className={`${small} self-start`} disabled={changes.saving || text.trim() === place.description}>
        <ToolIcon name="save" />
        Save the description
      </Button>
    </form>
  );
}

/** On the pin's card: its picture, the width of the card, tapped to see it whole; and its description. Staff are told where players don't see them. */
export function PinAbout({ pin, staff = false }: { pin: MapPinOut; staff?: boolean }) {
  if (!pin.picture && !pin.description) return null;
  const hidden = staff && !!pin.location_id && !pin.details_shown;
  return (
    <>
      {pin.picture && <TappedPicture name={pin.name || "Unnamed"} picture={pin.picture} className="w-full" />}
      {pin.description && <Markdown text={pin.description} />}
      {hidden && <p className="text-xs text-mist">{pin.layer === "havens" ? "Only staff and its player see this." : "Only staff see this."}</p>}
    </>
  );
}
