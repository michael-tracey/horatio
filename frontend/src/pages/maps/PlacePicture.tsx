import { useRef, useState } from "react";
import { Dialog } from "../../components/Dialog";
import { useToast } from "../../components/Toast";
import { Button, ErrorText } from "../../components/ui";
import { useAction } from "../../hooks";
import { ACCEPT, MAX_BYTES } from "../news/PostForm";
import { ToolIcon } from "./mapParts";

/*
 * The picture of a labelled pin (#1549), of a location, or of a player's own Haven
 * (#1608): shown, given, changed and taken away in the same way wherever it is kept.
 * An address is given without its size: add "/1200.webp" or "/600.webp".
 */

/** A change saved at once, with how to undo it. `T` is what the server answers with. */
export type Saving<T> = { save: () => Promise<T>; message: string; undo?: () => Promise<T> };
/** What saves changes, one at a time: on a map `useMapChanges`, elsewhere `useSaving`. */
export type Saver<T> = { run: (change: Saving<T>) => void; saving: boolean };

/** Saves changes at once, anywhere but on a map: a toast says what changed, with Undo. */
export function useSaving(): Saver<unknown> & { error: unknown } {
  const toast = useToast();
  const act = useAction((save: () => Promise<unknown>) => save());
  const run = ({ save, message, undo }: Saving<unknown>) =>
    act.mutate(save, {
      onSuccess: () => toast({ message, action: undo && { label: "Undo", onClick: () => run({ save: undo, message: "Undone." }) } }),
    });
  return { run, saving: act.isPending, error: act.error };
}

/** A picture as the API takes it. */
export function pictureForm(file: Blob): FormData {
  const form = new FormData();
  form.append("file", file, file instanceof File ? file.name : "picture.webp");
  return form;
}

/**
 * The picture as it is now, its largest copy, kept in the browser so Undo can put it back
 * once its files are gone; null when there is none, or it can't be had.
 */
export async function keptPicture(picture: string | null): Promise<Blob | null> {
  if (!picture) return null;
  try {
    const got = await fetch(`${picture}/1200.webp`);
    return got.ok ? await got.blob() : null;
  } catch {
    return null;
  }
}

/** Add a picture, choose another, or remove it: each saved at once, with Undo. */
export function PictureField<T>({
  name,
  picture,
  changes,
  upload,
  remove,
}: {
  /** Whose picture it is. */
  name: string;
  picture: string | null;
  changes: Saver<T>;
  upload: (file: Blob) => Promise<T>;
  remove: () => Promise<T>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [tooBig, setTooBig] = useState(false);
  const [busy, setBusy] = useState(false);

  /** Put the picture it had back: the copy kept, or none. */
  const back = (was: Blob | null) => () => (was ? upload(was) : remove());

  const choose = async (file: File) => {
    setBusy(true);
    const was = await keptPicture(picture);
    setBusy(false);
    changes.run({
      save: () => upload(file),
      message: picture ? `Changed the picture of ${name}.` : `Added a picture to ${name}.`,
      // A picture that couldn't be kept can't be put back.
      undo: was || !picture ? back(was) : undefined,
    });
  };
  const takeAway = async () => {
    setBusy(true);
    const was = await keptPicture(picture);
    setBusy(false);
    changes.run({ save: remove, message: `Took the picture off ${name}.`, undo: was ? back(was) : undefined });
  };

  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="text-mist">Picture</span>
      {picture && <img src={`${picture}/600.webp`} alt={`The picture of ${name}`} className="h-auto max-h-48 w-fit max-w-full rounded-md border border-ash" />}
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
        <Button type="button" variant="secondary" className="min-h-11" disabled={changes.saving || busy} onClick={() => input.current?.click()}>
          <ToolIcon name={picture ? "swap" : "plus"} />
          {picture ? "Choose another picture" : "Add a picture"}
        </Button>
        {picture && (
          <Button type="button" variant="ghost" className="min-h-11" disabled={changes.saving || busy} onClick={() => void takeAway()}>
            <ToolIcon name="trash" />
            Remove the picture
          </Button>
        )}
      </span>
      {tooBig && <ErrorText error="That picture is over 10 MB. Try a smaller one." />}
    </div>
  );
}

/** A picture to look at: tapped, it is shown whole. Lower on a phone, where the words under it need room on a pin's card. */
export function TappedPicture({ name, picture, className = "" }: { name: string; picture: string; className?: string }) {
  const [whole, setWhole] = useState(false);
  return (
    <>
      <button type="button" className={`block cursor-zoom-in rounded-md ${className}`} aria-label={`Show the picture of ${name} full size`} onClick={() => setWhole(true)}>
        <img src={`${picture}/600.webp`} alt={`The picture of ${name}`} className="block h-auto max-h-36 w-full rounded-md object-contain sm:max-h-56" />
      </button>
      <Dialog title={name} open={whole} wide phoneFull onClose={() => setWhole(false)}>
        <img src={`${picture}/1200.webp`} alt={`The picture of ${name}`} className="mx-auto block h-auto max-w-full" />
      </Dialog>
    </>
  );
}
