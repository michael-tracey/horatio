import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, unwrap } from "../api/client";
import type { CheckInOffer } from "../api/types";
import { EmptyState } from "../components/EmptyState";
import { RadioList } from "../components/RadioList";
import { useToast } from "../components/Toast";
import { Button, Card, ErrorText, Field, Input, Loading, PageTitle } from "../components/ui";
import { useDates } from "../dates";
import { useAction } from "../hooks";
import { useLoaded } from "../loaded";
import { checkInPath, statusQuestion, tidyCode } from "./troupe/checkin";
import { WarningsNote } from "./troupe/ContentWarnings";
import { VenueLine } from "./troupe/Venue";

/**
 * Checking in at a game's door (issue #421): the page a door's QR code opens, or
 * where its code is typed. A signed-out person signs in first and comes back here.
 */
export function CheckInPage() {
  const { code = "" } = useParams();
  const offer = useQuery({
    queryKey: ["check-in", code],
    queryFn: () => unwrap(api.GET("/api/checkin/{code}", { params: { path: { code } } })),
    enabled: !!code,
    retry: false,
  });
  const loaded = useLoaded(offer);
  return (
    <div className="mx-auto flex max-w-lg flex-col gap-4">
      <PageTitle>Check in</PageTitle>
      {!code ? (
        <CodeForm />
      ) : offer.isPending ? (
        <Loading />
      ) : loaded.instead ? (
        <>
          {loaded.instead}
          <CodeForm />
        </>
      ) : (
        <Card>
          <CheckInForm offer={loaded.data} />
        </Card>
      )}
    </div>
  );
}

/** The door's code, typed. */
function CodeForm() {
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  return (
    <Card>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (tidyCode(typed)) navigate(checkInPath(tidyCode(typed)));
        }}
      >
        <Field label="Code from the door" hint="Six letters and numbers, such as ABC 234.">
          <Input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
            className="font-mono text-lg tracking-widest uppercase"
          />
        </Field>
        <Button type="submit" className="self-start" disabled={!tidyCode(typed)}>
          Go on
        </Button>
      </form>
    </Card>
  );
}

/**
 * Pick the character you're playing tonight and say whether it had a full day's
 * rest, then check in: the night starts on its Play View, which opens (unless its
 * troupe doesn't use the Play View, #673, when it says so here). Where the
 * troupe chooses the night's status at check-in (issue #441), pick the one source of
 * abiding status it carries too, fixed for the game.
 */
export function CheckInForm({ offer }: { offer: CheckInOffer }) {
  const dates = useDates();
  const navigate = useNavigate();
  const toast = useToast();
  const waiting = offer.characters.filter((c) => !c.checked_in);
  const [chosen, setChosen] = useState(waiting[0]?.id ?? "");
  const [rested, setRested] = useState(true);
  const [source, setSource] = useState("");
  const picked = offer.characters.find((c) => c.id === chosen);
  const question = picked ? statusQuestion(picked) : ({ kind: "none" } as const);
  // Whether the form is still on screen: it may be left while a check-in is under way (#1672).
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const ready = !!chosen && (question.kind !== "choose" || !!source);
  const go = useAction(async () => {
    const done = await unwrap(
      api.POST("/api/troupes/{troupe_id}/games/{game_id}/attendance", {
        params: { path: { troupe_id: offer.troupe_id, game_id: offer.game_id } },
        body: { character_id: chosen, rested, source: question.kind === "choose" ? source : null },
      }),
    );
    // The Play View opening is the answer: a toast would go with the page it was on.
    if (done.play_view && here.current) navigate(`/play/characters/${done.character_id}`);
    // With none to open, or another page gone to since, the page stays: say it here.
    else toast({ message: `${done.character_name} is checked in.` });
  });

  const heading = (
    <p className="text-sm">
      <span className="font-display text-gold">{offer.troupe_name}</span>
      <br />
      <time dateTime={offer.starts_at} className="text-mist">
        {dates.game(offer.starts_at, offer.ends_at)}
      </time>
    </p>
  );
  // Where it is, with an Elysium's prohibitions to read before going in (#1379).
  const venue = (
    <>
      {offer.venue && <VenueLine venue={offer.venue} />}
      {/* What tonight may hold, and whom to tell on stepping out of a scene (#1380). */}
      <WarningsNote warnings={offer.content_warnings} tell={offer.tell} />
    </>
  );
  if (offer.characters.length === 0)
    return (
      <div className="flex flex-col gap-3">
        {heading}
        {venue}
        <EmptyState title={`You have no character in ${offer.troupe_name}.`}>Ask the storytellers at the door to check you in.</EmptyState>
      </div>
    );

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) go.mutate(undefined);
      }}
    >
      {heading}
      {venue}
      <RadioList
        label="Who are you playing tonight?"
        labelClassName="mb-1 text-sm text-parchment"
        value={chosen}
        options={offer.characters.filter((c) => !c.checked_in).map((c) => ({ value: c.id, label: c.name }))}
        onChange={(id) => {
          setChosen(id);
          setSource("");
        }}
        className="gap-2"
      >
        {offer.characters
          .filter((c) => c.checked_in)
          .map((c) => (
            <p key={c.id} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-ash px-3 text-sm">
              <span>
                {c.name} <span className="text-mist">· checked in</span>
              </span>
              {c.play_view && (
                <Link to={`/play/characters/${c.id}`} className="text-gold underline">
                  Open the Play View
                </Link>
              )}
            </p>
          ))}
      </RadioList>
      {question.kind === "carries" && (
        <p className="text-sm">
          Abiding status tonight from <span className="text-gold">{question.source}</span>
          <span className="block text-xs text-mist">Your one source of abiding status, fixed for the game.</span>
        </p>
      )}
      {question.kind === "choose" && (
        <RadioList
          label="Which status do you carry tonight?"
          labelClassName="mb-1 text-sm text-parchment"
          hint="Your one source of abiding status (MET: VTM p. 311). It's fixed for the game: only the storytellers can change it. Innate status always applies."
          value={source}
          options={question.sources.map((s) => ({
            value: s.name,
            label: s.name,
            hint: s.status.length > 0 ? s.status.map((g) => (g.condition ? `${g.name} (${g.condition})` : g.name)).join(", ") : undefined,
          }))}
          onChange={setSource}
        />
      )}
      {waiting.length > 0 && (
        <>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={rested} onChange={(e) => setRested(e.target.checked)} />
            <span>
              A full day's rest since the last game
              <span className="block text-xs text-mist">
                Willpower starts full after one (MET: VtM core, p. 288). Untick this and it starts where the last game left it.
              </span>
            </span>
          </label>
          <Button type="submit" className="min-h-12 text-base" disabled={!ready || go.isPending}>
            Check in{chosen ? ` ${offer.characters.find((c) => c.id === chosen)?.name ?? ""}` : ""}
          </Button>
        </>
      )}
      <ErrorText error={go.error} />
    </form>
  );
}
