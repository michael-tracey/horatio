import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import { useCatalogue } from "../../catalogue";
import { atGameCrumbs, Breadcrumb } from "../../components/Breadcrumb";
import { useClanName } from "../../components/ClanNames";
import { Button, Card, ErrorText, Field, Loading, PageTitle, Textarea } from "../../components/ui";
import type { components } from "../../api/schema";
import { useAction, useLeaveWarning } from "../../hooks";
import { NeverLoaded } from "../../loaded";
import { useTitle } from "../../title";
import { isIn, linesOf, problemOf, requestOf, UNCHANGED, wholeOf, type Changes, type Reviewed } from "./drafts";
import { Long, PastedNpcCard } from "./PastedNpcCard";
import { readPaste } from "./paste";
import { NPCS_MAX, type Book, type LeftOut, type ReadNpc, type Reading } from "./reader";

type Made = components["schemas"]["PastedMadeOut"];

/** Paste stat blocks to make the troupe's Stock NPCs (#1693), from its list of NPCs. */
export function PasteNpcsPage({ troupeId }: { troupeId: string }) {
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageTitle>Paste stat blocks</PageTitle>
      <PasteNpcs
        troupeId={troupeId}
        back={
          <Link to={`/troupes/${troupeId}/npcs`} className="underline hover:text-parchment">
            Back to the NPCs
          </Link>
        }
      />
    </div>
  );
}

/** The same in a scene, for Quick NPCs pinned there. */
export function PasteQuickNpcsPage() {
  const { troupeId = "", sceneId = "" } = useParams();
  useTitle("Paste stat blocks");
  const scene = useQuery({
    queryKey: ["scene", sceneId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/scenes/{scene_id}", { params: { path: { troupe_id: troupeId, scene_id: sceneId } } })),
  });
  const to = `/play/troupes/${troupeId}/scenes/${sceneId}`;
  return (
    <div className="min-h-screen bg-night pb-safe-16 text-parchment">
      <header className="play-header">
        <div className="mx-auto max-w-3xl px-4 py-1">
          <Breadcrumb crumbs={[...atGameCrumbs(troupeId, undefined), { label: "Scenes", to: `/play/troupes/${troupeId}/scenes` }, { label: scene.data?.name ?? "Scene", to }]} />
        </div>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pt-3">
        <h1 className="text-xl text-gold">Paste stat blocks</h1>
        <PasteNpcs
          troupeId={troupeId}
          sceneId={sceneId}
          back={
            <Link to={to} className="underline hover:text-parchment">
              Back to the scene
            </Link>
          }
        />
      </main>
    </div>
  );
}

const LEFT_OUT: Record<LeftOut["what"], string> = {
  title: "A title, not an NPC",
  tactics: "The encounter sheet’s tactics",
  turns: "The encounter sheet’s turn order",
  text: "Not part of a stat block",
};

/** How long after a change the server is asked again what it makes. */
const WAIT_MS = 300;

function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** A paste as read, numbered so another of the same text is looked over afresh. */
type Read = Reading & { at: number; text: string };

/**
 * Paste stat blocks, look over what was understood of each, put it right, then make them
 * all at once. The text is read here (reader.ts); the server says what each would be, and
 * checks them again as it makes them. Nothing is saved until then.
 */
function PasteNpcs({ troupeId, sceneId, back }: { troupeId: string; sceneId?: string; back: React.ReactNode }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const [text, setText] = useState("");
  const [read, setRead] = useState<Read | null>(null);
  const [changes, setChanges] = useState<Record<number, Changes>>({});
  const [done, setDone] = useState<Made[] | null>(null);
  useLeaveWarning(!!text.trim() && !done, { inApp: true });

  const kinds = useQuery({
    queryKey: ["npc-kinds", troupeId],
    queryFn: () => unwrap(api.GET("/api/npc-kinds", { params: { query: { troupe_id: troupeId } } })),
    staleTime: Infinity,
  });
  const catalogue = useCatalogue("vampire", troupeId);
  const named = useClanName();
  const book = useMemo((): Book | null => {
    if (!kinds.data || !catalogue.data) return null;
    const names = (category: string) => catalogue.data.traits.filter((t) => t.category === category).map((t) => t.name);
    const rated = new Map(catalogue.data.categories.map((c) => [c.key, c.rated]));
    return {
      kinds: kinds.data,
      skills: names("skills"),
      disciplines: names("disciplines"),
      clans: names("clan").flatMap((n) => [...new Set([n, named(n)])]),
      elders: names("elder_disciplines"),
      traits: catalogue.data.traits.map((t) => ({ category: t.category, name: t.name, shown: named(t.name), rated: !!rated.get(t.category), fixed: t.fixed_rating ?? null })),
      categories: catalogue.data.categories.map((c) => ({ key: c.key, name: c.name, specializes: c.specializes ? { category: c.specializes.category ?? "", name: c.specializes.name ?? "" } : null })),
    };
  }, [kinds.data, catalogue.data, named]);

  const npcs = read?.npcs ?? [];
  const of = (npc: ReadNpc) => changes[npc.id] ?? UNCHANGED;
  // What an update leaves unsaid comes from the NPC there, which the first answer brings.
  const [here, setHere] = useState<Record<number, Reviewed["same_name"]>>({});
  const requests = JSON.stringify(npcs.map((n) => requestOf(n, of(n), here[n.id])));
  const asked = useSettled(requests, WAIT_MS);
  const review = useQuery({
    queryKey: ["pasted-npcs", troupeId, sceneId ?? "", read?.at ?? 0, asked],
    queryFn: () => unwrap(api.POST("/api/troupes/{troupe_id}/npcs/pasted/review", { ...path, body: { npcs: JSON.parse(asked), scene_id: sceneId } })),
    enabled: npcs.length > 0 && !done && asked === requests,
    placeholderData: (previous, query) => (query?.queryKey[3] === read?.at ? previous : undefined),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const answer = review.data?.npcs;
  const reviewed = (npc: ReadNpc) => answer?.[npcs.indexOf(npc)];
  useEffect(() => {
    if (answer) setHere(Object.fromEntries(npcs.map((n, i) => [n.id, answer[i]?.same_name ?? []])));
    // Only a new answer says anything new of who is there.
  }, [answer]);

  const making = npcs.filter((n) => isIn(of(n)));
  const waiting = making.filter((n) => problemOf(n, of(n), reviewed(n)));
  const settled = asked === requests && !review.isFetching && !!answer;
  const make = useAction(
    async () => {
      const body = making.map((n) => ({ ...requestOf(n, of(n), here[n.id]), ...linesOf(n, of(n), reviewed(n)!.source!, named) }));
      return unwrap(api.POST("/api/troupes/{troupe_id}/npcs/pasted", { ...path, body: { npcs: body, scene_id: sceneId } }));
    },
    [sceneId ? ["scene", sceneId] : ["roster", troupeId]],
  );
  const start = () => {
    if (!book) return;
    make.reset();
    setChanges({});
    setHere({});
    setRead({ ...readPaste(text, book), at: (read?.at ?? 0) + 1, text });
  };
  const startAgain = () => {
    setText("");
    setRead(null);
    setChanges({});
    setDone(null);
    make.reset();
  };

  if (done) return <Done made={done} troupeId={troupeId} scene={!!sceneId} back={back} onMore={startAgain} />;
  const what = sceneId && !making.some((n) => n.sheeted) ? "Quick NPC" : "NPC";
  const failed = [kinds, catalogue].find((q) => q.error && !q.data);
  const count = (n: number) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const changed = !!read && read.text !== text;
  const twice = (npc: ReadNpc) => {
    const name = (n: ReadNpc) => wholeOf(n, of(n)).name.trim().toLowerCase();
    return making.some((n) => n !== npc && name(n) === name(npc));
  };
  return (
    <>
      <Card>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            start();
          }}
        >
          <p className="text-sm text-mist">
            Paste one stat block or several, copied from Horatio or typed by hand, up to {NPCS_MAX} at once.{" "}
            {sceneId ? "Each becomes a Quick NPC in the scene, or one of the troupe’s NPCs if it has a full sheet." : "Each becomes one of the troupe’s NPCs, Stock or sheeted."} You look over what Horatio understood, and nothing is made until you say.
          </p>
          <Field label="Stat blocks" hint="A name and what it is on the first line, then its health, Blood, skills, disciplines and attacks. Leave a blank line between two.">
            <Textarea
              rows={read ? 6 : 12}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={"Pier Rats × 2 (Stock 4 Vampire)\nHealth 6, Blood 10 (1/round)\nSpecialisations: Potence, Brawl"}
            />
          </Field>
          {failed && <NeverLoaded query={failed} />}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant={read && !changed ? "secondary" : "primary"} disabled={!text.trim() || !book}>
              {read ? "Read it again" : "Read it"}
            </Button>
            {changed && <p className="text-xs text-gold">The text has changed. Reading it again loses what you put right below.</p>}
          </div>
          <p className="text-xs text-mist">{back}</p>
        </form>
      </Card>
      {read?.refused && <ErrorText error={read.refused} />}
      {read && !read.refused && read.npcs.length === 0 && (
        <p role="status" className="rounded-md border border-gold/40 bg-gold/10 px-3 py-2 text-sm">
          Horatio found no stat block in that. A block starts with a name and what it is, such as “Pier Rats × 2 (Stock 4 Vampire)”.
        </p>
      )}
      {read && !!read.leftOut.length && <Left out={read.leftOut} />}
      {read && read.npcs.length > 0 && (
        <Card title="What Horatio understood">
          <div className="flex flex-col gap-4" aria-busy={!settled && npcs.length > 0}>
            <ul className="flex flex-col gap-4" aria-label="NPCs to make">
              {read.npcs.map((n) => (
                <PastedNpcCard key={`${read.at}-${n.id}`} npc={n} changes={of(n)} review={reviewed(n)} book={book!} twice={twice(n)} inScene={!!sceneId} onChange={(c) => setChanges((all) => ({ ...all, [n.id]: c }))} />
              ))}
            </ul>
            {npcs.length > 0 && (
              <div className="flex flex-col gap-2 border-t border-ash pt-4">
                {review.error ? <NeverLoaded query={review} /> : !answer && <Loading compact label="Looking them over…" />}
                {answer && waiting.length > 0 && <p className="text-sm text-blood-bright">Put right first: {waiting.map((n) => wholeOf(n, of(n)).name.trim() || "Unnamed").join(", ")}.</p>}
                <ErrorText error={make.error} />
                <Button
                  className="self-start"
                  disabled={make.isPending || !settled || !!review.error || !making.length || waiting.length > 0}
                  onClick={() =>
                    make.mutate(undefined, {
                      onSuccess: (result) => {
                        setDone(result.npcs);
                        window.scrollTo({ top: 0 });
                      },
                      // Someone may have made one of the same name since.
                      onError: () => void review.refetch(),
                    })
                  }
                >
                  {make.isPending ? "Making them…" : making.some((n) => typeof of(n).clash === "object") ? `Make or update ${count(making.length)}` : `Make ${count(making.length)}`}
                </Button>
              </div>
            )}
          </div>
        </Card>
      )}
    </>
  );
}

function Left({ out }: { out: LeftOut[] }) {
  return (
    <Card title="Left out">
      <p className="mb-2 text-sm text-mist">This is no NPC’s, so it is kept nowhere. Copy what you want elsewhere.</p>
      <ul aria-label="Left out" className="flex flex-col divide-y divide-ash text-sm">
        {out.map((l, i) => (
          <li key={i} className="flex flex-col gap-1 py-2">
            <span className="text-xs text-mist">{LEFT_OUT[l.what]}</span>
            <Long text={l.text} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function doneText(made: Made[]): string {
  const n = (result: Made["result"]) => made.filter((m) => m.result === result).length;
  const [fresh, updated] = [n("made"), n("updated")];
  return [fresh && `Made ${fresh} NPC${fresh === 1 ? "" : "s"}`, updated && `${fresh ? "updated" : "Updated"} ${updated}`].filter(Boolean).join(", ");
}

function Done({ made, troupeId, scene, back, onMore }: { made: Made[]; troupeId: string; scene: boolean; back: React.ReactNode; onMore: () => void }) {
  return (
    <Card title={scene ? "In the scene" : "Made"}>
      <div className="flex flex-col gap-3 text-sm">
        <p role="status">{doneText(made)}.</p>
        <ul className="divide-y divide-ash">
          {made.map((m) => (
            <li key={m.character_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <Link to={m.sheeted ? `/characters/${m.character_id}` : `/troupes/${troupeId}/npcs/${m.character_id}`} className="min-w-0 break-words text-parchment underline hover:text-gold">
                {m.name}
              </Link>
              <span className="text-xs text-mist">{m.result === "made" ? "Made" : "Updated"}</span>
            </li>
          ))}
        </ul>
        <Button variant="secondary" className="self-start" onClick={onMore}>
          Paste more
        </Button>
        <p className="text-xs text-mist">{back}</p>
      </div>
    </Card>
  );
}
