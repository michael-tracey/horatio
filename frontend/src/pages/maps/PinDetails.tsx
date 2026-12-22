import { useRef, useState, type FormEvent } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut, MapPinOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { Markdown } from "../../components/Markdown";
import { Button, ErrorText, Field, Textarea } from "../../components/ui";
import { ACCEPT, MAX_BYTES } from "../news/PostForm";
import { drawing, type MapChanges } from "./mapChanges";
import { added, type MapPinIn } from "./mapEdit";
import { ToolIcon } from "./mapParts";

/*
 * A labelled pin's description and picture (#1549): staff's form on the pin's panel,
 * and what everyone who sees the pin sees on its card. A location's pin has neither:
 * it shows its location.
 */

const small = "min-h-11";

/** A labelled pin's picture, kept as a post's is: add "/1200.webp" or "/600.webp". */
export const pinPicture = {
  upload: (mapId: string, pinId: string, file: Blob) => {
    const form = new FormData();
    form.append("file", file, file instanceof File ? file.name : "picture.webp");
    return unwrap(
      api.POST("/api/maps/{map_id}/pins/{pin_id}/picture", {
        params: { path: { map_id: mapId, pin_id: pinId } },
        body: form as never,
        bodySerializer: (b: unknown) => b as FormData,
      }),
    );
  },
  remove: (mapId: string, pinId: string) => unwrap(api.DELETE("/api/maps/{map_id}/pins/{pin_id}/picture", { params: { path: { map_id: mapId, pin_id: pinId } } })),
};

/**
 * The pin's picture as it is now, its largest copy, kept in the browser so Undo can put
 * it back once its files are gone; null when it has none, or it can't be had.
 */
export async function keptPicture(pin: MapPinOut): Promise<Blob | null> {
  if (!pin.picture) return null;
  try {
    const got = await fetch(`${pin.picture}/1200.webp`);
    return got.ok ? await got.blob() : null;
  } catch {
    return null;
  }
}

/** Undo of taking a pin off: place it again, and give it back its picture. */
export function placeAgain(mapId: string, again: MapPinIn, picture: Blob | null) {
  return async (after: MapOut): Promise<MapOut> => {
    const back = await drawing.addPin(mapId, again);
    const made = added(after.pins, back.pins);
    return picture && made ? pinPicture.upload(mapId, made.id, picture) : back;
  };
}

/** On the pin's panel: its description, and its picture, each saved with Undo. */
export function PinDetailsForm({ map, pin, changes }: { map: MapOut; pin: MapPinOut; changes: MapChanges }) {
  const name = pin.name || "Unnamed";
  return (
    <div className="flex flex-col gap-3">
      {/* Fresh from the pin each time it changes, an Undo among them. */}
      <Description key={pin.description} map={map} pin={pin} name={name} changes={changes} />
      <Picture map={map} pin={pin} name={name} changes={changes} />
    </div>
  );
}

function Description({ map, pin, name, changes }: { map: MapOut; pin: MapPinOut; name: string; changes: MapChanges }) {
  const [text, setText] = useState(pin.description);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const was = pin.description;
    void changes.run({
      save: () => drawing.changePin(map.id, pin.id, { description: text }),
      message: text.trim() ? `Saved the description of ${name}.` : `Took the description off ${name}.`,
      undo: () => drawing.changePin(map.id, pin.id, { description: was }),
    });
  };
  return (
    <form aria-label={`Description of ${name}`} className="flex flex-col gap-2" onSubmit={save}>
      <Field label="Description" hint="Players who see the pin read it on its card. Markdown: **bold**, *italics*, lists and links.">
        <Textarea rows={4} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <Button type="submit" variant="secondary" className={`${small} self-start`} disabled={changes.saving || text.trim() === pin.description}>
        <ToolIcon name="save" />
        Save the description
      </Button>
    </form>
  );
}

function Picture({ map, pin, name, changes }: { map: MapOut; pin: MapPinOut; name: string; changes: MapChanges }) {
  const input = useRef<HTMLInputElement>(null);
  const [tooBig, setTooBig] = useState(false);
  const [busy, setBusy] = useState(false);

  /** Put the picture it had back: the copy kept, or none. */
  const back = (was: Blob | null) => () => (was ? pinPicture.upload(map.id, pin.id, was) : pinPicture.remove(map.id, pin.id));

  const choose = async (file: File) => {
    setBusy(true);
    const was = await keptPicture(pin);
    setBusy(false);
    void changes.run({
      save: () => pinPicture.upload(map.id, pin.id, file),
      message: pin.picture ? `Changed the picture of ${name}.` : `Added a picture to ${name}.`,
      // A picture that couldn't be kept can't be put back.
      undo: was || !pin.picture ? back(was) : undefined,
    });
  };
  const remove = async () => {
    setBusy(true);
    const was = await keptPicture(pin);
    setBusy(false);
    void changes.run({
      save: () => pinPicture.remove(map.id, pin.id),
      message: `Took the picture off ${name}.`,
      undo: was ? back(was) : undefined,
    });
  };

  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="text-mist">Picture</span>
      {pin.picture && <img src={`${pin.picture}/600.webp`} alt={`The picture of ${name}`} className="h-auto max-h-48 w-fit max-w-full rounded-md border border-ash" />}
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        aria-label={`Choose a picture for ${name}`}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setTooBig(file.size > MAX_BYTES);
          if (file.size <= MAX_BYTES) void choose(file);
        }}
      />
      <span className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" className={small} disabled={changes.saving || busy} onClick={() => input.current?.click()}>
          <ToolIcon name={pin.picture ? "swap" : "plus"} />
          {pin.picture ? "Choose another picture" : "Add a picture"}
        </Button>
        {pin.picture && (
          <Button type="button" variant="ghost" className={small} disabled={changes.saving || busy} onClick={() => void remove()}>
            <ToolIcon name="trash" />
            Remove the picture
          </Button>
        )}
      </span>
      {tooBig && <ErrorText error="That picture is over 10 MB. Try a smaller one." />}
    </div>
  );
}

/** On the pin's card: its picture, the width of the card, tapped to see it whole; and its description. */
export function PinAbout({ pin }: { pin: MapPinOut }) {
  const [whole, setWhole] = useState(false);
  const name = pin.name || "Unnamed";
  if (!pin.picture && !pin.description) return null;
  return (
    <>
      {pin.picture && (
        <button type="button" className="block w-full cursor-zoom-in rounded-md" aria-label={`Show the picture of ${name} full size`} onClick={() => setWhole(true)}>
          <img src={`${pin.picture}/600.webp`} alt={`The picture of ${name}`} className="block h-auto max-h-56 w-full rounded-md object-contain" />
        </button>
      )}
      {pin.description && <Markdown text={pin.description} />}
      {pin.picture && (
        <Dialog title={name} open={whole} wide phoneFull onClose={() => setWhole(false)}>
          <img src={`${pin.picture}/1200.webp`} alt={`The picture of ${name}`} className="mx-auto block h-auto max-w-full" />
        </Dialog>
      )}
    </>
  );
}
