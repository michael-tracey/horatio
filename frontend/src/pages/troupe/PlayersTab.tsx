import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import { EmptyState } from "../../components/EmptyState";
import { AtHandle } from "../../components/PersonPicker";
import { Badge, Card, Empty, Input } from "../../components/ui";
import { useLoaded } from "../../loaded";
import { roleLabel } from "./roles";
import { searchPlayers, troupePlayers } from "./troupePlayers";

/**
 * The troupe's players, those with an active character here, home or visiting:
 * who they are, which characters they bring, and their staff role if they have
 * one. Searched by player or character name.
 */
export function PlayersTab({ troupeId }: { troupeId: string }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  // Shares the Roster tab's query.
  const roster = useQuery({ queryKey: ["roster", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", path)) });
  const staff = useQuery({ queryKey: ["staff", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/staff", path)) });
  const [query, setQuery] = useState("");
  const loaded = useLoaded(roster);
  if (loaded.instead) return loaded.instead;

  const everyone = troupePlayers(loaded.data);
  if (!everyone.length)
    return (
      <Card title="Players">
        <EmptyState title="No players have a character in this troupe yet.">
          A player shows here, with their characters, once one of them plays in this troupe: made home here, or visiting.
        </EmptyState>
      </Card>
    );
  const shown = searchPlayers(everyone, query);
  const roles = new Map((staff.data ?? []).map((m) => [m.user_id, m.role]));

  return (
    <Card title="Players">
      <Input
        type="search"
        aria-label="Search players"
        placeholder="Player or character name…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="mb-3 w-full"
      />
      <p className="mb-2 text-sm text-mist">
        {shown.length} of {everyone.length} players
      </p>
      {shown.length === 0 ? (
        <Empty>No players match.</Empty>
      ) : (
        <ul className="divide-y divide-ash">
          {shown.map((player) => {
            const role = roles.get(player.id);
            return (
              <li key={player.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <Link to={`/players/${player.id}`} className="font-medium hover:text-gold">
                  {player.name} {player.handle && <AtHandle handle={player.handle} />}
                </Link>
                {role && <Badge tone="gold">{roleLabel(role)}</Badge>}
                <ul className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                  {player.characters.map((c) => (
                    <li key={c.character_id} className="flex items-center gap-1.5">
                      <Link to={`/characters/${c.character_id}`} className="hover:text-gold">
                        {c.character_name}
                      </Link>
                      {c.home ? <Badge tone="gold">Home</Badge> : <Badge>Visiting</Badge>}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
