import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { Card } from "../../components/ui";
import { useDates } from "../../dates";

/**
 * A player's notepad from the Play View's Pools tab (#1410), for the staff who see the
 * sheet: read here, never changed. Nothing shows while it is empty.
 */
export function NotepadCard({ characterId, name }: { characterId: string; name: string }) {
  const dates = useDates();
  const notepad = useQuery({
    queryKey: ["play-notepad", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/play/notepad", { params: { path: { character_id: characterId } } })),
    retry: false,
  });
  const read = notepad.data;
  if (!read?.text.trim()) return null;
  return (
    <Card dense title="Play View notepad">
      <p className="whitespace-pre-wrap break-words text-sm">{read.text}</p>
      <p className="mt-2 text-xs text-mist">
        {name}'s player keeps it on the Play View's Pools tab; only the troupe's storytellers read it.
        {read.saved_at && ` Last changed ${dates.dateTime(read.saved_at)}.`}
      </p>
    </Card>
  );
}
