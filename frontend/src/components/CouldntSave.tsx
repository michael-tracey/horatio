/** In a self-saving form's status line, when its last save failed: press to try again. */
export function CouldntSave({ onRetry }: { onRetry: () => void }) {
  return (
    <span className="text-blood-bright">
      Couldn't save:{" "}
      <button type="button" className="underline hover:text-parchment" onClick={onRetry}>
        try again
      </button>
    </span>
  );
}
