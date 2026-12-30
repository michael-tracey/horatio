import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { GameRequestOut, RequestsBoard } from "../../api/types";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorText,
  Field,
  Select,
  Textarea,
} from "../../components/ui";
import { useDates } from "../../dates";
import { isOpen, requestStatus, requestWhat } from "../../gameRequests";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";

/**
 * What players asked the storytellers at the troupe's latest games (#1371), oldest first:
 * the book's request form (MET: VTM p. 331). Any member of staff claims one and answers it;
 * the lead hands one on. A request still open when its game ends went unanswered.
 */
export function RequestsTab({ troupeId }: { troupeId: string }) {
  const dates = useDates();
  const board = useQuery({
    queryKey: ["troupe-requests", troupeId],
    queryFn: () =>
      unwrap(
        api.GET("/api/troupes/{troupe_id}/requests", {
          params: { path: { troupe_id: troupeId } },
        }),
      ),
    refetchInterval: 30_000,
  });
  const loaded = useLoaded(board);
  if (loaded.instead) return loaded.instead;
  const games = loaded.data.games;
  return (
    <Card title="Requests">
      <p className="mb-3 text-sm text-mist">
        What players at the game have asked the storytellers from their Play
        View, oldest first. Claim one so the others see it's yours, then answer
        it: the answer goes to the player and into their character's log. A
        request still open when the game ends goes unanswered.
      </p>
      {games.length === 0 ? (
        <Empty>No one has asked anything at a game yet.</Empty>
      ) : (
        <div className="flex flex-col gap-6">
          {games.map((g) => {
            const open = g.requests.filter(isOpen);
            const done = g.requests.filter((r) => !isOpen(r));
            return (
              <section
                key={g.game.id}
                aria-label={`Requests at ${dates.game(g.game.starts_at, g.game.ends_at)}`}
                className="flex flex-col gap-2"
              >
                <h3 className="font-semibold text-parchment">
                  {dates.game(g.game.starts_at, g.game.ends_at)}
                  {g.over && (
                    <span className="ml-2 text-sm font-normal text-mist">
                      Over
                    </span>
                  )}
                </h3>
                {open.length === 0 && !g.over && (
                  <p className="text-sm text-mist">Nothing waiting.</p>
                )}
                <ul className="flex flex-col divide-y divide-ash">
                  {[...open, ...done].map((r) => (
                    <RequestRow
                      key={r.id}
                      troupeId={troupeId}
                      request={r}
                      board={loaded.data}
                      time={dates.time(r.asked_at)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function RequestRow({
  troupeId,
  request: r,
  board,
  time,
}: {
  troupeId: string;
  request: GameRequestOut;
  board: RequestsBoard;
  time: string;
}) {
  const [answer, setAnswer] = useState("");
  const [to, setTo] = useState("");
  const path = { params: { path: { request_id: r.id } } };
  const claim = useAction(() =>
    unwrap(api.POST("/api/requests/{request_id}/claim", path)),
  );
  const hand = useAction((person: string) =>
    unwrap(
      api.POST("/api/requests/{request_id}/hand", {
        ...path,
        body: { to: person },
      }),
    ).then(() => setTo((now) => kept(now, person, ""))),
  );
  const close = useAction((words: string) =>
    unwrap(
      api.POST("/api/requests/{request_id}/close", {
        ...path,
        body: { answer: words },
      }),
    ),
  );
  const open = isOpen(r);
  // Whoever has it answers, as does anyone running the troupe; anyone, while no one has it.
  const answers =
    open &&
    (r.status === "waiting" || board.running || r.claimed_by?.id === board.me);
  const pending = claim.isPending || hand.isPending || close.isPending;
  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="text-parchment">{r.character_name}</span>{" "}
          <span className="text-mist">
            · {r.asked_by.display_name} · {time}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge>{requestWhat(r)}</Badge>
          <Badge
            tone={
              r.status === "waiting"
                ? "gold"
                : r.status === "unanswered"
                  ? "blood"
                  : "mist"
            }
          >
            {requestStatus(r)}
          </Badge>
        </span>
      </div>
      {r.text && <p className="text-parchment">“{r.text}”</p>}
      {r.handed_by && open && (
        <p className="text-xs text-mist">
          Handed on by {r.handed_by.display_name}.
        </p>
      )}
      {r.answer && (
        <p className="border-l-2 border-gold/60 pl-2 text-parchment">
          {r.answer}
        </p>
      )}
      {r.kind === "contacts" && open && board.running && (
        <p className="text-xs">
          <Link
            to={`/troupes/${troupeId}/influence-log`}
            className="text-parchment underline decoration-line underline-offset-4 hover:decoration-parchment"
          >
            Look it up in the influence log
          </Link>
        </p>
      )}
      {open && (
        <div className="flex flex-col gap-2">
          {r.status === "waiting" && (
            <div>
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => claim.mutate(undefined)}
              >
                Claim
              </Button>
            </div>
          )}
          {board.can_hand_on && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-48 flex-1">
                <Field label="Hand it to">
                  <Select value={to} onChange={(e) => setTo(e.target.value)}>
                    <option value="">Choose someone…</option>
                    {board.staff
                      .filter((s) => s.person.id !== r.claimed_by?.id)
                      .map((s) => (
                        <option key={s.person.id} value={s.person.id}>
                          {s.person.display_name}
                        </option>
                      ))}
                  </Select>
                </Field>
              </div>
              <Button
                variant="secondary"
                disabled={!to || pending}
                onClick={() => hand.mutate(to)}
              >
                Hand on
              </Button>
            </div>
          )}
          {answers && (
            <>
              <Field
                label="Answer"
                hint="The player reads it on their Play View, and it goes in their character's log."
              >
                <Textarea
                  rows={2}
                  maxLength={2000}
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={!answer.trim() || pending}
                  onClick={() => close.mutate(answer)}
                >
                  Answer
                </Button>
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={() => close.mutate("")}
                >
                  Close with no answer
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      <ErrorText error={claim.error ?? hand.error ?? close.error} />
    </li>
  );
}
