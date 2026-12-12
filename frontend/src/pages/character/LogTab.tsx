import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { TimelineGame, TimelineKindKey } from "../../api/types";
import { Chip } from "../../components/Chip";
import { EmptyState } from "../../components/EmptyState";
import { LogList } from "../../components/LogList";
import { Button, Card, ErrorText, Loading, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { changeText, groupByGame, monthsBack, nextMonth } from "./timeline";

/**
 * Everything done to the character, newest first, back to its creation a page at a
 * time (#1358): under the games it went to, narrowed to kinds of change, with a
 * trait's or XP's before and after. The kinds and where it jumped to live in the
 * address, so a link to it can be shared.
 */
export function CharacterLogTab({ characterId }: { characterId: string }) {
  const dates = useDates();
  const [params, setParams] = useSearchParams();
  const kinds = params.getAll("kind") as TimelineKindKey[];
  const game = params.get("game");
  const month = params.get("month");
  // A month starts on the viewer's own clock; the jump shows what came before its end.
  const until = month ? dates.fromInput(`${nextMonth(month)}-01T00:00`).toISOString() : undefined;
  const log = useInfiniteQuery({
    queryKey: ["character-timeline", characterId, kinds, game, until],
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/characters/{character_id}/timeline", {
          params: { path: { character_id: characterId }, query: { kind: kinds, game: game ?? undefined, until, before: pageParam } },
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
  });
  const jumpId = useId();

  if (log.isPending) return <Loading />;
  if (log.error) return <ErrorText error={log.error} />;
  const [first] = log.data.pages;
  const entries = log.data.pages.flatMap((page) => page.entries);
  const games = first?.games ?? [];
  const groups = groupByGame(entries, games);
  const jumped = !!game || !!month;

  if (!entries.length && !kinds.length && !jumped)
    return (
      <Card title="Log">
        <EmptyState title="Nothing has happened yet.">Everything done to the character shows here as it happens, newest first.</EmptyState>
      </Card>
    );

  const change = (edit: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(params);
    edit(next);
    setParams(next, { replace: true });
  };
  const choose = (kind: TimelineKindKey | null) =>
    change((next) => {
      next.delete("kind");
      if (kind === null) return;
      for (const k of kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind]) next.append("kind", k);
    });
  const jump = (to: string) =>
    change((next) => {
      next.delete("game");
      next.delete("month");
      const [what, value] = to.split(":");
      if ((what === "game" || what === "month") && value) next.set(what, value);
    });
  const months = first ? monthsBack(dates.toInput(new Date()).slice(0, 7), dates.toInput(first.created_at).slice(0, 7)) : [];

  return (
    <Card title="Log">
      <div className="mb-4 flex flex-col gap-3">
        <div role="group" aria-label="Kinds of change" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          <Chip label="Everything" pressed={!kinds.length} onClick={() => choose(null)} />
          {first?.kinds.map((k) => (
            <Chip key={k.key} label={k.label} pressed={kinds.includes(k.key)} onClick={() => choose(k.key)} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor={jumpId} className="text-mist">
            Jump to
          </label>
          <Select id={jumpId} className="w-auto max-w-full" value={game ? `game:${game}` : month ? `month:${month}` : ""} onChange={(e) => jump(e.target.value)}>
            <option value="">The newest</option>
            {games.length > 0 && (
              <optgroup label="Games">
                {games.map((g) => (
                  <option key={g.id} value={`game:${g.id}`}>
                    {gameName(g, dates.date)}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Months">
              {months.map((m) => (
                <option key={m} value={`month:${m}`}>
                  {dates.month(dates.fromInput(`${m}-01T12:00`))}
                </option>
              ))}
            </optgroup>
          </Select>
        </div>
      </div>
      {entries.length ? (
        <div className="flex flex-col gap-5">
          {groups.map((group) => (
            <GameGroup key={`${group.game?.id ?? "first"}-${group.entries[0]?.id}`} game={group.game} headed={games.length > 0}>
              <LogList entries={group.entries} aside={(e) => e.change && changeText(e.change)} />
            </GameGroup>
          ))}
        </div>
      ) : (
        <EmptyState title="Nothing to show.">{jumped ? "Nothing of these kinds by then." : "Nothing of these kinds yet."} Choose other kinds, or Everything.</EmptyState>
      )}
      {log.hasNextPage && (
        <Button type="button" variant="secondary" className="mt-3" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
          {log.isFetchingNextPage ? "Loading…" : "Show older"}
        </Button>
      )}
    </Card>
  );
}

/** A game, as the jump list and its heading name it: "14 Nov 2026 · Lords of the Night". */
function gameName(game: TimelineGame, date: (at: string) => string): string {
  return `${date(game.starts_at)} · ${game.troupe_name}`;
}

/**
 * The changes after a game, under its date and troupe; those before the first under
 * "Before its first game". With no games to head them, the changes alone.
 */
function GameGroup({ game, headed, children }: { game: TimelineGame | null; headed: boolean; children: ReactNode }) {
  const dates = useDates();
  const headingId = useId();
  if (!headed) return <>{children}</>;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="border-b border-ash pb-1 text-sm font-medium text-parchment">
        {game ? (
          <>
            Game on {gameName(game, dates.date)}
            {game.venue && <span className="font-normal text-mist"> · at {game.venue}</span>}
          </>
        ) : (
          "Before its first game"
        )}
      </h3>
      {children}
    </section>
  );
}
