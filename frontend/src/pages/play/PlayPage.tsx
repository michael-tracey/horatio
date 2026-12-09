import { useQuery } from "@tanstack/react-query";
import { Fragment, useCallback, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type {
  ExpendableOut,
  GameOut,
  InfluenceDetailsIn,
  InfluenceStandingOut,
  PlayView,
} from "../../api/types";
import { EmptyState } from "../../components/EmptyState";
import { LinesVeilsNote } from "../../components/LinesVeils";
import { useToast } from "../../components/Toast";
import {
  Button,
  Empty,
  ErrorText,
  Input,
  Loader,
  Loading,
  Select,
} from "../../components/ui";
import { BackLink } from "../../components/BackLink";
import { useDates } from "../../dates";
import { useAction, usePreferences } from "../../hooks";
import { offered, reachNote, TYPE_NAMES } from "../../influence";
import { choiceName } from "../character/creation/logic";
import { ChoiceInfo } from "../character/Info";
import { useClanName } from "../../components/ClanNames";
import { Derangements, showsDerangements } from "./Derangements";
import { EquipmentTab } from "./Equipment";
import { Feed, FeedButton } from "./Feed";
import { Frenzy } from "./Frenzy";
import { frenzyNumbers } from "./frenzy";
import { trackersOf } from "./pools";
import { KindBadge } from "../character/NpcKindBadge";
import { asShown, switchesShown } from "./lifted";
import {
  bloodPerTurn,
  boxes,
  countedOptions,
  healthMost,
  onKeys,
} from "./powers";
import { OnOthers } from "./OnOthers";
import { PowersBanner } from "./Powers";
import { PoolsTab, SheetTab } from "./ReferenceTabs";
import { AskStorytellers } from "./AskStorytellers";
import { PlayBondReports } from "../character/BondReports";
import { RetainerPools } from "./RetainerPools";
import { Allies } from "./Allies";
import { StatusTab } from "./Status";
import { TeachingAsks } from "./Teaching";
import { BoonsTab } from "./Boons";
import { challengeTest, ThrowsTab, useThrows } from "./Throws";
import { useChallenge } from "./Challenge";
import { useChosenThrowImages } from "./chosenThrows";
import { load } from "./challenge";
import {
  DRANK,
  incapacitated,
  influenceStanding,
  latestUndoable,
  tapsToast,
  type Damage,
  type Shown,
  type ShownEntry,
  type Tap,
} from "./tracker";
import { TrackerStrip } from "./TrackerStrip";
import { usePlay, type Play, type Sync } from "./usePlay";
import { useEquipment } from "./useEquipment";
import { useForeignReference, useReference } from "./useReference";
import { StockPlay } from "./StockPlay";
import { VitaeTracker } from "./Vitae";
import { ShownWarning } from "./TrackerWarning";
import { beastWarning } from "./warnings";
import { useKeepAwake } from "./wakeLock";
import { PhoneIcon, WifiIcon } from "./PlayIcons";
import { generationText } from "../../generation";
import { NotUsed } from "./NotUsed";
import { openingTab, shownTabs, TABS, type Tab } from "./tabs";
import { useTitle } from "../../title";

type Change = {
  tracker: string;
  amount: number;
  damage?: Damage;
  label: string;
};
type RecordTap = (change: Change) => void;

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

/** Trackers whose spends never ask for a quick note. */
const UNNOTED = new Set(["blood", "willpower", "health"]);

/**
 * A living sheet for a game, laid out for a phone in one hand, in three tabs:
 * the Sheet to look things up in; the Tracker, with blood, Willpower, health,
 * Morality and Beast traits as boxes with big buttons to tap, the character's
 * limited uses and the game's log; and Pools, its test pools and powers; with
 * Status for a character with sect status, Equipment, Throws for rock, paper,
 * scissors, and Boons while its troupe keeps a boon ledger. On every tab but the Tracker, a strip under the tabs shows Blood,
 * Willpower and health, with "−" to spend, and the Pools tab's powers have Use
 * buttons. Each tap says what it did in a toast with Undo, and Undo for the last
 * tap is in the header on every tab. Taps are kept on the phone when there is no signal and sent when it
 * returns. The Sheet, Pools and Equipment load when the page opens, so the tabs
 * switch at once. The person's settings choose the tab it opens on and whether
 * quick notes start on; the screen stays awake as the header's switch says. Its
 * troupe chooses which tabs show (#673); with none, it doesn't use the Play View for players.
 */
export function PlayPage() {
  const { characterId = "" } = useParams();
  const play = usePlay(characterId);
  useTitle(play.view.data ? `Play · ${play.view.data.character_name}` : "Play");
  if (play.view.data?.tabs.length === 0)
    return (
      <NoPlayView
        characterId={characterId}
        name={play.view.data.character_name}
      />
    );
  // Chosen once, by form: a Stock NPC has its own, simpler Play View (issue #215).
  if (play.view.data?.npc_form === "stock")
    return <StockPlay characterId={characterId} play={play} />;
  return <SheetedPlay characterId={characterId} play={play} />;
}

function SheetedPlay({
  characterId,
  play,
}: {
  characterId: string;
  play: Play;
}) {
  const [params, setParams] = useSearchParams();
  const prefs = usePreferences();
  const { view, shown, sync, accept } = play;
  // The tabs its troupe has on (every one on an NPC, for staff); a tab asked for that
  // is off opens the first one on.
  const showing = shownTabs(
    view.data?.tabs ?? TABS.map((t) => t.key),
    !!view.data?.status,
  );
  const tab = openingTab(params.get("tab"), prefs.play_tab, showing);
  const tap = useToldTap(play);
  // A power's Use: its cost and its switch, with one Undo.
  const taps = useToldTaps(play);
  const { reference: loaded, error: referenceError } =
    useReference(characterId);
  // Another's power on this one changes its pools (#823): the reference comes again.
  useForeignReference(
    characterId,
    view.data?.powers
      .filter((p) => p.foreign)
      .map((p) => p.key)
      .join("|"),
  );
  // Asked now, so the Equipment tab opens at once and is kept on the phone for a game with no signal.
  useEquipment(characterId);
  // Quick notes start as the settings say; the switch changes them for this visit.
  const [quickNotes, setQuickNotes] = useState(prefs.quick_notes);
  const awake = useKeepAwake(prefs.keep_awake);
  const [asking, setAsking] = useState<Change | null>(null);
  // Undoing a spend whose influence log entry staff have changed asks first.
  const [checking, setChecking] = useState<ShownEntry | null>(null);
  const [spending, setSpending] = useState<Change | null>(null);
  // An influence spend in the game's log whose details are being added or changed.
  const [detailing, setDetailing] = useState<ShownEntry | null>(null);
  // The Feed sheet is open (the timer itself is kept by Feed, on the device).
  const [feeding, setFeeding] = useState(false);
  // A pool thrown from the Pools tab, kept for this browser tab while the tabs switch (#698).
  const challenging = useChallenge();
  // Kept here, not in the tab, so a throw survives the sheet arriving (#756).
  const throwing = useThrows({ onThrown: challengeTest(challenging) });
  // The pictures the person chose in Settings (#671), kept with the Play View for no signal.
  const throwImages = useChosenThrowImages();
  const choose = (next: Tab) =>
    setParams(
      (p) => {
        p.set("tab", next);
        return p;
      },
      { replace: true },
    );
  const tabs = (
    <>
      <TabBar tab={tab} tabs={showing} onChange={choose} />
      {/* Blood, Willpower and health on every other tab, where powers are read and paid
          for; with the Tracker, so a troupe that switches it off has neither. */}
      {shown && tab !== "tracker" && showing.includes("tracker") && (
        <TrackerStrip view={shown} tap={tap} open={() => choose("tracker")} />
      )}
    </>
  );
  // Opened from a Scene view's card: the way back is to that scene. A link from
  // before scenes were named gives only the troupe, whose old scene is its list.
  const scene = params.get("scene");
  const sceneTroupe = params.get("troupe");
  const back = scene
    ? sceneTroupe
      ? `/play/troupes/${sceneTroupe}/scenes/${scene}`
      : `/play/troupes/${scene}/scene`
    : null;
  const undo = (entry: ShownEntry) =>
    entry.influence?.changed_by_staff
      ? setChecking(entry)
      : tap({ kind: "undo", undoes: entry.id });
  const undoButton = (
    <UndoLast
      last={shown ? latestUndoable(shown.log) : undefined}
      undo={undo}
    />
  );

  // Throws needs nothing from the server, so it works before the sheet comes, or with none kept on the phone.
  if (view.isPending)
    return (
      <PlayShell
        characterId={characterId}
        scene={back}
        sync={sync}
        awake={awake}
        undo={undoButton}
        tabs={tabs}
      >
        {tab === "throws" ? (
          <ThrowsTab
            images={throwImages}
            challenging={challenging}
            throwing={throwing}
          />
        ) : (
          <Loading />
        )}
      </PlayShell>
    );
  if (!shown)
    return (
      <PlayShell
        characterId={characterId}
        scene={back}
        sync={sync}
        awake={awake}
        undo={undoButton}
        tabs={tabs}
      >
        {tab === "throws" ? (
          <ThrowsTab
            images={throwImages}
            challenging={challenging}
            throwing={throwing}
          />
        ) : (
          <ErrorText error={view.error} />
        )}
      </PlayShell>
    );

  const record: RecordTap = (change) => {
    // Influence always asks for the spend's details, for the troupe's influence log.
    if (change.amount < 0 && influenceStanding(shown, change.tracker))
      setSpending(change);
    // Quick notes ask what a spend was for; restoring needs no reason, and Blood,
    // Willpower and healing are tapped too often in a game to stop and type.
    else if (quickNotes && change.amount < 0 && !UNNOTED.has(change.tracker))
      setAsking(change);
    else
      tap({
        kind: "change",
        tracker: change.tracker,
        amount: change.amount,
        damage: change.damage ?? null,
      });
  };
  // With no clan weakness while a switch lifts it for the night (#1218).
  const reference = loaded && asShown(loaded, shown.powers);
  const lookup = (show: (r: NonNullable<typeof reference>) => ReactNode) =>
    reference ? (
      show(reference)
    ) : referenceError ? (
      <ErrorText error={referenceError} />
    ) : (
      <Loader />
    );

  return (
    <PlayShell
      characterId={characterId}
      scene={back}
      sync={sync}
      awake={awake}
      undo={undoButton}
      name={shown.character_name}
      tabs={tabs}
    >
      <Identity view={shown} />
      <PowersBanner
        powers={switchesShown(shown.powers)}
        forms={shown.forms}
        tap={tap}
      />
      <OnOthers view={shown} online={sync.online} onChange={accept} />
      {!tab && (
        <p className="py-8 text-center text-mist">
          {shown.character_name}'s troupe has switched off every tab it has
          here.
        </p>
      )}
      {tab === "sheet" && lookup((r) => <SheetTab reference={r} />)}
      {tab === "pools" &&
        lookup((r) => (
          <PoolsTab
            reference={r}
            willpower={shown.willpower.value}
            characterId={characterId}
            powers={shown.powers}
            forms={shown.forms}
            items={shown.equipment}
            equipped={shown.equipped}
            tap={tap}
            using={{ view: shown, use: taps, online: sync.online }}
            trackers={trackersOf(shown)}
            onThrow={
              showing.includes("throws")
                ? (pool, total, breakdown) => {
                    challenging.update(() => load(pool, total, breakdown));
                    choose("throws");
                  }
                : undefined
            }
          />
        ))}
      {tab === "status" && (
        <StatusTab
          view={shown}
          spend={(item) =>
            record({ tracker: item.key, amount: -1, label: item.name })
          }
          undo={(tapId) => tap({ kind: "undo", undoes: tapId })}
          online={sync.online}
          onChange={accept}
        />
      )}
      {tab === "equipment" && (
        <EquipmentTab characterId={characterId} view={shown} tap={tap} />
      )}
      {tab === "throws" && (
        <ThrowsTab
          images={throwImages}
          challenging={challenging}
          throwing={throwing}
          willpower={shown.willpower.value}
          spendWillpower={() =>
            tap({
              kind: "change",
              tracker: "willpower",
              amount: -1,
              damage: null,
            })
          }
        />
      )}
      {tab === "boons" && (
        <BoonsTab
          characterId={characterId}
          name={shown.character_name}
          online={sync.online}
        />
      )}
      {tab === "tracker" && (
        <>
          <TeachingAsks characterId={characterId} />
          <AskStorytellers characterId={characterId} online={sync.online} />
          <PlayBondReports
            characterId={characterId}
            name={shown.character_name}
            online={sync.online}
          />
          <div className="grid gap-3 md:grid-cols-2">
            {shown.vitae ? (
              <VitaeTracker
                view={shown}
                spend={() =>
                  record({ tracker: "blood", amount: -1, label: "Vitae" })
                }
                restore={() =>
                  record({ tracker: "blood", amount: 1, label: "Vitae" })
                }
                drink={(amount) =>
                  tap({ kind: "change", tracker: DRANK, amount })
                }
              />
            ) : (
              <BoxTracker
                title={shown.blood_name}
                tracker="blood"
                value={shown.blood.value}
                most={shown.blood.most}
                hint={
                  shown.half_blood
                    ? "Half Blood: fed short last downtime"
                    : undefined
                }
                record={record}
                loud
                extra={
                  shown.panels.feed ? (
                    <FeedButton onClick={() => setFeeding(true)} />
                  ) : undefined
                }
              />
            )}
            <BoxTracker
              title="Willpower"
              tracker="willpower"
              value={shown.willpower.value}
              most={shown.willpower.most}
              hint={shown.willpower_lent ?? undefined}
              record={record}
              loud
            />
            <HealthTracker view={shown} record={record} />
            <div className="grid gap-3">
              {shown.morality && (
                <BoxTracker
                  title={shown.morality.name}
                  tracker="morality"
                  value={shown.morality.value}
                  most={shown.morality.rating}
                  hint={
                    shown.morality.value < shown.morality.rating
                      ? "A lost dot goes on the sheet through your storytellers."
                      : undefined
                  }
                  record={record}
                  small
                />
              )}
              {shown.panels.beast && (
                <BoxTracker
                  title="Beast traits"
                  tracker="beast"
                  value={shown.beast.value}
                  most={shown.beast.most}
                  spendIsUp
                  warning={
                    <ShownWarning
                      warning={beastWarning(
                        shown.beast.value,
                        shown.beast.most,
                        shown.morality,
                        reference &&
                          frenzyNumbers(
                            reference.frenzy,
                            shown.willpower.value,
                            shown.beast.value,
                            shown.morality,
                            onKeys(shown),
                          ).against,
                      )}
                    />
                  }
                  record={record}
                  small
                />
              )}
              {shown.panels.frenzy && (
                <Frenzy
                  resist={reference?.frenzy}
                  willpower={shown.willpower.value}
                  beast={shown.beast.value}
                  morality={shown.morality}
                  on={onKeys(shown)}
                />
              )}
              <Derangements view={shown} record={record} tap={tap} />
            </div>
          </div>
          {reference && (
            <RetainerPools
              retainers={reference.retainers}
              tracks={shown.retainers}
              tap={record}
            />
          )}
          <Allies
            summons={shown.summons ?? []}
            tap={record}
            dismiss={(key) => tap({ kind: "change", tracker: key, amount: -1 })}
          />
          <Expendables
            view={shown}
            record={record}
            quickNotes={quickNotes}
            setQuickNotes={setQuickNotes}
            online={sync.online}
            onChange={accept}
          />
          {/* Its Undo is the header's, on every tab. */}
          <GameLog
            view={shown}
            onDetails={sync.online ? setDetailing : undefined}
          />
          <Notes add={(note) => tap({ kind: "note", note })} />
          <ResetGame view={shown} sync={sync} onReset={accept} />
          <PastGames characterId={characterId} current={shown.game?.id} />
        </>
      )}
      {shown.panels.feed && (
        <Feed
          view={shown}
          asking={feeding}
          onClose={() => setFeeding(false)}
          tap={tap}
          notes={reference?.feeding_notes}
        />
      )}
      {spending && (
        <InfluenceSheet
          standing={influenceStanding(shown, spending.tracker)!}
          left={
            shown.expendables.find((e) => e.key === spending.tracker)?.left ?? 1
          }
          onCancel={() => setSpending(null)}
          onSave={(details, times) => {
            tap({
              kind: "change",
              tracker: spending.tracker,
              amount: -times,
              influence: details,
            });
            setSpending(null);
          }}
        />
      )}
      {checking && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-gold/50 bg-dusk p-4 shadow-2xl">
          <UndoCheck
            entry={checking}
            className="mx-auto max-w-3xl"
            onUndo={() => {
              tap({ kind: "undo", undoes: checking.id });
              setChecking(null);
            }}
            onKeep={() => setChecking(null)}
          />
        </div>
      )}
      {detailing?.influence && (
        <DetailsLater
          view={shown}
          entry={detailing}
          onDone={() => setDetailing(null)}
          onChange={accept}
        />
      )}
      {asking && (
        <NoteSheet
          change={asking}
          onCancel={() => setAsking(null)}
          onSave={(note) => {
            tap({
              kind: "change",
              tracker: asking.tracker,
              amount: asking.amount,
              damage: asking.damage ?? null,
              note,
            });
            setAsking(null);
          }}
        />
      )}
    </PlayShell>
  );
}

/** What the Play View says of a character whose troupe doesn't use it (#673): the troupe
 * keeps its sheets in Horatio and plays its games without. */
function NoPlayView({
  characterId,
  name,
}: {
  characterId: string;
  name: string;
}) {
  return (
    <div className="min-h-screen bg-night pb-16 text-parchment">
      <header className="border-b border-ash">
        <div className="mx-auto flex max-w-3xl items-center px-4 py-2">
          <BackLink label={name} to={`/characters/${characterId}`} />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 pt-8 text-center">
        <NotUsed name={name} />
      </main>
    </div>
  );
}

/**
 * The page around the sheet: back to the character (or to the scene it was
 * opened from), the switch that keeps the screen on (on a phone), Undo, whether taps are
 * saved, and the tabs.
 */
function PlayShell({
  characterId,
  scene,
  sync,
  awake,
  undo,
  name,
  tabs,
  children,
}: {
  characterId: string;
  /** Where "Back to the scene" goes, when it was opened from one. */
  scene: string | null;
  sync: Sync;
  awake: KeepAwake;
  undo: ReactNode;
  name?: string;
  tabs: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-night pb-16 text-parchment">
      <header className="play-header">
        <PlayBar
          scene={scene}
          label={name ?? "The character"}
          to={`/characters/${characterId}`}
        >
          <AwakeSwitch awake={awake} />
          {undo}
          <SyncStatus sync={sync} asOf />
        </PlayBar>
        {tabs}
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-3 px-4 pt-3">
        {children}
      </main>
    </div>
  );
}

/**
 * The top line of the Play View and a Stock NPC's: the way back (to the scene it was
 * opened from, or to the character), then the controls. On a phone, a way back that
 * doesn't fit whole beside the controls has the line to itself, with the controls
 * under it, rather than being cut down to "← Ott…" (#1256). From `sm` up they share
 * one line, the name cut short if it must be.
 */
export function PlayBar({
  scene,
  label,
  to,
  children,
}: {
  scene: string | null;
  label: string;
  to: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex max-w-3xl items-center justify-between gap-x-3 gap-y-1 px-4 py-2 max-sm:flex-wrap">
      {scene ? (
        <Link
          to={scene}
          className="inline-flex min-h-10 items-center rounded-md border border-gold/60 px-3 text-sm text-gold hover:bg-gold/10"
        >
          ← Back to the scene
        </Link>
      ) : (
        <BackLink label={label} to={to} />
      )}
      {/* A little tighter on a phone, so they keep to one line at 360px with taps waiting; on a narrower one the pill drops below the buttons rather than off the screen. */}
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
        {children}
      </span>
    </div>
  );
}

export type KeepAwake = ReturnType<typeof useKeepAwake>;

/**
 * Keeping the screen on, on or off, in the Play View's header; remembered on the
 * device. Only on a phone or tablet: a computer has no switch (#1246).
 */
export function AwakeSwitch({ awake }: { awake: KeepAwake }) {
  if (!awake.touch) return null;
  const can = typeof navigator !== "undefined" && "wakeLock" in navigator;
  return (
    <button
      type="button"
      aria-pressed={awake.on}
      aria-label="Keep the screen on"
      onClick={() => awake.set(!awake.on)}
      className={cx(
        "inline-flex min-h-10 items-center gap-1 rounded-full border px-2 text-xs whitespace-nowrap sm:gap-1.5 sm:px-2.5",
        awake.on
          ? "border-gold/60 bg-gold/10 text-gold"
          : "border-ash text-mist",
      )}
    >
      <PhoneIcon on={awake.on && can && !awake.refused} />
      {/* Switched on in a browser that can't keep the screen on, or that refuses or lets go of the lock (#1296), it says so. */}
      <span className={cx(!awake.on && "line-through")}>
        {awake.on && (!can || awake.refused)
          ? "Can't keep screen on"
          : "Screen on"}
      </span>
    </button>
  );
}

/**
 * Undo for the last tap, described by the tap it takes back. The tap goes in
 * the description, not the name, so the name never takes in a control's own
 * label (a switch's "Celerity on") on the tabs beside it.
 */
export function UndoLast({
  last,
  undo,
}: {
  last: ShownEntry | undefined;
  undo: (entry: ShownEntry) => void;
}) {
  return (
    <Button
      variant="secondary"
      className="max-sm:px-3"
      disabled={!last}
      onClick={() => last && undo(last)}
      aria-description={last ? `Undo ${last.text}` : undefined}
    >
      Undo
    </Button>
  );
}

/**
 * The Play View's `tap`, saying in the shared toast what each tap did, with
 * Undo: "Spent 1 Blood · 9/10 · Undo". Undo is a tap like any other, so it
 * waits on the phone with the rest when there is no signal.
 */
export function useToldTap(play: Play): Play["tap"] {
  const told = useToldTaps(play);
  return useCallback(
    (what: Parameters<Play["tap"]>[0]): Tap => told([what])[0]!,
    [told],
  );
}

type ToldTaps = (whats: Parameters<Play["tap"]>[0][]) => Tap[];

/**
 * Taps made together (a power's Use: its Blood, and its switch on), told in one
 * toast whose Undo takes them all back: "Spent 1 Blood · 9/10 · Celerity
 * switched on · Undo". The header's Undo still takes back one tap at a time.
 */
export function useToldTaps(play: Play): ToldTaps {
  const toast = useToast();
  const { tap } = play;
  // The screen as it is now, read when a tap is made rather than when this was.
  const shown = useRef(play.shown);
  shown.current = play.shown;
  const told = useCallback(
    (whats: Parameters<Play["tap"]>[0][]): Tap[] => {
      const before = shown.current;
      const made = whats.map((what) => tap(what));
      if (!before || made.length === 0) return made;
      const undoable = made.filter((t) => t.kind !== "undo");
      toast({
        message: tapsToast(before, made),
        action:
          undoable.length === 0
            ? undefined
            : {
                label: "Undo",
                onClick: () => {
                  // Not those undone another way meanwhile; the newest first.
                  const live = undoable
                    .filter((t) =>
                      shown.current?.log.some(
                        (e) => e.id === t.id && !e.undone,
                      ),
                    )
                    .reverse();
                  if (live.length > 0)
                    told(live.map((t) => ({ kind: "undo", undoes: t.id })));
                },
              },
      });
      return made;
    },
    [tap, toast],
  );
  return told;
}

// A column for each tab shown.
const COLUMNS = [
  "grid-cols-1",
  "grid-cols-1",
  "grid-cols-2",
  "grid-cols-3",
  "grid-cols-4",
  "grid-cols-5",
  "grid-cols-6",
  "grid-cols-7",
  "grid-cols-8",
];

/** Sheet, Tracker, Pools, (for a character with sect status) Status, Equipment and
 * Throws, as its troupe has them on: big tabs across the top, for a thumb. */
function TabBar({
  tab,
  tabs,
  onChange,
}: {
  tab: Tab | undefined;
  tabs: Tab[];
  onChange: (tab: Tab) => void;
}) {
  const bar = useRef<HTMLElement>(null);
  useTitle(TABS.find((t) => t.key === tab)?.label, bar);
  if (tabs.length === 0) return null;
  return (
    <nav
      ref={bar}
      className={cx(
        "mx-auto grid max-w-3xl px-1 sm:px-2",
        COLUMNS[tabs.length] ?? "grid-cols-8",
      )}
      role="tablist"
      aria-label="Play View"
    >
      {TABS.filter((t) => tabs.includes(t.key)).map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={tab === t.key}
          onClick={() => onChange(t.key)}
          className={cx(
            "min-h-11 border-b-2 font-medium sm:text-sm sm:tracking-wide",
            // Six across a narrow phone, so "Equipment" still fits.
            tabs.length > 5 ? "text-xs" : "text-[13px]",
            tab === t.key
              ? "border-gold text-gold"
              : "border-transparent text-mist hover:text-parchment",
          )}
        >
          {t.label}
        </button>
      ))}
    </nav>
  );
}

/**
 * Whether taps are saved, waiting or going, beside a wifi fan (struck through
 * offline); offline, with `asOf`, how old the sheet shown is (#502). A phone
 * shows the short form, "Offline · 2"; screen readers hear "Offline, 2 taps
 * waiting" (#1246).
 */
export function SyncStatus({
  sync,
  asOf = false,
}: {
  sync: Sync;
  asOf?: boolean;
}) {
  const dates = useDates();
  const state = !sync.online ? "Offline" : sync.waiting ? "Saving" : "Saved";
  const taps = sync.waiting === 1 ? "tap waiting" : "taps waiting";
  const status = (
    <span role="status" className="flex flex-col items-end gap-1 text-right">
      <span
        className={cx(
          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap sm:gap-1.5 sm:px-2.5",
          !sync.online
            ? "border-blood text-blood-bright"
            : sync.waiting
              ? "border-gold/50 text-gold"
              : "border-ash text-mist",
        )}
      >
        <WifiIcon off={!sync.online} />
        {sync.waiting ? (
          <>
            <span aria-hidden="true">
              {state} · {sync.waiting}
              <span className="max-sm:hidden"> {taps}</span>
            </span>
            <span className="sr-only">
              {state}, {sync.waiting} {taps}
            </span>
          </>
        ) : (
          state
        )}
      </span>
      {sync.error && (
        <span className="text-xs text-blood-bright">{sync.error}</span>
      )}
    </span>
  );
  if (!asOf || sync.online || !sync.asOf) return status;
  return (
    <span className="flex flex-col items-end gap-0.5 text-right">
      {status}
      <span className="text-xs whitespace-nowrap text-mist">
        Your sheet as of {dates.time(new Date(sync.asOf))}
      </span>
    </span>
  );
}

/**
 * The character's name, then their clan, archetype and sect, each with an ⓘ
 * saying what it is, their Generation and blood a turn. The choices come with
 * the Sheet tab's traits; until those are here, the clan and sect stand alone.
 */
function Identity({ view }: { view: PlayView }) {
  const { reference } = useReference(view.character_id);
  const named = useClanName();
  const choices = reference?.traits.filter((t) => t.group === "Identity") ?? [];
  const facts: ReactNode[] = [
    ...(choices.length > 0
      ? choices.map((t) => (
          <span key={t.category} className="whitespace-nowrap">
            <span className="text-parchment/90">{named(choiceName(t))}</span>
            <ChoiceInfo choice={t} shown={named(choiceName(t))} about={t} />
          </span>
        ))
      : [named(view.clan), view.sect]),
    // A ghoul's domitor, beside the clan it takes from it.
    reference?.domitor ? (
      <span key="domitor" className="whitespace-nowrap">
        Domitor:{" "}
        <span className="text-parchment/90">{reference.domitor.name}</span>
      </span>
    ) : null,
    view.panels.generation && view.generation
      ? generationText(view.generation, view.generation_number)
      : null,
    view.blood_per_turn > 0 || view.panels.feed
      ? `${bloodPerTurn(view)} ${view.blood_name.toLowerCase()} a turn`
      : null,
  ].filter(Boolean);
  return (
    <section className="flex items-end justify-between gap-3">
      <div>
        <h1 className="flex flex-wrap items-center gap-x-3 text-2xl leading-tight">
          {view.character_name}
          <span className="flex items-center gap-2 text-base">
            <KindBadge
              kind={view.npc_kind ?? null}
              name={view.npc_kind_name ?? null}
            />
          </span>
        </h1>
        <p className="text-sm text-mist">
          {facts.map((fact, i) => (
            <Fragment key={i}>
              {i > 0 && " · "}
              {fact}
            </Fragment>
          ))}
        </p>
        {reference?.domitor?.weakness && (
          <p className="text-xs text-mist">
            Weakness: {reference.domitor.weakness}
          </p>
        )}
        {/* The player's lines and veils, for the staff running the game. */}
        <LinesVeilsNote
          value={reference?.lines_veils}
          who={view.player_name}
          className="mt-1 text-xs"
        />
      </div>
      <p className="text-right text-xs text-mist">
        {view.kind === "npc" ? "NPC" : view.player_name}
        <br />
        {view.game ? `Game ${view.game.number}` : "First game"}
      </p>
    </section>
  );
}

function Panel({
  title,
  actions,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-ash bg-dusk p-3">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-base text-gold">{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  );
}

/** A big round button for one thumb; a smaller one in the strip under the tabs. */
export function TapButton({
  label,
  children,
  onClick,
  disabled,
  tone = "plain",
  small,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** Filled red only for spending Blood and Willpower; outlined red for a rare, serious change. */
  tone?: "plain" | "blood" | "outline";
  small?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "grid place-items-center rounded-full border px-3 font-semibold transition-colors active:scale-95 tap-off",
        small ? "h-10 min-w-10 text-base" : "h-12 min-w-12 text-lg",
        tone === "blood"
          ? "border-blood bg-blood text-parchment hover:bg-blood-bright"
          : tone === "outline"
            ? "border-blood/70 bg-night text-blood-bright hover:bg-blood/15"
            : "border-line bg-night text-parchment hover:border-mist",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Boxes to the tracker's most, filled up to its value, to see at a glance. Only
 * the − and + buttons change it, so a thumb brushing a box changes nothing.
 */
export function BoxTracker({
  title,
  tracker,
  value,
  most,
  hint,
  record,
  small,
  spendIsUp,
  extra,
  warning,
  loud,
}: {
  title: string;
  tracker: string;
  value: number;
  most: number;
  hint?: string;
  record: RecordTap;
  small?: boolean;
  /** Beast traits are gained rather than spent: "+" adds one. */
  spendIsUp?: boolean;
  /** Another button beside − and + (Feed, by Blood). */
  extra?: ReactNode;
  /** What the count brings (Beast traits), under the boxes. */
  warning?: ReactNode;
  /** Spending is the everyday tap (Blood, Willpower): "−" is filled red. Otherwise the harmful button is outlined. */
  loud?: boolean;
}) {
  const down = () => record({ tracker, amount: -1, label: title });
  const up = () => record({ tracker, amount: 1, label: title });
  return (
    <Panel
      title={title}
      actions={
        <span
          className="font-display text-2xl text-parchment"
          aria-label={`${title}: ${value} of ${most}`}
        >
          {value}
          <span className="text-base text-mist"> / {most}</span>
        </span>
      }
    >
      {/* The count beside the title says the same for a screen reader. Blood kept past
          the pool (#854: Mantle of Sutekh) shows as boxes beyond it, outlined, until it goes. */}
      <div className="flex flex-wrap gap-1.5" aria-hidden="true">
        {Array.from({ length: Math.max(most, value) }, (_, i) => (
          <span
            key={i}
            className={cx(
              "rounded-md border transition-colors",
              small ? "h-9 w-9" : "h-10 w-10",
              i >= most
                ? "border-dashed border-blood bg-blood/40"
                : i < value
                  ? tracker === "blood"
                    ? "border-blood bg-blood"
                    : "border-gold/70 bg-gold/70"
                  : "border-line bg-night",
            )}
          />
        ))}
      </div>
      {warning}
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-xs text-mist">{hint}</span>
        <span className="flex gap-2">
          {extra}
          <TapButton
            label={spendIsUp ? `Remove a ${title} point` : `Spend ${title}`}
            onClick={down}
            disabled={value <= 0}
            tone={spendIsUp ? "plain" : loud ? "blood" : "outline"}
          >
            −
          </TapButton>
          <TapButton
            label={spendIsUp ? `Gain a ${title} point` : `Restore ${title}`}
            onClick={up}
            disabled={value >= most}
            tone={spendIsUp ? "outline" : "plain"}
          >
            +
          </TapButton>
        </span>
      </div>
    </Panel>
  );
}

/**
 * Healthy, Injured and Incapacitated boxes, filled in the order damage came. A
 * form's extra levels follow the sheet's own, outlined in gold, and go (with the
 * damage in them) when the form ends.
 */
export function HealthTracker({
  view,
  record,
}: {
  view: PlayView;
  record: RecordTap;
}) {
  const marks = view.health.marks;
  const total = healthMost(view);
  const all = boxes(view).map((box, i) => ({ ...box, mark: marks[i] }));
  const has = (kind: Damage) => marks.includes(kind);
  const damage = (kind: Damage, amount: number) =>
    record({
      tracker: "health",
      amount,
      damage: kind,
      label: amount > 0 ? `${kind} damage` : `heal ${kind}`,
    });
  const extra = view.powers.filter((p) => p.on && p.health.length > 0);
  return (
    <Panel title="Health">
      <ul className="flex flex-col gap-2">
        {view.health.levels.map((level) => (
          <li
            key={level.name}
            className="flex items-center justify-between gap-2"
          >
            <span className="w-28 text-sm">{level.name}</span>
            <span className="flex flex-1 flex-wrap justify-end gap-1.5">
              {all
                .filter((b) => b.level === level.name)
                .map((b, i) => (
                  <span
                    key={i}
                    aria-label={`${b.mark ? `${b.mark} damage` : "unmarked"}${b.from ? ", from the form" : ""}`}
                    className={cx(
                      "grid h-9 w-9 place-items-center rounded-md border text-lg leading-none",
                      b.mark === "aggravated"
                        ? "border-blood bg-blood text-parchment"
                        : b.mark === "normal"
                          ? "border-mist bg-ash text-parchment"
                          : "border-line bg-night",
                      b.from &&
                        "border-dashed outline-2 outline-offset-1 outline-gold/70 outline-dashed",
                    )}
                  >
                    {b.mark === "aggravated"
                      ? "✕"
                      : b.mark === "normal"
                        ? "/"
                        : ""}
                  </span>
                ))}
            </span>
          </li>
        ))}
      </ul>
      {extra.map((p) => (
        <p key={p.key} className="mt-2 text-xs text-gold">
          {p.health.map((h) => `+${h.boxes} ${h.level}`).join(", ")} from{" "}
          {p.name}: they go when it ends, with any damage in them.
        </p>
      ))}
      {countedOptions(view)
        .filter((o) => o.health.length > 0)
        .map((o) => (
          <p key={o.key} className="mt-2 text-xs text-gold">
            {o.health.map((h) => `+${h.boxes} ${h.level}`).join(", ")} from{" "}
            {o.power.name}: {o.name}: they go when it's dropped or the power
            ends, with any damage in them.
          </p>
        ))}
      {incapacitated(view) && (
        <p className="mt-2 rounded-md border border-blood/60 bg-blood/15 px-3 py-2 text-sm">
          {view.health.stamina_focus
            ? "Incapacitated, but a Stamina focus spares you the penalty."
            : "Incapacitated characters lose their simple action."}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button
          variant="danger"
          className="min-h-12"
          disabled={marks.length >= total}
          onClick={() => damage("normal", 1)}
        >
          + Normal
        </Button>
        <Button
          variant="danger"
          className="min-h-12"
          disabled={marks.length >= total}
          onClick={() => damage("aggravated", 1)}
        >
          + Aggravated
        </Button>
        <Button
          variant="secondary"
          className="min-h-12"
          disabled={!has("normal")}
          onClick={() => damage("normal", -1)}
        >
          Heal normal
        </Button>
        <Button
          variant="secondary"
          className="min-h-12"
          disabled={!has("aggravated")}
          onClick={() => damage("aggravated", -1)}
        >
          Heal aggravated
        </Button>
      </div>
    </Panel>
  );
}

/** Uses a game: backgrounds, merits and powers the rules limit, and the player's own counters, added from a form kept folded. */
function Expendables({
  view,
  record,
  quickNotes,
  setQuickNotes,
  online,
  onChange,
}: {
  view: PlayView;
  record: RecordTap;
  quickNotes: boolean;
  setQuickNotes: (on: boolean) => void;
  online: boolean;
  onChange: (view: PlayView) => Promise<void>;
}) {
  const path = { params: { path: { character_id: view.character_id } } };
  const [form, setForm] = useState({ name: "", uses: 3 });
  const [adding, setAdding] = useState(false);
  const add = useAction(async () => {
    await onChange(
      await unwrap(
        api.POST("/api/characters/{character_id}/play/counters", {
          ...path,
          body: form,
        }),
      ),
    );
    setForm({ name: "", uses: 3 });
    setAdding(false);
  });
  const remove = useAction(async (counterId: string) =>
    onChange(
      await unwrap(
        api.DELETE(
          "/api/characters/{character_id}/play/counters/{counter_id}",
          {
            params: {
              path: { character_id: view.character_id, counter_id: counterId },
            },
          },
        ),
      ),
    ),
  );
  return (
    <Panel
      title="Uses this game"
      actions={
        <label className="flex min-h-10 items-center gap-2 text-sm text-mist">
          <input
            type="checkbox"
            className="h-5 w-5 accent-[var(--color-gold)]"
            checked={quickNotes}
            onChange={(e) => setQuickNotes(e.target.checked)}
          />
          Quick notes
        </label>
      }
    >
      {view.expendables.length === 0 && (
        <EmptyState title="Nothing on this sheet is limited to so many uses a game.">
          Count anything else with Add a counter, below.
        </EmptyState>
      )}
      <ul className="divide-y divide-ash">
        {view.expendables.map((e) => (
          <ExpendableRow
            key={e.key}
            item={e}
            record={record}
            onRemove={
              e.counter_id && online
                ? () => remove.mutate(e.counter_id!)
                : undefined
            }
          />
        ))}
      </ul>
      {!adding && (
        <Button
          variant="ghost"
          className="mt-1 min-h-10 px-0"
          onClick={() => setAdding(true)}
        >
          + Add a counter
        </Button>
      )}
      {adding && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2 border-t border-ash pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(undefined);
          }}
        >
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-mist">
            Your own counter
            <Input
              placeholder="Fetish charges"
              value={form.name}
              required
              maxLength={80}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-mist">
            Uses
            <Input
              type="number"
              min={1}
              max={99}
              required
              value={form.uses}
              onChange={(e) =>
                setForm({ ...form, uses: Number(e.target.value) })
              }
              className="w-20"
            />
          </label>
          <Button
            type="submit"
            variant="secondary"
            disabled={!online || add.isPending}
          >
            Add counter
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setAdding(false)}
          >
            Cancel
          </Button>
          {!online && (
            <span className="w-full text-xs text-mist">
              Adding a counter needs a connection.
            </span>
          )}
        </form>
      )}
      <ErrorText error={add.error ?? remove.error} />
    </Panel>
  );
}

function ExpendableRow({
  item,
  record,
  onRemove,
}: {
  item: ExpendableOut;
  record: RecordTap;
  onRemove?: () => void;
}) {
  const label = item.detail ? `${item.name}: ${item.detail}` : item.name;
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-parchment">{label}</p>
        <p className="text-xs text-mist">
          {item.group} · {item.left} of {item.uses} left
          {item.owed > 0 && ` · ${item.owed} spent at earlier games this month`}
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="ml-2 underline hover:text-parchment"
              aria-label={`Remove the counter ${label}`}
            >
              remove
            </button>
          )}
        </p>
      </div>
      {/* Influence comes back only by undoing its spend, which takes it off the influence log too. */}
      {!item.influence && (
        <TapButton
          label={`Restore ${label}`}
          onClick={() => record({ tracker: item.key, amount: 1, label })}
          disabled={item.left >= item.uses}
        >
          +
        </TapButton>
      )}
      <Button
        className="min-h-12 min-w-20"
        onClick={() => record({ tracker: item.key, amount: -1, label })}
        disabled={item.left <= 0}
        aria-label={`Use ${label}`}
      >
        Use
      </Button>
    </li>
  );
}

/** A one-line note for a spend, in quick note mode; skipping it spends all the same. */
function NoteSheet({
  change,
  onSave,
  onCancel,
}: {
  change: Change;
  onSave: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState("");
  return (
    <div
      className="fixed inset-x-0 bottom-0 z-20 border-t border-gold/50 bg-dusk p-4 shadow-2xl"
      role="dialog"
      aria-label="Note for this spend"
    >
      <form
        className="mx-auto flex max-w-3xl flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(note);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          What was {change.label} for? (optional)
          {/* No autofocus: the keyboard comes up only for a player who wants to type. */}
          <Input
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="got the Prince's itinerary"
          />
        </label>
        <div className="flex gap-2">
          <Button type="submit" className="min-h-12 flex-1">
            {note.trim() ? "Save" : "Skip the note"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-12"
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}

type Fields = { specialization: string; action: string; purpose: string };

/** The specialisation, action and purpose of an influence spend. Only actions the character can reach are offered. */
function DetailFields({
  standing,
  fields,
  onChange,
}: {
  standing: InfluenceStandingOut;
  fields: Fields;
  onChange: (fields: Fields) => void;
}) {
  const actions = offered(standing, fields.specialization);
  const action = standing.actions.find((a) => a.key === fields.action);
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Specialisation
          <Select
            value={fields.specialization}
            onChange={(e) => {
              const specialization = e.target.value;
              // An action out of reach without the specialisation is chosen again.
              const kept = offered(standing, specialization).some(
                (a) => a.key === fields.action,
              );
              onChange({
                ...fields,
                specialization,
                action: kept ? fields.action : "",
              });
            }}
          >
            <option value="">None</option>
            {standing.held.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Action
          <Select
            value={fields.action}
            onChange={(e) => onChange({ ...fields, action: e.target.value })}
          >
            <option value="">Choose…</option>
            {actions.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {reachNote(standing, fields.specialization, action) && (
        <p className="text-xs text-mist">
          {reachNote(standing, fields.specialization, action)}
        </p>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Purpose
        <Input
          maxLength={300}
          value={fields.purpose}
          onChange={(e) => onChange({ ...fields, purpose: e.target.value })}
          placeholder="To secure the Weather"
        />
      </label>
    </>
  );
}

function asDetails(fields: Fields): InfluenceDetailsIn {
  return {
    specialization: fields.specialization,
    action: fields.action,
    purpose: fields.purpose.trim(),
  };
}

/**
 * Spending influence: what it was for, for the troupe's influence log, and how
 * many uses it took. Skip details spends it all the same, logged as needing
 * them, so a loud room never waits on typing.
 */
function InfluenceSheet({
  standing,
  left,
  onSave,
  onCancel,
}: {
  standing: InfluenceStandingOut;
  left: number;
  onSave: (details: InfluenceDetailsIn | null, times: number) => void;
  onCancel: () => void;
}) {
  const [fields, setFields] = useState<Fields>({
    specialization: "",
    action: "",
    purpose: "",
  });
  const [times, setTimes] = useState(1);
  const type = TYPE_NAMES[standing.type];
  const ready = !!fields.action && !!fields.purpose.trim();
  return (
    <div
      className="fixed inset-x-0 bottom-0 z-20 max-h-[90vh] overflow-y-auto border-t border-gold/50 bg-dusk p-4 shadow-2xl"
      role="dialog"
      aria-label={`Spend ${type} influence`}
    >
      <form
        className="mx-auto flex max-w-3xl flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onSave(asDetails(fields), times);
        }}
      >
        <p className="text-sm font-medium">Spend {type} influence</p>
        <DetailFields
          standing={standing}
          fields={fields}
          onChange={setFields}
        />
        <label className="flex items-center gap-2 text-sm">
          Times
          <Input
            type="number"
            className="w-20"
            min={1}
            max={Math.max(1, left)}
            value={times}
            onChange={(e) =>
              setTimes(
                Math.min(
                  Math.max(1, Number(e.target.value) || 1),
                  Math.max(1, left),
                ),
              )
            }
          />
          <span className="text-xs text-mist">
            {left === 1 ? "1 use left" : `${left} uses left`}
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-12 flex-1" disabled={!ready}>
            Spend
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="min-h-12"
            onClick={() => onSave(null, times)}
          >
            Skip details
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-12"
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Adding or changing a spend's details from the game's log, until the game ends. */
function DetailsLater({
  view,
  entry,
  onDone,
  onChange,
}: {
  view: Shown;
  entry: ShownEntry;
  onDone: () => void;
  onChange: (view: PlayView) => Promise<void>;
}) {
  const spent = entry.influence!;
  const standing = view.influence.find((s) => s.type === spent.type);
  const [fields, setFields] = useState<Fields>({
    specialization: spent.specialization,
    action: spent.action_key ?? "",
    purpose: spent.purpose,
  });
  const save = useAction(async () => {
    const data = await unwrap(
      api.PUT("/api/characters/{character_id}/play/taps/{tap_id}/influence", {
        params: { path: { character_id: view.character_id, tap_id: entry.id } },
        body: asDetails(fields),
      }),
    );
    await onChange(data);
    onDone();
  });
  if (!standing) return null;
  const type = TYPE_NAMES[standing.type];
  return (
    <div
      className="fixed inset-x-0 bottom-0 z-20 max-h-[90vh] overflow-y-auto border-t border-gold/50 bg-dusk p-4 shadow-2xl"
      role="dialog"
      aria-label={`Details of ${spent.short_id}`}
    >
      <form
        className="mx-auto flex max-w-3xl flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <p className="text-sm font-medium">
          {type} influence spent
          {spent.times > 1 ? `, ${spent.times} times` : ""} ({spent.short_id})
        </p>
        <DetailFields
          standing={standing}
          fields={fields}
          onChange={setFields}
        />
        <div className="flex gap-2">
          <Button
            type="submit"
            className="min-h-12 flex-1"
            disabled={!fields.action || save.isPending}
          >
            Save
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-12"
            onClick={onDone}
          >
            Cancel
          </Button>
        </div>
        <ErrorText error={save.error} />
      </form>
    </div>
  );
}

export function Notes({ add }: { add: (note: string) => void }) {
  const [note, setNote] = useState("");
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!note.trim()) return;
        add(note);
        setNote("");
      }}
    >
      <Input
        aria-label="A note for this game"
        placeholder="A note for this game…"
        maxLength={300}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="min-w-0 flex-1"
      />
      <Button type="submit" variant="secondary" disabled={!note.trim()}>
        Add note
      </Button>
    </form>
  );
}

export function LogEntries({
  log,
  onDetails,
}: {
  log: ShownEntry[];
  onDetails?: (entry: ShownEntry) => void;
}) {
  const dates = useDates();
  if (log.length === 0)
    return <Empty>Nothing yet. Every tap shows here, newest first.</Empty>;
  return (
    <ol className="divide-y divide-ash text-sm">
      {log.map((e) => (
        <li key={e.id} className="flex gap-3 py-1.5">
          <time
            className="w-16 shrink-0 text-xs text-mist"
            dateTime={e.happened_at}
          >
            {dates.time(e.happened_at)}
          </time>
          <div className="min-w-0 flex-1">
            <p className={cx(e.undone && "text-mist line-through")}>
              {e.text}
              {e.pending && (
                <span className="ml-2 text-xs text-gold">waiting</span>
              )}
            </p>
            {e.note && (
              <p className={cx("text-mist", e.undone && "line-through")}>
                “{e.note}”
              </p>
            )}
            {e.by_staff && (
              <p className="text-xs text-mist">by {e.actor_name}</p>
            )}
            {e.influence && !e.undone && onDetails && (
              <button
                type="button"
                className="text-xs text-mist underline hover:text-parchment"
                onClick={() => onDetails(e)}
              >
                {e.influence.needs_details
                  ? `Add details to ${e.influence.short_id}`
                  : `Edit details of ${e.influence.short_id}`}
              </button>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The game's log, with Undo for its last tap unless the page has Undo of its own (the Play View's header). */
export function GameLog({
  view,
  undo,
  onDetails,
}: {
  view: Shown;
  undo?: (entry: ShownEntry) => void;
  onDetails?: (entry: ShownEntry) => void;
}) {
  const last = latestUndoable(view.log);
  // Undoing a spend takes its entry off the influence log; if staff have changed it there, ask first.
  const [checking, setChecking] = useState<ShownEntry | null>(null);
  return (
    <Panel
      title="This game"
      actions={
        undo && (
          <UndoLast
            last={last}
            undo={(entry) =>
              entry.influence?.changed_by_staff
                ? setChecking(entry)
                : undo(entry)
            }
          />
        )
      }
    >
      {checking && undo && (
        <UndoCheck
          entry={checking}
          className="mb-3"
          onUndo={() => {
            undo(checking);
            setChecking(null);
          }}
          onKeep={() => setChecking(null)}
        />
      )}
      <LogEntries log={view.log} onDetails={onDetails} />
    </Panel>
  );
}

/** Asked before undoing a spend whose influence log entry staff have changed since. */
function UndoCheck({
  entry,
  className,
  onUndo,
  onKeep,
}: {
  entry: ShownEntry;
  className?: string;
  onUndo: () => void;
  onKeep: () => void;
}) {
  return (
    <div
      className={cx(
        "flex flex-col gap-2 rounded-md border border-blood/60 bg-blood/15 p-3 text-sm",
        className,
      )}
      role="alertdialog"
      aria-label="Undo a changed spend"
    >
      <p>
        Staff have changed {entry.influence?.short_id} in the influence log
        since it was spent. Undoing it takes it off the log, with their changes.
      </p>
      <div className="flex gap-2">
        <Button variant="danger" onClick={onUndo}>
          Undo anyway
        </Button>
        <Button variant="ghost" onClick={onKeep}>
          Keep it
        </Button>
      </div>
    </div>
  );
}

export function ResetGame({
  view,
  sync,
  onReset,
}: {
  view: Shown;
  sync: Sync;
  onReset: (view: PlayView) => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const reset = useAction(async () => {
    const data = await unwrap(
      api.POST("/api/characters/{character_id}/play/reset", {
        params: { path: { character_id: view.character_id } },
        body: { game_id: view.game?.id ?? null },
      }),
    );
    await onReset(data);
    setAsking(false);
  });
  const ready = sync.online && sync.waiting === 0;
  return (
    <section className="rounded-lg border border-ash p-3">
      {asking ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            Put every tracker back for the next game?{" "}
            {view.vitae
              ? `Vitae stays at ${view.blood.value}, as only drinking refills it, and the rest of the pool is human Blood again`
              : `${view.blood_name} to ${view.blood.start}`}
            {view.willpower.most > 0 &&
              `, Willpower to ${view.willpower.start}`}
            , health clear and every use back.
            {showsDerangements(view) &&
              ` Derangement traits stay at ${view.derangements.value}.`}{" "}
            This game's log is kept.
          </p>
          <div className="flex gap-2">
            <Button
              variant="danger"
              className="min-h-12 flex-1"
              disabled={reset.isPending || !ready}
              onClick={() => reset.mutate(undefined)}
            >
              Reset for next game
            </Button>
            <Button
              variant="ghost"
              className="min-h-12"
              onClick={() => setAsking(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="secondary"
          className="min-h-12 w-full"
          onClick={() => setAsking(true)}
          disabled={!ready}
        >
          Reset for next game…
        </Button>
      )}
      {!ready && (
        <p className="mt-2 text-xs text-mist">
          Resetting waits until every tap is saved.
        </p>
      )}
      <ErrorText error={reset.error} />
    </section>
  );
}

/** Games already over, each with its log, kept for the next downtime. */
export function PastGames({
  characterId,
  current,
}: {
  characterId: string;
  current: string | undefined;
}) {
  const games = useQuery({
    queryKey: ["play-games", characterId, current],
    queryFn: () =>
      unwrap(
        api.GET("/api/characters/{character_id}/play/games", {
          params: { path: { character_id: characterId } },
        }),
      ),
  });
  if (!games.data?.length) return null;
  return (
    <Panel title="Past games">
      <ul className="divide-y divide-ash">
        {games.data.map((g) => (
          <PastGame key={g.id} characterId={characterId} game={g} />
        ))}
      </ul>
    </Panel>
  );
}

function PastGame({
  characterId,
  game,
}: {
  characterId: string;
  game: GameOut;
}) {
  const [open, setOpen] = useState(false);
  const dates = useDates();
  const log = useQuery({
    queryKey: ["play-game", game.id],
    queryFn: () =>
      unwrap(
        api.GET("/api/characters/{character_id}/play/games/{game_id}", {
          params: { path: { character_id: characterId, game_id: game.id } },
        }),
      ),
    enabled: open,
  });
  const taps = game.taps === 1 ? "1 tap" : `${game.taps} taps`;
  const notes = game.notes === 1 ? "1 note" : `${game.notes} notes`;
  return (
    <li className="py-1">
      <button
        type="button"
        className="flex min-h-10 w-full items-center justify-between gap-2 text-left text-sm"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <span>
          Game {game.number} · {dates.date(game.started_at)}
        </span>
        <span className="text-xs text-mist">
          {taps}, {notes} {open ? "▴" : "▾"}
        </span>
      </button>
      {open &&
        (log.data ? <LogEntries log={log.data.log} /> : <Loader compact />)}
    </li>
  );
}
