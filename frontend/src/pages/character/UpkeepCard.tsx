import { useEffect, useState, type ReactNode } from "react";
import type { UpkeepIn, UpkeepOut } from "../../api/types";
import { RadioList } from "../../components/RadioList";
import { Card, ErrorText, Input } from "../../components/ui";
import { actionsText } from "./upkeep";

type Paid = UpkeepOut["paid"];

/**
 * Flaws that ask for a downtime action each cycle (#1375): Humble Gardener, Spell
 * Components. Each is paid from the allowance, done by another character where the
 * flaw allows it, or left unpaid, with what follows. A choice saves at once, as it
 * changes the actions left.
 */
export function UpkeepCard({ lines, busy, error, onChange }: { lines: UpkeepOut[]; busy: boolean; error: unknown; onChange: (change: UpkeepIn) => void }) {
  return (
    <Card title="Upkeep">
      <p className="mb-2 text-sm text-mist">{lines.length === 1 ? "A flaw of this character's asks" : "Flaws of this character's ask"} for a downtime action each cycle.</p>
      <div className="flex flex-col gap-4">
        {lines.map((u) => (
          <UpkeepLine key={u.flaw} line={u} busy={busy} onChange={onChange} />
        ))}
      </div>
      <ErrorText error={error} />
    </Card>
  );
}

function UpkeepLine({ line, busy, onChange }: { line: UpkeepOut; busy: boolean; onChange: (change: UpkeepIn) => void }) {
  // Another character doing it waits for their name before it is saved.
  const [mode, setMode] = useState<Paid>(line.paid);
  const [delegate, setDelegate] = useState(line.delegate ?? "");
  useEffect(() => {
    setMode(line.paid);
    setDelegate(line.delegate ?? "");
  }, [line.paid, line.delegate]);

  const choose = (paid: Paid) => {
    setMode(paid);
    if (paid !== "delegated") onChange({ flaw: line.flaw, paid, delegate: "" });
    else if (delegate.trim()) onChange({ flaw: line.flaw, paid, delegate: delegate.trim() });
  };
  const named = () => {
    const name = delegate.trim();
    if (mode === "delegated" && name && (line.paid !== "delegated" || name !== line.delegate)) onChange({ flaw: line.flaw, paid: "delegated", delegate: name });
  };

  const options: { value: Paid; label: string; hint?: string; children?: ReactNode }[] = [{ value: "self", label: `Pay it: ${actionsText(line)}` }];
  if (line.delegable)
    options.push({
      value: "delegated",
      label: "Another character does it for them",
      children: mode === "delegated" && (
        <Input
          aria-label={`Who does ${line.name}'s upkeep`}
          placeholder="Who does it"
          maxLength={100}
          value={delegate}
          onChange={(e) => setDelegate(e.target.value)}
          onBlur={named}
          onKeyDown={(e) => e.key === "Enter" && named()}
          className="mt-1"
        />
      ),
    });
  options.push({ value: "no", label: "Leave it unpaid", hint: `${line.unpaid_text}.` });

  return (
    <div>
      <RadioList
        label={
          <>
            <span className="text-parchment">{line.name}</span>
            {line.page && <span className="text-xs text-mist"> ({line.page})</span>}
          </>
        }
        value={mode}
        options={options}
        onChange={choose}
        disabled={busy}
      />
      {line.waived && <p className="mt-1 text-xs text-gold">The storytellers waived it this cycle: nothing follows from leaving it unpaid.</p>}
    </div>
  );
}
