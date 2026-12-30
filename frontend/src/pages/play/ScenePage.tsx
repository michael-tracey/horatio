import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { EquipmentItemOut, FightCardOut, FightOut, PlayConditionOut, PlayReference, QuickNpcIn, QuickNpcOut, RosterEntry, SceneOut, TestPool } from "../../api/types";
import { atGameCrumbs, Breadcrumb } from "../../components/Breadcrumb";
import { LinesVeilsNote } from "../../components/LinesVeils";
import { PutConditionButton } from "../../components/Conditions";
import { useClanName } from "../../components/ClanNames";
import { SectionLabel } from "../../components/Headings";
import { Button, Empty, ErrorText, Input, Loading } from "../../components/ui";
import { kept } from "../../draft";
import { usePreferences } from "../../hooks";
import { NotUsed } from "./NotUsed";
import { FlawNotes } from "./FlawNotes";
import { beastNotes, hurtsOn, remindersAt } from "./flaws";
import { LogEntries, ResetGame, SyncStatus, UNHURT } from "./PlayPage";
import { CarriedItems } from "./Equipment";
import { itemPools, stockPools } from "./carried";
import { EquipmentSwitches } from "./EquipmentSwitches";
import { equipmentModifiers } from "./equipped";
import { ModifiersPanel } from "./Modifiers";
import { attackGlance, bloodNote, defenceGlance, fightFirst, grouped, showing, topAttacks, total, trackersOf, type Modifier } from "./pools";
import { PowersList } from "./Powers";
import { asShown, switchesShown } from "./lifted";
import { formsOn, healthMost, onKeys } from "./powers";
import { FOCUSES, PoolRow } from "./ReferenceTabs";
import { byInitiative, findPins, loadOpen, loadSorted, quickName, saveOpen, saveSorted, stockRank, toggleOpen, unpin, type Rank, type Section } from "./scene";
import { QuickStock } from "./QuickStock";
import { FightBar, FightStrip } from "./Fight";
import { fightOrder, upNext, type CardChange } from "./fight";
import { withTicks } from "./fightTicks";
import { RenameScene, SCENE_REFRESH, useSceneChanges } from "./ScenesPage";
import { StockMembers } from "./StockMembers";
import { hasStockPowers, StockPowers } from "./StockPowers";
import { kindPools } from "./kindPools";
import { OwnNumbersNote, ownTracks } from "./ownNumbers";
import { attacksText } from "../troupe/stockNpcs";
import { incapacitated, latestUndoable, loadQueue, type Damage, type Shown } from "./tracker";
import { useModifiers } from "./useModifiers";
import { useFightTicks } from "./useFightTicks";
import { usePlay, type Play, type Sync } from "./usePlay";
import { useReference } from "./useReference";
import { useKeepAwake } from "./wakeLock";
import { PhoneIcon } from "./PlayIcons";
import { useOnline } from "../../offline/connection";
import { NeedsSignal, ScenesStrip } from "../../offline/KeepScenes";
import { MotifTags } from "../troupe/MotifTags";
import { abilities } from "../troupe/roles";
import { useCustodianOn } from "../../custodianAccess";
import { useTitle } from "../../title";
import { useLoaded } from "../../loaded";

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

/**
 * One of a troupe's scenes: several of its characters on a page, side by side,
 * for the staff running it. Each card is a character's Play View in small: Blood,
 * Willpower, health and Beast traits to tap, Undo and the game's log, and a way
 * into the full Play View. Taps go through the same code and endpoints as the full
 * one, so the two always agree. Who is pinned is kept on the server, so every
 * storyteller with the scene open sees the same characters (issue #231).
 */
export function ScenePage() {
  const { troupeId = "", sceneId = "" } = useParams();
  // With no signal, a kept scene opens and its cards take taps; its line-up waits for signal (#503).
  const online = useOnline();
  const prefs = usePreferences();
  // As the Play View's switch on this device says, or the settings; only on a phone or tablet.
  const awake = useKeepAwake(prefs.keep_awake).held;
  const client = useQueryClient();
  const sceneKey = ["scene", sceneId];
  const scene = useQuery({
    queryKey: sceneKey,
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/scenes/{scene_id}", { params: { path: { troupe_id: troupeId, scene_id: sceneId } } })),
    // Pins another storyteller makes show here, as their taps do on each card.
    refetchInterval: SCENE_REFRESH,
    refetchOnWindowFocus: true,
  });
  // It goes from the screen, with who is in it, once it is gone or no longer theirs (#1736).
  const { data: found, instead } = useLoaded(scene);
  // Unpinning shows at once, and the server's answer settles it. Pins go one at a
  // time, so two picked quickly stay in the order they were picked.
  const pinning = useMutation({
    scope: { id: `scene-${sceneId}` },
    mutationFn: ({ id, on }: { id: string; on: boolean }) => {
      const where = { params: { path: { troupe_id: troupeId, scene_id: sceneId, character_id: id } } };
      return unwrap(on ? api.PUT("/api/troupes/{troupe_id}/scenes/{scene_id}/characters/{character_id}", where) : api.DELETE("/api/troupes/{troupe_id}/scenes/{scene_id}/characters/{character_id}", where));
    },
    // A pin waits for the server, which says whether it is a Stock NPC, whose card is its own.
    onMutate: async ({ id, on }) => {
      if (on) return;
      await client.cancelQueries({ queryKey: sceneKey });
      client.setQueryData<SceneOut>(sceneKey, (now) => now && { ...now, characters: unpin(now.characters, id) });
    },
    onSuccess: (data) => client.setQueryData(sceneKey, data),
    onError: () => client.invalidateQueries({ queryKey: sceneKey }),
    onSettled: () => client.invalidateQueries({ queryKey: ["scenes", troupeId] }),
  });
  const changes = useSceneChanges(troupeId);
  const [renaming, setRenaming] = useState(false);
  // Turn order (issue #371): each card says its initiative, and the choice to sort by it stays on the device.
  const [sorted, setSorted] = useState(loadSorted);
  useEffect(() => saveSorted(sorted), [sorted]);
  const [ranks, setRanks] = useState<Record<string, Rank | undefined>>({});
  const ranked = useCallback(
    (id: string, rank: Rank | undefined) =>
      setRanks((now) => (now[id] === rank ? now : { ...now, [id]: rank })),
    [],
  );
  // What each card says of taps the server refused, to go on saying if the scene goes too.
  const [lost, setLost] = useState<Record<string, string | null>>({});
  const refusedTaps = useCallback((id: string, error: string | null) => setLost((now) => ((now[id] ?? null) === error ? now : { ...now, [id]: error })), []);

  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  useTitle([found?.name ?? "Scene", troupe.data?.name].filter(Boolean).join(" · "));
  // The same query as the troupe's Roster tab, for the search.
  const roster = useQuery({
    queryKey: ["roster", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", { params: { path: { troupe_id: troupeId } } })),
  });
  // Staff who manage the troupe's NPCs make Quick NPCs here (#1299), and find those
  // made in other scenes, which the roster leaves out.
  const custodianOn = useCustodianOn();
  const makesNpcs = troupe.data ? abilities(troupe.data.my_role, custodianOn).running : false;
  const quick = useQuery({
    queryKey: ["quick-npcs", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quick-npcs", { params: { path: { troupe_id: troupeId } } })),
    enabled: makesNpcs,
  });
  // In the same queue as the pins, so the new card lands after any picked before it.
  const making = useMutation({
    scope: { id: `scene-${sceneId}` },
    mutationFn: (body: QuickNpcIn) =>
      unwrap(api.POST("/api/troupes/{troupe_id}/scenes/{scene_id}/quick-npcs", { params: { path: { troupe_id: troupeId, scene_id: sceneId } }, body })),
    onSuccess: (data) => {
      client.setQueryData(sceneKey, data);
      void client.invalidateQueries({ queryKey: ["quick-npcs", troupeId] });
      void client.invalidateQueries({ queryKey: ["scenes", troupeId] });
    },
  });
  // The round tracker (#1369): the server keeps the fight, so every storyteller on the scene sees the same.
  const fightQueue = `scene-fight-${sceneId}`;
  const fightPath = { params: { path: { troupe_id: troupeId, scene_id: sceneId } } };
  const fighting = useMutation({
    scope: { id: fightQueue },
    mutationFn: (change: { start: string | null } | { next: "round" | "turn"; turn: number; round: number } | { end: true }) =>
      unwrap(
        "start" in change
          ? api.POST("/api/troupes/{troupe_id}/scenes/{scene_id}/fight", { ...fightPath, body: { started_by: change.start } })
          : "next" in change
            ? api.POST("/api/troupes/{troupe_id}/scenes/{scene_id}/fight/next", { ...fightPath, body: { turn: change.turn, round: change.round, to: change.next } })
            : api.DELETE("/api/troupes/{troupe_id}/scenes/{scene_id}/fight", fightPath),
      ),
    onSuccess: (data) => client.setQueryData(sceneKey, data),
    // Someone else moved it on first: show where it is now.
    onError: () => client.invalidateQueries({ queryKey: sceneKey }),
  });
  // A tick shows at once, over the server's fight, and outlasts a reload (#1597).
  const ticking = useFightTicks(troupeId, sceneId, scene.isFetchedAfterMount && scene.isSuccess, fightQueue);
  const pinned = found?.characters ?? [];
  const fight = found?.fight ? withTicks(found.fight, ticking.ticks) : null;
  // In a fight the cards go in the order they act this round.
  const shown = fight ? fightOrder(pinned, ranks, fight) : sorted ? byInitiative(pinned, ranks) : pinned;
  const fightCards = new Map((fight?.cards ?? []).map((c) => [c.character_id, c]));
  const next = fight ? upNext(shown, fight) : null;
  const stock = new Map((found?.stock ?? []).map((s) => [s.character_id, s]));
  const names = new Map<string, string>([
    ...(roster.data ?? []).map((c): [string, string] => [c.character_id, c.character_name]),
    ...(quick.data ?? []).map((q): [string, string] => [q.character_id, q.name]),
    ...(found?.stock ?? []).map((s): [string, string] => [s.character_id, s.name]),
  ]);
  const fightOf = (id: string): CardFight | undefined => {
    const card = fightCards.get(id);
    return fight && card
      ? {
          card,
          limits: fight.limits,
          surprise: fight.turn === 1 && fight.round === 0 && fight.started_by_id === id,
          next: next === id,
          online,
          waiting: ticking.ticks.filter((t) => t.character === id).length,
          onChange: (change) => ticking.tick(fight, id, change),
        }
      : undefined;
  };
  const list = `/play/troupes/${troupeId}/scenes`;
  // Full view comes back here.
  const back = `?troupe=${troupeId}&scene=${sceneId}`;

  return (
    <div className="min-h-screen bg-night pb-safe-16 text-parchment">
      <header className="play-header">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-1">
          <Breadcrumb crumbs={[...atGameCrumbs(troupeId, troupe.data?.name), { label: "Scenes", to: list }]} />
          {awake && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-ash px-2.5 py-0.5 text-xs whitespace-nowrap text-mist">
              <PhoneIcon on />
              Screen on
            </span>
          )}
        </div>
        <ScenesStrip troupeId={troupeId} />
      </header>
      <main className="mx-auto flex max-w-6xl flex-col gap-3 px-4 pt-3">
        {instead ? (
          scene.isPending && scene.fetchStatus === "paused" ? (
            <div role="status" className="py-8 text-center">
              <p>This scene isn't kept on this phone, so it needs a connection.</p>
              <Link to={list} className="text-sm text-gold underline hover:text-parchment">
                Back to the kept scenes
              </Link>
            </div>
          ) : scene.isPending ? (
            <Loading />
          ) : (
            <>
              {instead}
              {scene.data && <TapsLeft pinned={scene.data.characters} lost={lost} fightError={ticking.error} />}
              <Link to={list} className="text-sm text-mist underline hover:text-parchment">
                Back to the troupe's scenes
              </Link>
            </>
          )
        ) : (
          <>
            {renaming ? (
              <RenameScene
                name={found.name}
                pending={changes.rename.isPending}
                onSave={async (name) => {
                  await changes.rename.mutateAsync({ id: sceneId, name });
                  setRenaming(false);
                }}
                onCancel={() => setRenaming(false)}
                className="max-w-md"
              />
            ) : (
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h1 className="text-xl text-gold">{found.name}</h1>
                <span className="text-xs text-mist">{found.mine ? "Your scene" : `${found.created_by_name}'s scene`}</span>
                {found.can_change && online && (
                  <button type="button" className="text-xs text-mist underline hover:text-parchment" onClick={() => setRenaming(true)}>
                    Rename
                  </button>
                )}
              </div>
            )}
            <ErrorText error={changes.rename.error} />
            <MotifTags
              troupeId={troupeId}
              tags={found.tags ?? []}
              canTag={online}
              onSave={async (ids) => {
                const data = await unwrap(api.PUT("/api/troupes/{troupe_id}/scenes/{scene_id}/tags", { params: { path: { troupe_id: troupeId, scene_id: sceneId } }, body: { ids } }));
                client.setQueryData(sceneKey, data);
                await client.invalidateQueries({ queryKey: ["setting-tags", troupeId] });
              }}
            />
            {online ? (
              <AddToScene
                roster={roster.data}
                quick={quick.data}
                pinned={pinned}
                onPin={(id) => pinning.mutate({ id, on: true })}
                onMake={makesNpcs ? (body) => making.mutateAsync(body) : undefined}
                error={roster.error ?? pinning.error}
              />
            ) : (
              <div className="max-w-md text-sm">
                <p>Add to the scene</p>
                <NeedsSignal />
              </div>
            )}
            <FightBar
              fight={fight}
              pinned={pinned}
              names={names}
              online={online}
              pending={fighting.isPending}
              error={fighting.error ?? ticking.error}
              onStart={(start) => fighting.mutate({ start })}
              onNext={(to) => fight && fighting.mutate({ next: to, turn: fight.turn, round: fight.round })}
              onEnd={() => fighting.mutate({ end: true })}
            />
            {online && makesNpcs && (
              <Link to={`${list}/${sceneId}/paste`} className="self-start text-sm text-gold underline hover:text-parchment">
                Paste stat blocks to make Quick NPCs
              </Link>
            )}
            {pinned.length > 0 && online && makesNpcs && (
              <Link to={`${list}/${sceneId}/encounter-sheet`} className="self-start text-sm text-gold underline hover:text-parchment">
                Encounter sheet: turn order and stat blocks to copy or print
              </Link>
            )}
            {pinned.length > 1 && !fight && (
              <button
                type="button"
                aria-pressed={sorted}
                onClick={() => setSorted(!sorted)}
                className={cx(
                  "inline-flex min-h-10 items-center self-start rounded-full border px-3 text-sm",
                  sorted ? "border-gold/60 bg-gold/10 text-gold" : "border-line text-mist hover:text-parchment",
                )}
              >
                Sort by initiative
              </button>
            )}
            {pinned.length === 0 ? (
              <p className="py-8 text-center text-mist">Nobody is in the scene yet. Find a character above to put them here.</p>
            ) : (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="In the scene">
                {shown.map((id) => {
                  const remove = online ? () => pinning.mutate({ id, on: false }) : undefined;
                  const stocked = stock.get(id);
                  const inFight = fightOf(id);
                  return (
                    <li key={id} className={cx("min-w-0", inFight && !inFight.card.acts && "opacity-60")}>
                      {stocked ? <StockCard pin={stocked} sceneId={sceneId} back={back} onRemove={remove} onRank={ranked} onLost={refusedTaps} fight={inFight} /> : <SceneCard characterId={id} sceneId={sceneId} back={back} onRemove={remove} onRank={ranked} onLost={refusedTaps} fight={inFight} />}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="text-xs text-mist">
              The scene is kept for the troupe: the other staff running it see who is in it, and can open it themselves. To put everyone back for the next game, use{" "}
              <Link to={`/troupes/${troupeId}/at-game`} className="underline hover:text-parchment">
                At game
              </Link>
              , or reset one character on their card.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

/**
 * What is left to say of the taps once the scene is no longer theirs (#1736): each character's
 * that wait go on being sent, and any the server refuses are said to be lost, naming nobody.
 */
function TapsLeft({ pinned, lost, fightError }: { pinned: string[]; lost: Record<string, string | null>; fightError: unknown }) {
  // As the scene went: a character stays here once its taps are sent or refused, to say so.
  const [waiting] = useState(() => pinned.filter((id) => loadQueue(id).length > 0));
  const said = new Set(Object.entries(lost).flatMap(([id, error]) => (error && !waiting.includes(id) ? [error] : [])));
  return (
    <>
      {waiting.map((id) => (
        <CharacterTapsLeft key={id} characterId={id} />
      ))}
      {[...said].map((error) => (
        <ErrorText key={error} error={new Error(error)} />
      ))}
      <ErrorText error={fightError} />
    </>
  );
}

function CharacterTapsLeft({ characterId }: { characterId: string }) {
  const { sync } = usePlay(characterId);
  return (
    <div className="self-start">
      <SyncStatus sync={sync} />
    </div>
  );
}

/** A card's part in the fight, with what changes it (#1369). */
type CardFight = {
  card: FightCardOut;
  limits: FightOut["limits"];
  surprise: boolean;
  next: boolean;
  online: boolean;
  /** Its ticks not yet saved, which the card's status counts with its taps. */
  waiting: number;
  onChange: (change: CardChange) => void;
};

/** A card's taps and its fight's ticks as one status: Saved only once the server has them all. */
function withFight(sync: Sync, fight: CardFight | undefined): Sync {
  return fight?.waiting ? { ...sync, waiting: sync.waiting + fight.waiting } : sync;
}

/** One character the scene's search can pin. */
type Findable = { character_id: string; character_name: string; label: string; npc: boolean };

/**
 * A search over the troupe's characters, NPCs first, that pins the one picked; the
 * arrow keys move through the list and Enter picks. Staff who manage NPCs (`onMake`)
 * find the troupe's Quick NPCs too, and a name that matches no one offers to make one (#1299).
 * `roster` is undefined until it arrives.
 */
function AddToScene({
  roster,
  quick,
  pinned,
  onPin,
  onMake,
  error,
}: {
  roster: RosterEntry[] | undefined;
  quick: QuickNpcOut[] | undefined;
  pinned: string[];
  onPin: (id: string) => void;
  onMake?: (body: QuickNpcIn) => Promise<unknown>;
  error: unknown;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // The name a Quick NPC is being made under, while its form is open.
  const [making, setMaking] = useState<string | null>(null);
  const everyone: Findable[] = [
    ...(roster ?? []).map((c) => ({ character_id: c.character_id, character_name: c.character_name, label: c.kind === "npc" ? "NPC" : c.player_name, npc: c.kind === "npc" })),
    ...(onMake ? (quick ?? []) : []).filter((q) => q.status === "active").map((q) => ({ character_id: q.character_id, character_name: q.name, label: "Quick NPC", npc: true })),
  ];
  const found = findPins(
    everyone.filter((c) => !pinned.includes(c.character_id)),
    text,
  )
    .sort((a, b) => Number(b.npc) - Number(a.npc))
    .slice(0, 12);
  // Only for a name that matches no one, so the search reads as before while it finds someone.
  const offer = onMake && roster && found.length === 0 ? quickName(text, everyone) : null;
  const choices = found.length + (offer ? 1 : 0);
  const at = Math.min(active, Math.max(choices - 1, 0));
  const pick = (id: string) => {
    onPin(id);
    setText("");
    setActive(0);
  };
  const choose = (i: number) => {
    const one = found[i];
    if (one) pick(one.character_id);
    else if (offer) {
      setMaking(offer);
      setOpen(false);
    }
  };
  return (
    <div className="relative max-w-md">
      <label className="flex flex-col gap-1 text-sm">
        Add to the scene
        <Input
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls="scene-search-list"
          aria-activedescendant={open && choices > 0 ? `scene-search-${at}` : undefined}
          autoComplete="off"
          placeholder="Find an NPC or character by name"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          // Late enough that a click on the list lands first.
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && choices > 0) {
              e.preventDefault();
              choose(at);
            } else if (e.key === "ArrowDown" && choices > 0) {
              e.preventDefault();
              setOpen(true);
              setActive((at + 1) % choices);
            } else if (e.key === "ArrowUp" && choices > 0) {
              e.preventDefault();
              setActive((at - 1 + choices) % choices);
            } else if (e.key === "Escape") setOpen(false);
          }}
        />
      </label>
      {open && (
        <div onMouseDown={(e) => e.preventDefault()} className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-ash bg-dusk py-1 shadow-lg">
          <ul role="listbox" id="scene-search-list" aria-label="Characters">
            {found.map((c, i) => (
              <li
                key={c.character_id}
                id={`scene-search-${i}`}
                role="option"
                aria-selected={i === at}
                onClick={() => pick(c.character_id)}
                className={cx("flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-night", i === at && "bg-night")}
              >
                <span className="min-w-0 flex-1 truncate">{c.character_name}</span>
                <span className="shrink-0 text-xs text-mist">{c.label}</span>
              </li>
            ))}
            {offer && (
              <li
                id={`scene-search-${found.length}`}
                role="option"
                aria-selected={at === found.length}
                onClick={() => choose(found.length)}
                className={cx("cursor-pointer px-3 py-2 text-sm text-gold hover:bg-night", at === found.length && "bg-night")}
              >
                Make a Stock NPC called “{offer}”…
              </li>
            )}
          </ul>
          {!roster ? (
            !error && (
              <div className="px-3 py-2 text-sm">
                <Loading compact />
              </div>
            )
          ) : (
            choices === 0 && (
              <div className="px-3">
                <Empty>{roster.length === 0 ? "No characters in the troupe yet." : "Nobody else matches."}</Empty>
              </div>
            )
          )}
        </div>
      )}
      {making !== null && onMake && (
        <QuickStock
          key={making}
          name={making}
          onCancel={() => setMaking(null)}
          onAdd={async (body) => {
            await onMake(body);
            setMaking(null);
            setText((now) => kept(now, text, ""));
          }}
        />
      )}
      <ErrorText error={error} />
    </div>
  );
}

/** A small round button for one thumb. */
function Step({ label, onClick, disabled, tone = "plain", children }: { label: string; onClick: () => void; disabled?: boolean; tone?: "plain" | "blood"; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "grid h-10 min-w-10 place-items-center rounded-full border px-2 text-lg font-semibold transition-colors active:scale-95 tap-off",
        tone === "blood" ? "border-blood bg-blood text-parchment hover:bg-blood-bright" : "border-line bg-night text-parchment hover:border-mist",
      )}
    >
      {children}
    </button>
  );
}

/** One counter in a row: its name, small boxes filled to its value, and the buttons. */
function Counter({
  title,
  value,
  most,
  fill,
  spendIsUp,
  onChange,
}: {
  title: string;
  value: number;
  most: number;
  fill: string;
  /** Beast traits are gained rather than spent: "+" adds one. */
  spendIsUp?: boolean;
  onChange: (amount: number) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline justify-between text-sm">
          <span className="text-gold">{title}</span>
          <span className="font-display text-lg" aria-label={`${title}: ${value} of ${most}`}>
            {value}
            <span className="text-sm text-mist"> / {most}</span>
          </span>
        </p>
        <div className="mt-1 flex flex-wrap gap-1" aria-hidden="true">
          {Array.from({ length: most }, (_, i) => (
            <span key={i} className={cx("h-2.5 w-2.5 rounded-sm border", i < value ? fill : "border-line bg-night")} />
          ))}
        </div>
      </div>
      <Step label={spendIsUp ? `Remove a ${title} point` : `Spend ${title}`} onClick={() => onChange(-1)} disabled={value <= 0} tone={spendIsUp ? "plain" : "blood"}>
        −
      </Step>
      <Step label={spendIsUp ? `Gain a ${title} point` : `Restore ${title}`} onClick={() => onChange(1)} disabled={value >= most} tone={spendIsUp ? "blood" : "plain"}>
        +
      </Step>
    </div>
  );
}

/** An NPC's extra tracks, such as armour (#1691), a counter each. */
function OwnTracks({ view, change }: { view: Shown; change: (tracker: string, amount: number) => void }) {
  return ownTracks(view).map((t) => <Counter key={t.key} title={t.name} value={t.left} most={t.uses} fill="border-ash bg-parchment/70" onChange={(n) => change(t.key, n)} />);
}

function HealthRow({ view, damage }: { view: Shown; damage: (kind: Damage, amount: number) => void }) {
  const marks = view.health.marks;
  const total = healthMost(view);
  const has = (kind: Damage) => marks.includes(kind);
  return (
    <div>
      <p className="flex items-baseline justify-between text-sm">
        <span className="text-gold">Health</span>
        <span className="font-display text-lg" aria-label={`Health: ${marks.length} of ${total} marked`}>
          {marks.length}
          <span className="text-sm text-mist"> / {total} marked</span>
        </span>
      </p>
      <div className="mt-1 flex flex-wrap gap-1" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => {
          const mark = marks[i];
          return (
            <span
              key={i}
              className={cx(
                "h-2.5 w-2.5 rounded-sm border",
                mark === "aggravated" ? "border-blood bg-blood" : mark === "normal" ? "border-mist bg-mist" : "border-line bg-night",
              )}
            />
          );
        })}
      </div>
      {incapacitated(view) && <p className="mt-1 text-xs text-blood-bright">Incapacitated</p>}
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <Button variant="danger" className="min-h-10 px-2" disabled={marks.length >= total} onClick={() => damage("normal", 1)}>
          + Normal
        </Button>
        <Button variant="danger" className="min-h-10 px-2" disabled={marks.length >= total} onClick={() => damage("aggravated", 1)}>
          + Aggravated
        </Button>
        <Button variant="secondary" className="min-h-10 px-2" disabled={!has("normal")} onClick={() => damage("normal", -1)}>
          Heal normal
        </Button>
        <Button variant="secondary" className="min-h-10 px-2" disabled={!has("aggravated")} onClick={() => damage("aggravated", -1)}>
          Heal aggravated
        </Button>
      </div>
    </div>
  );
}

const SECTIONS = [
  ["pools", "Pools"],
  ["powers", "Powers"],
  ["log", "Log"],
  ["reset", "Reset"],
] as const;

/** Initiative, the top three attacks and the defences, a line each, as the Pools tab works them out. */
function PoolsGlance({ pools, willpower, modifiers, on }: { pools: TestPool[]; willpower: number; modifiers: Modifier[]; on: string[] }) {
  const attacks = topAttacks(pools, willpower, modifiers, on).map((p) => attackGlance(p, willpower, modifiers, on));
  const initiative = pools.find((p) => p.key === "initiative");
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      {initiative && (
        <p>
          <span className="text-gold">Initiative </span>
          {total(initiative, willpower, modifiers, on)}
        </p>
      )}
      <p>
        <span className="text-gold">Attack </span>
        {attacks.length > 0 ? attacks.join(" · ") : <span className="text-mist">none</span>}
      </p>
      <p>
        <span className="text-gold">Defence </span>
        {defenceGlance(pools, willpower, modifiers, on).join(" · ")}
      </p>
    </div>
  );
}

/**
 * A Stock NPC's initiative and pools, a line each (#1326): its initiative, which is
 * its test pool by the troupe's ruling (the book gives it none), the test pool, and
 * the pool for each skill it specialises in.
 */
function StockGlance({ stats }: { stats: NonNullable<Shown["stock"]>["stats"] }) {
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <p>
        <span className="text-gold">Initiative </span>
        {stats.pool}
        <span className="text-xs text-mist"> · its test pool, the troupe's ruling for Stock NPCs</span>
      </p>
      <p>
        <span className="text-gold">Test pool </span>
        {stats.pool} in most challenges
      </p>
      {stats.skill_pools.length > 0 && (
        <p>
          <span className="text-gold">Specialised </span>
          {stats.skill_pools.map((p) => `${p.name} ${p.pool}`).join(" · ")}
        </p>
      )}
      <p className={stats.size ? "" : "text-xs text-mist"}>
        {stats.size && <span className="text-gold">{stats.size.name} </span>}
        {attacksText(stats.attacks)}
      </p>
      {stats.willpower === 0 && <p className="text-xs text-mist">No Willpower: no retests unless it overbids</p>}
    </div>
  );
}

/**
 * A Stock NPC in the scene (issue #215): its name, kind and rating, its initiative
 * and pools at a glance, its powers to read (#1326), and its kind's resource and
 * health levels to tap. It has the same `usePlay` as its full Play View, the Stock
 * one, so its taps, Undo and log are everyone's. A group of them (#1056) is one
 * card, with a block for each member's resource, health and items, and the stat
 * block they share.
 */
function StockCard({
  pin,
  sceneId,
  back,
  onRemove,
  onRank,
  onLost,
  fight,
}: {
  pin: SceneOut["stock"][number];
  sceneId: string;
  back: string;
  onRemove?: () => void;
  onRank: (id: string, rank: Rank | undefined) => void;
  onLost: (id: string, error: string | null) => void;
  fight?: CardFight;
}) {
  const characterId = pin.character_id;
  const { view, shown, tap, sync, accept } = usePlay(characterId);
  useEffect(() => onLost(characterId, sync.error), [characterId, sync.error, onLost]);
  const [open, setOpen] = useState(() => loadOpen(characterId));
  useEffect(() => saveOpen(characterId, open), [characterId, open]);
  const toggle = (next: Section) => setOpen((now) => toggleOpen(now, next));
  const stock = shown?.stock;
  // Its turn order, by the troupe's ruling: its test pool.
  const pool = stock?.stats.pool;
  useEffect(() => onRank(characterId, pool === undefined ? undefined : stockRank(pool)), [characterId, pool, onRank]);
  useEffect(() => () => onRank(characterId, undefined), [characterId, onRank]);

  if (!shown || !stock) {
    return (
      <article className="flex flex-col gap-2 rounded-lg border border-ash bg-dusk p-3" aria-label={pin.name}>
        <h2 className="truncate text-lg leading-tight text-gold">{pin.name}</h2>
        {view.isPending && view.fetchStatus === "paused" ? (
          <p className="text-mist">Not kept on this phone: needs a connection.</p>
        ) : view.isPending ? (
          <Loading compact />
        ) : (
          <ErrorText error={view.error} />
        )}
        {/* Its taps not yet saved, or refused with it (#1717). */}
        {(sync.waiting > 0 || sync.error) && <SyncStatus sync={sync} />}
        <Button variant="secondary" className="self-start" onClick={onRemove} disabled={!onRemove}>
          Remove from the scene
        </Button>
        <RemoveNeedsSignal onRemove={onRemove} />
      </article>
    );
  }
  const change = (tracker: string, amount: number, damage?: Damage) => tap({ kind: "change", tracker, amount, damage: damage ?? null });
  const last = latestUndoable(shown.log);
  const name = shown.character_name;
  const group = (shown.stock_members ?? []).length > 0;
  // Each item with the pool to use it: a weapon's attack is its test pool, or the skill's specialised pool, and what the weapon adds.
  const pools = stockPools(stock.stats);
  const uses = (item: EquipmentItemOut) => itemPools(item, { pools, physical: stock.stats.pool });
  const sections = SECTIONS.filter(([section]) => section === "log" || section === "reset" || (section === "powers" && hasStockPowers(stock)));
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-3" aria-label={name}>
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-lg leading-tight text-gold">{name}</h2>
          <p className="text-xs text-mist">
            {pin.quick ? "Quick NPC" : "Stock NPC"} · {stock.kind.name} · rating {stock.rating}
            {group && ` · a group of ${stock.count}`}
          </p>
          <ConditionsLine conditions={shown.conditions ?? []} />
        </div>
        <SyncStatus sync={withFight(sync, fight)} />
      </header>
      {fight && <FightStrip name={name} {...fight} />}
      {/* Above a group's members, which run long on a phone. */}
      <StockGlance stats={stock.stats} />
      {group ? (
        <StockMembers view={shown} change={change} uses={uses} />
      ) : (
        <>
          {shown.blood.most > 0 && <Counter title={shown.blood_name} value={shown.blood.value} most={shown.blood.most} fill="border-blood bg-blood" onChange={(n) => change("blood", n)} />}
          {/* An Epic Stock NPC's Willpower (Vol. 2 p. 315), and its kind's pools (#1382). */}
          {shown.willpower.most > 0 && (
            <Counter title="Willpower" value={shown.willpower.value} most={shown.willpower.most} fill="border-gold/70 bg-gold/70" onChange={(n) => change("willpower", n)} />
          )}
          {kindPools(shown).map(({ pool, left }) => (
            <Counter key={pool.key} title={pool.name} value={left} most={pool.most} fill="border-ash bg-parchment/70" onChange={(n) => change(pool.key, n)} />
          ))}
          <HealthRow view={shown} damage={(kind, amount) => change("health", amount, kind)} />
          <OwnNumbersNote view={shown} />
          <OwnTracks view={shown} change={change} />
        </>
      )}
      {!group && <CarriedItems items={shown.stock_items} uses={uses} />}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-ash pt-2">
        <Button variant="secondary" className="min-h-10 px-3" disabled={!last} aria-label={last ? `Undo ${last.text}` : "Undo"} onClick={() => last && tap({ kind: "undo", undoes: last.id })}>
          Undo
        </Button>
        {sections.map(([section, label]) => (
          <Button key={section} variant="ghost" className="min-h-10 px-3" aria-expanded={open.includes(section)} onClick={() => toggle(section)}>
            {label} {open.includes(section) ? "▴" : "▾"}
          </Button>
        ))}
        <Link to={`/play/characters/${characterId}${back}`} className="ml-auto inline-flex min-h-10 items-center text-sm text-mist underline hover:text-parchment" aria-label={`Open the full Play View of ${name}`}>
          Full view
        </Link>
      </div>
      {open.includes("powers") && hasStockPowers(stock) && (
        <div className="max-h-96 overflow-y-auto">
          <StockPowers stock={stock} splat={shown.splat} />
        </div>
      )}
      {open.includes("log") && (
        <div className="max-h-56 overflow-y-auto">
          <LogEntries log={shown.log} />
        </div>
      )}
      {open.includes("reset") && <ResetGame view={shown} sync={sync} onReset={accept} />}
      <ErrorText error={view.error} />
      {/* A power used in the scene that outlasts it goes on as a condition (#1372). */}
      {sync.online && <PutConditionButton characterId={characterId} name={name} sceneId={sceneId} className="self-start px-0 text-sm" />}
      <button
        type="button"
        className="self-start text-xs text-mist underline hover:text-parchment disabled:no-underline disabled:opacity-50"
        onClick={onRemove}
        disabled={!onRemove}
        aria-label={`Remove ${name} from the scene`}
      >
        Remove from the scene
      </button>
      <RemoveNeedsSignal onRemove={onRemove} />
    </article>
  );
}

/** A flaw that hurts it as a tracker changes, said, with the change that does no damage (#1617). */
function Unhurt({ view, on, tap }: { view: Shown; on: "blood" | "beast"; tap: Play["tap"] }) {
  const hurts = hurtsOn(view, on);
  if (hurts.length === 0) return null;
  const { amount, text, label } = UNHURT[on];
  const { value, most } = view[on];
  return (
    <div className="-mt-2 flex items-center justify-between gap-2">
      <FlawNotes className="" flaws={hurts} />
      <Button
        variant="secondary"
        className="min-h-10 shrink-0 px-3 text-xs"
        aria-label={label}
        disabled={amount < 0 ? value <= 0 : value >= most}
        onClick={() => tap({ kind: "change", tracker: on, amount, unhurt: true })}
      >
        {text}
      </Button>
    </div>
  );
}

/** Why Remove from the scene is off: it waits on a connection. */
/** The lasting conditions its player sees (#1372), under its name; hidden ones are on its sheet, for running staff. */
function ConditionsLine({ conditions }: { conditions: PlayConditionOut[] }) {
  if (conditions.length === 0) return null;
  return <p className="mt-1 text-xs text-gold">{conditions.map((c) => `${c.name} (${c.standing.toLowerCase()})`).join(" · ")}</p>;
}

function RemoveNeedsSignal({ onRemove }: { onRemove?: () => void }) {
  return onRemove ? null : <p className="text-xs text-mist">Removing needs a connection.</p>;
}

/**
 * A card's initiative now, with what the Pools tab counts, the attributes that break a
 * tie, and whether it has a focus in the attribute its initiative comes from, which wins
 * a tie with a Stock NPC (#1326).
 */
function rankOf(reference: PlayReference, shown: Shown, own: Modifier[]): Rank | undefined {
  const initiative = reference.pools.find((p) => p.key === "initiative");
  if (!initiative) return undefined;
  const on = onKeys(shown);
  const counting = [...own, ...equipmentModifiers(shown.equipment, shown.equipped, shown.powers)];
  const rating = (name: string) => reference.traits.find((t) => t.category === "attributes" && t.name === name)?.rating ?? 0;
  const focuses = FOCUSES[initiative.parts[0]?.label ?? ""];
  const focus = !!focuses && reference.traits.some((t) => t.category === focuses);
  return { initiative: total(initiative, shown.willpower.value, counting, on), mental: rating("Mental"), physical: rating("Physical"), social: rating("Social"), focus };
}

/**
 * One character in the scene: the same `usePlay` as the full Play View (so its
 * one query, its refresh and its queue of unsent taps are the same), with the
 * trackers a scene needs.
 */
function SceneCard({
  characterId,
  sceneId,
  back,
  onRemove,
  onRank,
  onLost,
  fight,
}: {
  characterId: string;
  sceneId: string;
  back: string;
  onRemove?: () => void;
  onRank: (id: string, rank: Rank | undefined) => void;
  onLost: (id: string, error: string | null) => void;
  fight?: CardFight;
}) {
  const { view, shown, tap, sync, accept } = usePlay(characterId);
  useEffect(() => onLost(characterId, sync.error), [characterId, sync.error, onLost]);
  const loaded = useReference(characterId).reference;
  // With no clan weakness while a switch lifts it for the night (#1218).
  const reference = loaded && shown ? asShown(loaded, shown.powers) : loaded;
  const modifiers = useModifiers(characterId);
  const named = useClanName();
  const rank = shown && reference ? rankOf(reference, shown, modifiers.modifiers) : undefined;
  const [initiative, mental, physical, social, focus] = rank ? [rank.initiative, rank.mental, rank.physical, rank.social, rank.focus] : [];
  // Its turn order, for the scene to sort by; said again only when it changes.
  useEffect(
    () => onRank(characterId, initiative === undefined ? undefined : { initiative, mental: mental ?? 0, physical: physical ?? 0, social: social ?? 0, focus: !!focus }),
    [characterId, initiative, mental, physical, social, focus, onRank],
  );
  useEffect(() => () => onRank(characterId, undefined), [characterId, onRank]);
  // Which sections are open is kept on this device, per card: it is about one screen.
  const [open, setOpen] = useState(() => loadOpen(characterId));
  useEffect(() => saveOpen(characterId, open), [characterId, open]);
  const toggle = (next: Section) => setOpen((now) => toggleOpen(now, next));

  if (!shown) {
    return (
      <article className="flex flex-col gap-2 rounded-lg border border-ash bg-dusk p-3" aria-label="Character in the scene">
        {view.isPending && view.fetchStatus === "paused" ? (
          <p className="text-mist">Not kept on this phone: needs a connection.</p>
        ) : view.isPending ? (
          <Loading compact />
        ) : (
          <ErrorText error={view.error} />
        )}
        {/* Its taps not yet saved, or refused with it (#1717). */}
        {(sync.waiting > 0 || sync.error) && <SyncStatus sync={sync} />}
        <Button variant="secondary" className="self-start" onClick={onRemove} disabled={!onRemove}>
          Remove from the scene
        </Button>
        <RemoveNeedsSignal onRemove={onRemove} />
      </article>
    );
  }
  if (shown.tabs.length === 0) {
    // A PC pinned before its troupe switched every tab off for players (#673).
    return (
      <article className="flex flex-col gap-2 rounded-lg border border-ash bg-dusk p-3" aria-label={shown.character_name}>
        <h2 className="truncate text-lg leading-tight text-gold">{shown.character_name}</h2>
        <NotUsed name={shown.character_name} className="text-sm" />
        <Button variant="secondary" className="self-start" onClick={onRemove} disabled={!onRemove}>
          Remove from the scene
        </Button>
        <RemoveNeedsSignal onRemove={onRemove} />
      </article>
    );
  }
  const change = (tracker: string, amount: number, damage?: Damage) => tap({ kind: "change", tracker, amount, damage: damage ?? null });
  const last = latestUndoable(shown.log);
  const name = shown.character_name;
  const on = onKeys(shown);
  const willpower = shown.willpower.value;
  // The player's own modifiers, then what the items equipped make (issue #306) and the qualities picked for the powers on (#599).
  const counting = [...modifiers.modifiers, ...equipmentModifiers(shown.equipment, shown.equipped, shown.powers)];
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-3" aria-label={name}>
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-lg leading-tight text-gold">{name}</h2>
          <p className="text-xs text-mist">
            {shown.kind === "npc" ? "NPC" : shown.player_name}
            {shown.clan ? ` · ${named(shown.clan)}` : ""}
          </p>
          <LinesVeilsNote value={reference?.lines_veils} who={shown.player_name} />
          <ConditionsLine conditions={shown.conditions ?? []} />
          {/* The form they are in (issue #200), switched on the full Play View. */}
          {formsOn(shown).map((f) => (
            <Fragment key={f.key}>
              <span className="mt-1 inline-block rounded-full border border-gold/60 bg-gold/10 px-2 py-0.5 text-xs text-gold">{f.name}</span>
              {f.notes.length > 0 && <span className="block text-xs text-mist">{f.notes.join(" ")}</span>}
            </Fragment>
          ))}
        </div>
        <SyncStatus sync={withFight(sync, fight)} />
      </header>
      {fight && <FightStrip name={name} {...fight} />}
      {/* A ghoul's spendable Blood is its vitae; the human Blood beside it can't be spent. */}
      <Counter title={shown.vitae ? "Vitae" : "Blood"} value={shown.blood.value} most={shown.blood.most} fill="border-blood bg-blood" onChange={(n) => change("blood", n)} />
      <Unhurt view={shown} on="blood" tap={tap} />
      <FlawNotes className="-mt-2" flaws={remindersAt(shown, "blood")} />
      {shown.vitae && <p className="-mt-2 text-xs text-mist">{shown.vitae.human} human Blood, which can't be spent</p>}
      <Counter title="Willpower" value={shown.willpower.value} most={shown.willpower.most} fill="border-gold/70 bg-gold/70" onChange={(n) => change("willpower", n)} />
      <FlawNotes className="-mt-2" flaws={remindersAt(shown, "willpower")} />
      <HealthRow view={shown} damage={(kind, amount) => change("health", amount, kind)} />
      <FlawNotes className="-mt-2" flaws={remindersAt(shown, "health")} />
      <OwnNumbersNote view={shown} />
      <OwnTracks view={shown} change={change} />
      {reference && <PoolsGlance pools={reference.pools} willpower={willpower} modifiers={counting} on={on} />}
      {/* What an NPC carries, each with the pool to use it (#1326); a PC's is on its Equipment tab. */}
      {reference && (
        <CarriedItems
          items={shown.stock_items ?? []}
          uses={(item) =>
            itemPools(item, {
              pools: reference.pools,
              physical: reference.traits.find((t) => t.category === "attributes" && t.name === "Physical")?.rating ?? 0,
              willpower,
              own: modifiers.modifiers,
              on,
              held: { equipment: shown.equipment, equipped: shown.equipped, powers: shown.powers },
            })
          }
        />
      )}
      {shown.panels.beast && <Counter title="Beast traits" value={shown.beast.value} most={shown.beast.most} fill="border-gold/70 bg-gold/70" spendIsUp onChange={(n) => change("beast", n)} />}
      <Unhurt view={shown} on="beast" tap={tap} />
      {shown.panels.beast && <FlawNotes className="-mt-2" flaws={beastNotes(shown)} />}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-ash pt-2">
        <Button
          variant="secondary"
          className="min-h-10 px-3"
          // An influence spend is undone on the full Play View, which checks with the staff who changed it.
          disabled={!last || !!last.influence}
          aria-label={last ? `Undo ${last.text}` : "Undo"}
          onClick={() => last && tap({ kind: "undo", undoes: last.id })}
        >
          Undo
        </Button>
        {SECTIONS.map(([section, label]) => (
          <Button key={section} variant="ghost" className="min-h-10 px-3" aria-expanded={open.includes(section)} onClick={() => toggle(section)}>
            {label} {open.includes(section) ? "▴" : "▾"}
          </Button>
        ))}
        <Link to={`/play/characters/${characterId}${back}`} className="ml-auto inline-flex min-h-10 items-center text-sm text-mist underline hover:text-parchment" aria-label={`Open the full Play View of ${name}`}>
          Full view
        </Link>
      </div>
      {open.includes("pools") &&
        (reference ? (
          <div className="flex max-h-96 flex-col gap-2 overflow-y-auto">
            {fightFirst(grouped(showing(reference.pools, on))).map(([group, pools]) => (
              <section key={group} aria-label={group}>
                <SectionLabel>{group}</SectionLabel>
                {group === "Combat" && reference.blood_per_turn > 0 && <p className="text-xs text-mist">{bloodNote(reference.blood_per_turn)}</p>}
                <ul>
                  {pools.map((p) => (
                    <PoolRow key={p.key} pool={p} willpower={willpower} modifiers={counting} on={on} trackers={trackersOf(shown)} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <p className="text-sm text-mist">Loading the pools…</p>
        ))}
      {open.includes("powers") && (
        <div className="flex max-h-96 flex-col gap-3 overflow-y-auto">
          <PowersList powers={switchesShown(shown.powers)} forms={shown.forms} tap={tap} />
          <EquipmentSwitches items={shown.equipment} equipped={shown.equipped} pools={reference?.pools ?? []} tap={tap} />
          <ModifiersPanel pools={reference?.pools ?? []} modifiers={modifiers} />
        </div>
      )}
      {open.includes("log") && (
        <div className="max-h-56 overflow-y-auto">
          <LogEntries log={shown.log} />
        </div>
      )}
      {open.includes("reset") && <ResetGame view={shown} sync={sync} onReset={accept} />}
      <ErrorText error={view.error} />
      {/* A power used in the scene that outlasts it goes on as a condition (#1372). */}
      {sync.online && <PutConditionButton characterId={characterId} name={name} sceneId={sceneId} className="self-start px-0 text-sm" />}
      <button
        type="button"
        className="self-start text-xs text-mist underline hover:text-parchment disabled:no-underline disabled:opacity-50"
        onClick={onRemove}
        disabled={!onRemove}
        aria-label={`Remove ${name} from the scene`}
      >
        Remove from the scene
      </button>
      <RemoveNeedsSignal onRemove={onRemove} />
    </article>
  );
}
