import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, unwrap } from "../../api/client";
import type { MapMemberOut, MapOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { Button, ErrorText, Loading, Select } from "../../components/ui";
import type { SearchParamsChange } from "../../useSearchParamsUpdate";
import { roleLabel } from "../troupe/roles";

/*
 * Staff see the map as one of the troupe's players sees it (#1625), to check it before a
 * game. The server builds that player's answer by the rule it builds their own by
 * (horatio.maps.as_player): nothing is hidden here. The page's address says whose it is
 * (`?as=<user id>`), so Back and a reload keep to it.
 */

const andList = (names: string[]) => new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);

/** What a preview gives nobody to do: the player's flags say what the player may change, and looking changes nothing. */
export const lookOnly = (map: MapOut): MapOut => ({
  ...map,
  can_edit: false,
  editing: [],
  placeable: [],
  pins: map.pins.map((p) => ({ ...p, movable: false })),
});

/**
 * The map as the member sees it. Under a key of its own, never staff's `["map", …]`, so
 * neither is shown for the other nor put in its place by a change; and kept no longer than
 * it is on the screen, so each look is a fresh one.
 */
export function useMapAsPlayer(mapId: string | undefined, userId: string | null) {
  return useQuery({
    queryKey: ["map-as-player", mapId, userId],
    queryFn: () => unwrap(api.GET("/api/maps/{map_id}/as/{user_id}", { params: { path: { map_id: mapId!, user_id: userId! } } })),
    enabled: !!mapId && !!userId,
    select: lookOnly,
    staleTime: 0,
    gcTime: 0,
  });
}

function useMapMembers(troupeId: string) {
  return useQuery({
    queryKey: ["map-members", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/maps/members", { params: { path: { troupe_id: troupeId } } })),
  });
}

/** Starts the look at `userId`'s map, or ends it (null). What the address asked staff to do on their own map goes. */
export const asPlayer =
  (userId: string | null): SearchParamsChange =>
  (now) => {
    if (userId) now.set("as", userId);
    else now.delete("as");
    for (const asked of ["place", "territory", "draw"]) now.delete(asked);
    return now;
  };

/** Beside Edit the map: choose whose view to take. */
export function SeeAsPlayer({ troupeId, onSee }: { troupeId: string; onSee: (userId: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" className="min-h-11" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        See it as a player
      </Button>
      <Dialog title="See the map as a player" open={open} onClose={() => setOpen(false)}>
        <ChooseMember troupeId={troupeId} onSee={onSee} />
      </Dialog>
    </>
  );
}

function ChooseMember({ troupeId, onSee }: { troupeId: string; onSee: (userId: string) => void }) {
  const id = useId();
  const members = useMapMembers(troupeId);
  // A character's id, or a member's with none at home: both lead to the member.
  const [picked, setPicked] = useState("");
  if (members.isPending) return <Loading />;
  if (members.error) return <ErrorText error={members.error} />;
  const home = members.data
    .flatMap((m) => m.characters.filter((c) => c.home).map((c) => ({ id: c.id, name: c.name, member: m })))
    .sort((a, b) => a.name.localeCompare(b.name));
  const without = members.data.filter((m) => !m.characters.some((c) => c.home));
  const member = home.find((c) => c.id === picked)?.member ?? without.find((m) => m.user_id === picked);
  return (
    <form
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (member) onSee(member.user_id);
      }}
    >
      <label htmlFor={id} className="text-mist">
        Character, or a member with none
      </label>
      <Select id={id} className="min-h-11" required value={picked} onChange={(e) => setPicked(e.target.value)}>
        <option value="">Choose one</option>
        {home.length > 0 && (
          <optgroup label="Characters at home here">
            {home.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.member.name})
              </option>
            ))}
          </optgroup>
        )}
        {without.length > 0 && (
          <optgroup label="Members with no character at home here">
            {without.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {memberLabel(m)}
              </option>
            ))}
          </optgroup>
        )}
      </Select>
      <p className="text-mist">A player sees the map with all their characters at once, so choosing one shows you all that its player sees.</p>
      <div>
        <Button type="submit" className="min-h-11" disabled={!member}>
          See their map
        </Button>
      </div>
    </form>
  );
}

function memberLabel(m: MapMemberOut): string {
  const about = [m.role && roleLabel(m.role).toLowerCase(), m.characters.length > 0 && `visiting with ${andList(m.characters.map((c) => c.name))}`].filter(Boolean);
  return [`${m.name} (@${m.handle})`, ...about].join(", ");
}

/** Over the map while it is seen as a player sees it: whose view it is, and the way back. */
export function AsPlayerBar({ troupeId, userId, onBack }: { troupeId: string; userId: string; onBack: () => void }) {
  const members = useMapMembers(troupeId);
  const member = members.data?.find((m) => m.user_id === userId);
  const plays = member?.characters.map((c) => c.name) ?? [];
  return (
    <div role="status" aria-label="Whose map this is" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-gold bg-dusk px-3 py-1 text-sm text-parchment">
      <div className="min-w-48 flex-1 py-1">
        <p className="wrap-anywhere">
          The map as <strong className="text-gold">{member?.name ?? "a player"}</strong> sees it
          {plays.length > 0 && <>, with all their characters here: {andList(plays)}</>}
          {member && plays.length === 0 && ", with no character here"}.
        </p>
        <p className="text-mist">
          {member?.keeps_maps && "They keep the troupe's maps, so they really see everything: this is what a player in their place would. "}
          You can look, but not change anything.
        </p>
      </div>
      <Button variant="secondary" className="min-h-11" onClick={onBack}>
        Back to yours
      </Button>
    </div>
  );
}
