import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "../../components/ui";
import { bookGuidance, emptyDraft, guidanceText, requirementLabel, requirementStarted, soFarText, type Option, type OptionDraft } from "./quests";
import { RequirementFields } from "./RequirementBuilder";

type Adding = {
  added: Option[][];
  setAdded: (added: Option[][]) => void;
  drafts: OptionDraft[];
  setDrafts: (drafts: OptionDraft[]) => void;
  // The quest was to be built without the requirement being filled in.
  unadded: boolean;
  addButton: RefObject<HTMLButtonElement | null>;
  // Whether one is filled in and not added: said beside it, so the quest waits.
  mustWait: () => boolean;
};

/** The requirements staff add to a quest while building it, and the one being filled in. */
export function useNewRequirements(): Adding {
  const [added, setAdded] = useState<Option[][]>([]);
  const [drafts, setDrafts] = useState<OptionDraft[]>([emptyDraft()]);
  const [unadded, setUnadded] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  return {
    added,
    setAdded,
    drafts,
    setDrafts: (next) => {
      setDrafts(next);
      setUnadded(false);
    },
    unadded,
    addButton,
    mustWait: () => {
      if (!requirementStarted(drafts)) return false;
      setUnadded(true);
      addButton.current?.focus();
      return true;
    },
  };
}

/**
 * A new quest's requirements, in the form that builds it: those added, each with Remove,
 * how many there are beside the book's guide, and the fields for another. A location quest
 * has its suggestions above them (`children`), and counts those picked (`picked`).
 */
export function NewRequirements({
  adding: { added, setAdded, drafts, setDrafts, unadded, addButton },
  type,
  picked,
  notes,
  children,
}: {
  adding: Adding;
  // The quest's category and difficulty, once known.
  type: { category: string; difficulty: number } | null;
  picked?: number;
  notes?: string[];
  children?: ReactNode;
}) {
  const soFar = useRef<HTMLParagraphElement>(null);
  return (
    <>
      <fieldset aria-label="Requirements" className="flex flex-col gap-1 text-sm">
        <legend className="mb-1 font-sans text-xs tracking-wide text-mist uppercase">Requirements</legend>
        {children}
        {added.length > 0 && (
          <ul aria-label="Requirements you added" className="flex flex-col gap-1">
            {added.map((options, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words">
                  {requirementLabel(options)}
                  {/* Told apart from the suggestions, where there are any. */}
                  {picked !== undefined && <span className="text-mist"> (added)</span>}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={`Remove ${requirementLabel(options)}`}
                  onClick={() => {
                    setAdded(added.filter((_, j) => j !== i));
                    // Its button goes with it.
                    soFar.current?.focus();
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        {notes?.map((n) => (
          <p key={n} className="text-gold">
            {n}
          </p>
        ))}
        <p ref={soFar} tabIndex={-1} role="status" className="text-mist">
          {type && `${guidanceText(bookGuidance(type.category, type.difficulty))} ${soFarText((picked ?? 0) + added.length)}`}
        </p>
      </fieldset>
      <RequirementFields
        drafts={drafts}
        onChange={setDrafts}
        onAdd={(options) => setAdded([...added, options])}
        unadded={unadded ? "This requirement isn't on the quest yet. Add it, or clear it, then build the quest." : null}
        addRef={addButton}
      />
    </>
  );
}
