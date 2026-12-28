import { useState } from "react";
import { Button } from "../../components/ui";
import { putOnClipboard, type Copy } from "./copies";

/** Copy, formatted and plain together. `copy` makes both when it's pressed, from the page as it is then. */
export function CopyButton({ label, copy }: { label: string; copy: () => Copy }) {
  const [said, setSaid] = useState("");
  // Shown to copy by hand where the browser refuses.
  const [byHand, setByHand] = useState("");
  const press = async () => {
    const made = copy();
    try {
      await putOnClipboard(made);
      setByHand("");
      setSaid("Copied. Paste it into a document, or anywhere as plain text.");
    } catch {
      setByHand(made.plain);
      setSaid("Couldn't copy it here: select the words below and copy them.");
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button type="button" onClick={() => void press()}>
        {label}
      </Button>
      <span role="status" className="text-sm text-mist">
        {said}
      </span>
      {byHand && <pre className="max-h-64 w-full overflow-auto rounded-md border border-ash p-2 text-xs whitespace-pre-wrap select-all">{byHand}</pre>}
    </span>
  );
}
