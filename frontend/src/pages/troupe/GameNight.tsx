import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { Attendee, GameNight, XpLine } from "../../api/types";
import { ActionMenu, MenuItem, MenuLink } from "../../components/ActionMenu";
import { atGameCrumbs, Breadcrumb } from "../../components/Breadcrumb";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { SectionLabel } from "../../components/Headings";
import { QrCode } from "../../components/QrCode";
import { useToast } from "../../components/Toast";
import { Badge, Button, Card, ErrorText, Field, Input, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { useTitle } from "../../title";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { catchUpExtra, caughtUpLine, extraText } from "./catchUp";
import { attendeeStatus, checkInUrl, names, spacedCode } from "./checkin";
import { BOOK_MONTHLY, figureFor, NO_CHOICE, signed, usesLeft, type Choice } from "./gameXp";
import { ContentWarningsCard } from "./ContentWarnings";
import { VenueCard, VenueOffersCard } from "./GameVenue";
import { PAYMENTS_NOTE } from "./GameXpSettings";
import { capAward, heldLine } from "./xpAwards";
import { Stepper } from "./XpAwardsTab";

/**
 * One game's night, for the troupe's running staff (issue #421): check-in at the
 * door with its code and QR code, who came (checked in or out by hand), and the
 * game's XP for everyone there in one go: the same for each, or by the troupe's game
 * XP chart, with absentee games and adjustments (issue #438). And where it is held,
 * with what an Elysium gives those there (issue #1379). And its content warnings,
 * with whose lines or veils they touch among those there (issue #1380).
 */
export function GameNightPage({ troupeId }: { troupeId: string }) {
  const { gameId = "" } = useParams();
  const dates = useDates();
  // The troupe page's own query, for the breadcrumb's name: already loaded.
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  const named = useRef<HTMLHeadingElement>(null);
  const night = useQuery({
    queryKey: ["game-night", gameId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/games/{game_id}/night", { params: { path: { troupe_id: troupeId, game_id: gameId } } })),
  });
  // Named from its heading once it's drawn, so the part sits after the troupe's.
  useTitle(night.data ? "Game night" : null, named);
  const loaded = useLoaded(night);
  if (loaded.instead) return loaded.instead;
  const n = loaded.data;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        {/* On a phone the way back is a chip, kept a little apart from the heading under it (#1325). */}
        <Breadcrumb crumbs={atGameCrumbs(troupeId, troupe.data?.name)} className="max-sm:mb-1" />
        <h2 ref={named} className="font-display text-xl text-gold">
          Game night
        </h2>
        <time dateTime={n.starts_at} className="text-sm text-parchment">
          {dates.game(n.starts_at, n.ends_at)}
        </time>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <DoorCard night={n} />
        <VenueCard night={n} />
        <ContentWarningsCard night={n} />
        <AttendanceCard night={n} />
        <VenueOffersCard night={n} />
        {n.can_award && <AwardCard night={n} />}
      </div>
    </div>
  );
}

function usePath(night: GameNight) {
  return { params: { path: { troupe_id: night.troupe_id, game_id: night.id } } };
}

/** Check-in at the door: open it, show its code and QR code, make a new code, close it. */
function DoorCard({ night }: { night: GameNight }) {
  const dates = useDates();
  const toast = useToast();
  const path = usePath(night);
  const [showing, setShowing] = useState(false);
  const open = useAction(
    async (fresh: boolean) => {
      await unwrap(api.PUT("/api/troupes/{troupe_id}/games/{game_id}/checkin", path));
      toast({ message: fresh ? "New code made. The old one no longer works." : "Check-in is open." });
    },
    [["game-night", night.id]],
  );
  const close = useAction(
    async () => {
      await unwrap(api.DELETE("/api/troupes/{troupe_id}/games/{game_id}/checkin", path));
      toast({ message: "Check-in closed. You can still check people in by hand." });
    },
    [["game-night", night.id]],
  );
  const over = new Date(night.ends_at) <= new Date();
  const { code } = night.checkin;
  const url = code ? checkInUrl(window.location.origin, code) : "";
  const typeAt = `${window.location.host}/check-in`;

  return (
    <Card title="Check-in at the door" className="md:col-span-2">
      {code ? (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <QrCode text={url} label={`QR code for check-in, code ${spacedCode(code)}`} className="w-48 self-center sm:self-start" />
          <div className="flex flex-col gap-3 text-sm">
            <p>
              <span className="text-mist">Code</span>
              <br />
              <span className="font-mono text-3xl tracking-widest text-parchment" aria-label={`Code ${code.split("").join(" ")}`}>
                {spacedCode(code)}
              </span>
            </p>
            <p className="text-mist">
              Players scan it with their phone's camera, or type the code at <span className="text-parchment">{typeAt}</span>, then pick who they're playing. Their
              night starts on the Play View. They can also tap Check in on the troupe's About tab.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => setShowing(true)}>
                Show at the door
              </Button>
              <Button type="button" variant="secondary" disabled={open.isPending} onClick={() => open.mutate(true)}>
                New code
              </Button>
              <Button type="button" variant="ghost" disabled={close.isPending} onClick={() => close.mutate(undefined)}>
                Close check-in
              </Button>
            </div>
          </div>
          <Dialog title="Check in" open={showing} onClose={() => setShowing(false)} phoneFull>
            <div className="flex flex-col items-center gap-4 text-center">
              <QrCode text={url} label={`QR code for check-in, code ${spacedCode(code)}`} className="w-full max-w-80" />
              <p className="font-mono text-4xl tracking-widest text-parchment">{spacedCode(code)}</p>
              <p className="text-sm text-mist">
                Scan with your phone's camera, or go to <span className="text-parchment">{typeAt}</span> and type the code.
              </p>
            </div>
          </Dialog>
        </div>
      ) : night.xp.amount !== null ? (
        <p className="text-sm text-mist">Check-in closed when the game's XP was awarded.</p>
      ) : over ? (
        <p className="text-sm text-mist">This game is over. You can still check characters in by hand, for the record.</p>
      ) : night.checkin.can_open ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-mist">
            Opening check-in gives the door a code and a QR code. Players scan it, or tap Check in on the troupe's About tab, and pick who they're playing. Their night starts
            on the Play View: Willpower full after a day's rest, and Blood as the troupe's settings say.
          </p>
          <Button type="button" className="self-start" disabled={open.isPending} onClick={() => open.mutate(false)}>
            Open check-in
          </Button>
        </div>
      ) : (
        <p className="text-sm text-mist">Check-in opens {dates.deadline(night.checkin.opens_at)}, 12 hours before the game starts.</p>
      )}
      <ErrorText error={open.error ?? close.error} />
    </Card>
  );
}

/** Who came, each checked out by hand if need be, and anyone else checked in by hand or (where the troupe records them) marked absentee. */
function AttendanceCard({ night }: { night: GameNight }) {
  const toast = useToast();
  const path = usePath(night);
  const [chosen, setChosen] = useState("");
  const [rested, setRested] = useState(true);
  const awarded = night.xp.amount !== null;
  const notYet = new Date(night.checkin.opens_at) > new Date();
  const started = new Date(night.starts_at) <= new Date();
  const absentee = night.game_xp.absentee;
  const chosenOther = night.others.find((o) => o.character_id === chosen);
  const checkIn = useAction(
    async () => {
      const done = await unwrap(api.POST("/api/troupes/{troupe_id}/games/{game_id}/attendance", { ...path, body: { character_id: chosen, rested } }));
      toast({ message: `Checked in: ${done.character_name}` });
      setChosen((now) => kept(now, chosen, ""));
      setRested((now) => kept(now, rested, true));
    },
    [["game-night", night.id]],
  );
  const checkOut = useAction(
    async ({ id, name }: { id: string; name: string }) => {
      await unwrap(
        api.DELETE("/api/troupes/{troupe_id}/games/{game_id}/attendance/{character_id}", {
          params: { path: { ...path.params.path, character_id: id } },
        }),
      );
      toast({ message: `Checked out: ${name}` });
    },
    [["game-night", night.id]],
  );
  const markAbsentee = useAction(
    async ({ id, on }: { id: string; on: boolean }) => {
      const params = { params: { path: { ...path.params.path, character_id: id } } };
      const done = await unwrap(
        on ? api.PUT("/api/troupes/{troupe_id}/games/{game_id}/absentee/{character_id}", params) : api.DELETE("/api/troupes/{troupe_id}/games/{game_id}/absentee/{character_id}", params),
      );
      toast({ message: on ? `Marked absentee: ${done.character_name}` : `No longer absentee: ${done.character_name}` });
      if (on) setChosen((now) => kept(now, id, ""));
    },
    [["game-night", night.id]],
  );

  return (
    <Card title={`Who came (${night.attendees.length})`} className="md:col-span-2">
      <div className="flex flex-col gap-4">
        {night.attendees.length === 0 ? (
          <EmptyState title="Nobody has checked in yet.">Characters show here as their players check in, or as you check them in below.</EmptyState>
        ) : (
          <AttendeeTable
            label="Checked in"
            people={night.attendees}
            actions={(a) => (
              <>
                <MenuItem disabled={awarded || checkOut.isPending} onSelect={() => checkOut.mutate({ id: a.character_id, name: a.character_name })}>
                  Check out
                </MenuItem>
                {attendeeStatus(a) && a.status_tab && <MenuLink to={statusLink(a)}>{a.status_to_choose ? "Choose status" : "Edit status"}</MenuLink>}
              </>
            )}
          />
        )}
        {night.absentees.length > 0 && (
          <section aria-labelledby="absentees" className="flex flex-col gap-1">
            <SectionLabel id="absentees">
              Absentee ({night.absentees.length})
            </SectionLabel>
            <AttendeeTable
              label="Absentee"
              people={night.absentees}
              absentee
              actions={(a) => (
                <MenuItem disabled={awarded || markAbsentee.isPending} onSelect={() => markAbsentee.mutate({ id: a.character_id, on: false })}>
                  Take back the absentee game
                </MenuItem>
              )}
            />
          </section>
        )}
        {awarded ? (
          <p className="text-xs text-mist">The game's XP has been awarded, so who came is settled. Correct a character's award from its Experience tab.</p>
        ) : notYet ? null : night.others.length === 0 ? (
          night.attendees.length > 0 && <p className="text-xs text-mist">Everyone in the troupe is checked in.</p>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (chosen) checkIn.mutate(undefined);
            }}
          >
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-60 flex-1">
                <Field label={absentee ? "Check someone in by hand, or mark them absentee" : "Check someone in by hand"}>
                  <Select value={chosen} onChange={(e) => setChosen(e.target.value)}>
                    <option value="">Choose a character…</option>
                    {night.others.map((o) => (
                      <option key={o.character_id} value={o.character_id}>
                        {o.character_name} ({o.player_name})
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Button type="submit" variant="secondary" disabled={!chosen || checkIn.isPending}>
                Check in
              </Button>
              {absentee && started && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!chosenOther?.home || markAbsentee.isPending}
                  onClick={() => markAbsentee.mutate({ id: chosen, on: true })}
                >
                  Mark absentee
                </Button>
              )}
              {absentee && started && chosenOther && !chosenOther.home && <span className="self-center text-xs text-mist">A visitor's home troupe awards its XP.</span>}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={rested} onChange={(e) => setRested(e.target.checked)} />
              Had a full day's rest
              <span className="text-xs text-mist">(Willpower starts full)</span>
            </label>
            {absentee && (
              <p className="text-xs text-mist">
                An absentee game is a game the character missed: it never counts as attended, and gets the chart's absentee XP. {PAYMENTS_NOTE}
              </p>
            )}
          </form>
        )}
        <ErrorText error={checkIn.error ?? checkOut.error ?? markAbsentee.error} />
      </div>
    </Card>
  );
}

/** Where staff choose or change an attendee's status for the night: its Play View's Status
 * tab, while its troupe has that on (#673). */
const statusLink = (a: Attendee) => `/play/characters/${a.character_id}?tab=status`;

/** A column shown only on a wide screen; on a narrow one it folds in under the name. */
const WIDE = "hidden lg:table-cell";

/**
 * Those checked in, or those marked absentee: a table on a wide screen, a card each on
 * a phone or a narrow window, with what staff can do behind each one's ⋯. Absentees
 * have no day's rest or status tonight to show. Status tonight shows where the troupe
 * fixes the source of abiding status at check-in (issue #441).
 */
function AttendeeTable({ label, people, absentee = false, actions }: { label: string; people: Attendee[]; absentee?: boolean; actions: (a: Attendee) => ReactNode }) {
  const statusColumn = !absentee && people.some((a) => attendeeStatus(a));
  return (
    <table aria-label={label} className="w-full border-y border-ash text-sm">
      <thead className="max-lg:sr-only">
        <tr className="border-b border-ash text-left text-xs text-mist">
          <th className="py-2 pr-3 font-normal">Character</th>
          <th className={`${WIDE} py-2 pr-3 font-normal`}>Home or visiting</th>
          <th className={`${WIDE} py-2 pr-3 font-normal`}>{absentee ? "Marked by" : "How"}</th>
          {!absentee && <th className={`${WIDE} py-2 pr-3 font-normal`}>Rested</th>}
          {statusColumn && <th className={`${WIDE} py-2 pr-3 font-normal`}>Status tonight</th>}
          <th className="py-2 font-normal">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-ash">
        {people.map((a) => {
          const how = absentee ? (a.by_staff ? "Absentee, by staff" : "Absentee, by its player") : a.by_staff ? "By hand" : "By its player";
          const status = attendeeStatus(a);
          const statusText = status && (a.status_to_choose && a.status_tab ? (
            <Link to={statusLink(a)} className="text-xs text-gold underline" aria-label={`Choose ${a.character_name}'s status`}>
              {status}
            </Link>
          ) : (
            <Badge tone="gold">{status}</Badge>
          ));
          return (
            <tr key={a.character_id}>
              <td className="py-2 pr-3 align-top">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <Link to={`/characters/${a.character_id}`} className="text-parchment hover:text-gold">
                    {a.character_name}
                  </Link>
                  <span className="text-xs text-mist">{a.player.display_name}</span>
                </span>
                {/* What the wide columns show, folded under the name: only what is out of the ordinary. */}
                <span className="mt-1 flex flex-wrap items-center gap-1 lg:hidden">
                  {!a.home && <Badge>Visiting</Badge>}
                  {absentee ? <Badge>{how}</Badge> : a.by_staff && <Badge>By hand</Badge>}
                  {a.rested === false && <Badge>No day's rest</Badge>}
                  {statusText}
                </span>
                <AttendeeConditions attendee={a} />
              </td>
              <td className={`${WIDE} py-2 pr-3 align-top`}>{a.home ? "Home" : <Badge>Visiting</Badge>}</td>
              <td className={`${WIDE} py-2 pr-3 align-top ${a.by_staff ? "" : "text-mist"}`}>{absentee ? (a.by_staff ? "Staff" : "Its player") : how}</td>
              {!absentee && (
                <td className={`${WIDE} py-2 pr-3 align-top`}>{a.rested === false ? <Badge>No day's rest</Badge> : a.rested ? <span className="text-mist">Yes</span> : null}</td>
              )}
              {statusColumn && <td className={`${WIDE} py-2 pr-3 align-top`}>{statusText}</td>}
              <td className="w-px py-1 text-right align-top">
                <ActionMenu label={`Actions for ${a.character_name}`} variant="ghost" menuClassName="w-56">
                  {actions(a)}
                </ActionMenu>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * The lasting conditions on someone checked in (#1372), hidden ones too, and those that
 * ended since the troupe's last game: for staff at the door to remind the player of.
 */
function AttendeeConditions({ attendee: a }: { attendee: Attendee }) {
  const conditions = a.conditions ?? [];
  if (conditions.length === 0) return null;
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  return (
    <ul aria-label={`${a.character_name}'s conditions`} className="mt-1 flex flex-col gap-0.5 text-xs">
      {conditions.map((c) => (
        <li key={c.id} className={c.ended ? "text-mist" : "text-gold"}>
          {c.name}
          {c.hidden && " (hidden)"}: {lower(c.standing)}
          {c.ended && ", just now"}
        </li>
      ))}
    </ul>
  );
}

/** "1 character", "3 characters". */
const plural = (n: number) => (n === 1 ? "1 character" : `${n} characters`);

/**
 * The game's XP for everyone there whose home this troupe is, once. Each character's
 * figure is the game's amount (and, for an absentee game, the absentee amount) or,
 * with a chart, its band's; then any adjustments ticked, and the monthly cap. Staff
 * can set any one figure by hand, with a reason. With nothing set, as the book has it:
 * the same for everyone, with the monthly warning. Each award is then held to the
 * troupe's XP ceiling (#1258), raised first by what the game adds to it, as Award XP
 * holds it. Where the troupe gives catch-up XP (#1235), staff see who gets it on top,
 * and how much, before they award.
 */
function AwardCard({ night }: { night: GameNight }) {
  const dates = useDates();
  const toast = useToast();
  const path = usePath(night);
  const settings = night.game_xp;
  const chart = settings.bands.length > 0;
  const [amount, setAmount] = useState(night.session_xp);
  const [absenteeAmount, setAbsenteeAmount] = useState(Math.max(0, night.session_xp - 1));
  const [reason, setReason] = useState(`Game, ${dates.dueDay(night.starts_at)}`);
  const [toRange, setToRange] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const lines = night.xp_lines;
  const visitors = night.attendees.filter((a) => !a.home).map((a) => a.character_name);
  const started = new Date(night.starts_at) <= new Date();
  const anyAbsentee = lines.some((l) => l.kind === "absentee");
  const choiceOf = (id: string) => choices[id] ?? NO_CHOICE;
  // The game's XP raises the ceiling first, when it adds to it; each award, after the
  // monthly cap or as set by hand, is then held to it.
  const rangeXp = toRange ? (chart ? (night.range_xp ?? 0) : amount) : 0;
  const ceiling = night.ceiling == null ? null : night.ceiling + rangeXp;
  const worked = lines.map((l) => {
    const found = figureFor(settings, l, { attended: amount, absentee: absenteeAmount }, choiceOf(l.character_id));
    const held = capAward(l.given ?? 0, found.amount, ceiling);
    return { line: l, ...found, asked: found.amount, amount: held.amount, held: held.held };
  });
  const heldBack = worked.reduce((sum, w) => sum + w.held, 0);
  // As the book has it: the same for everyone, so no per-character list, unless the ceiling holds some back.
  const plain = !chart && !settings.adjustments.length && !anyAbsentee && settings.cap !== "cap" && heldBack === 0;
  const total = worked.reduce((sum, w) => sum + w.amount, 0);
  const getting = worked.filter((w) => w.amount > 0);
  const past = settings.cap === "warn" ? worked.filter((w) => w.amount > 0 && w.line.month_xp + w.amount > night.monthly_xp).map((w) => w.line.character_name) : [];
  const unexplained = worked.find((w) => choiceOf(w.line.character_id).override !== null && !choiceOf(w.line.character_id).reason.trim());
  const book = settings.monthly_xp == null;
  // Catch-up XP comes last, from what each gets, against the ceiling with what the game adds to it.
  const catchUp = night.catch_up ?? null;
  const catchUps: Record<string, number> = Object.fromEntries(worked.map((w) => [w.line.character_id, catchUpExtra(catchUp, w.line.given ?? 0, w.amount, ceiling)]));
  const caught = worked.filter((w) => (catchUps[w.line.character_id] ?? 0) > 0).map((w) => ({ name: w.line.character_name, amount: catchUps[w.line.character_id] ?? 0 }));
  const choose = (id: string, change: Partial<Choice>) => {
    setChoices({ ...choices, [id]: { ...choiceOf(id), ...change } });
    setConfirming(false);
  };
  const award = useAction(
    async () => {
      const done = await unwrap(
        api.POST("/api/troupes/{troupe_id}/games/{game_id}/xp", {
          ...path,
          body: {
            amount,
            absentee_amount: chart ? null : absenteeAmount,
            reason,
            to_range: toRange,
            characters: Object.entries(choices)
              .filter(([, c]) => c.ticks.length || c.override !== null)
              .map(([id, c]) => ({ character_id: id, ticks: c.ticks, override: c.override, override_reason: c.reason })),
          },
        }),
      );
      toast({
        message:
          (plain ? `Awarded ${amount} XP to ${plural(done.characters)}.` : `Awarded ${done.total} XP in all to ${plural(done.characters)}.`) +
          (done.past_monthly.length ? ` ${names(done.past_monthly)} now ${done.past_monthly.length === 1 ? "has" : "have"} more than ${night.monthly_xp} XP earned in play this month.` : "") +
          (done.capped.length ? ` The monthly cap held some back from ${names(done.capped)}.` : "") +
          (done.held_back > 0 ? ` The XP ceiling of ${done.ceiling} held back ${done.held_back} XP: ${names(done.held.map((h) => `${h.character_name} ${h.held_back}`))}.` : "") +
          (done.caught_up.length ? ` ${caughtUpLine(done.caught_up.map((c) => ({ name: c.character_name, amount: c.amount })))}` : ""),
      });
    },
    [["game-night", night.id]],
    { done: () => setConfirming(false) },
  );
  const guidance = (
    <p className="text-xs text-mist">
      The book suggests {night.game_xp_low} to {night.game_xp_high} XP a game, and no more than 8 to {BOOK_MONTHLY} a month (MET: VtM core, p. 108).
      {!book && settings.cap !== "off" && ` This troupe's monthly figure is ${night.monthly_xp}.`}
    </p>
  );

  if (night.xp.amount !== null) return <Awarded night={night} />;

  return (
    <Card title="Award the game's XP" className="md:col-span-2">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (confirming) award.mutate(undefined);
          else setConfirming(true);
        }}
      >
        {guidance}
        {!started ? (
          <p className="text-sm text-mist">Award it once the game has started.</p>
        ) : lines.length === 0 ? (
          <EmptyState title="Nobody to award yet.">
            {visitors.length ? "Only visitors have checked in, and their home troupes award their XP." : "Everyone checked in whose home is this troupe gets the game's XP."}
          </EmptyState>
        ) : (
          <>
            {chart && <p className="text-sm">Each character's XP comes from the troupe's chart, by the XP it has earned in play.</p>}
            <div className="flex flex-wrap items-end gap-4">
              {chart ? null : (
                <>
                  <Field label="Everyone here gets">
                    <Stepper
                      label="XP for the game"
                      value={amount}
                      onChange={(n) => {
                        setAmount(Math.max(1, n));
                        setConfirming(false);
                      }}
                    />
                  </Field>
                  {anyAbsentee && (
                    <Field label="Absentees get">
                      <Stepper
                        label="XP for an absentee game"
                        value={absenteeAmount}
                        onChange={(n) => {
                          setAbsenteeAmount(Math.max(0, n));
                          setConfirming(false);
                        }}
                      />
                    </Field>
                  )}
                </>
              )}
              <div className="min-w-60 flex-1">
                <Field label="Note everyone gets" hint={chart || anyAbsentee ? "The reason on each character's XP history, with its attendance and band added." : "The reason on each character's XP history."}>
                  <Input
                    required
                    maxLength={500}
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                      setConfirming(false);
                    }}
                  />
                </Field>
              </div>
            </div>
            {plain ? (
              <p className="text-sm">
                {plural(lines.length)}: {names(lines.map((l) => l.character_name))}.
                {visitors.length > 0 && <span className="text-mist"> {names(visitors)} visiting: their home troupes award their XP.</span>}
              </p>
            ) : (
              <>
                <ul aria-label="Each character's XP" className="divide-y divide-ash border-y border-ash">
                  {worked.map((w) => (
                    <LineRow
                      key={w.line.character_id}
                      line={w.line}
                      night={night}
                      figure={w.figure}
                      amount={w.amount}
                      asked={w.asked}
                      capped={w.capped}
                      held={w.held}
                      ceiling={ceiling}
                      catchUp={catchUps[w.line.character_id] ?? 0}
                      choice={choiceOf(w.line.character_id)}
                      onChange={(change) => choose(w.line.character_id, change)}
                    />
                  ))}
                </ul>
                {visitors.length > 0 && <p className="text-sm text-mist">{names(visitors)} visiting: their home troupes award their XP.</p>}
              </>
            )}
            <p className="text-sm text-mist">
              {ceiling === null ? (
                <>
                  This troupe has set no XP ceiling, so nothing is capped{catchUp ? " and there is no catch-up XP" : ""}. Storytellers can set the floor and ceiling under{" "}
                  <Link to={`/troupes/${night.troupe_id}/setup/advancement`} className="text-gold hover:underline">
                    Setup › Advancement
                  </Link>
                  .
                </>
              ) : (
                `No character's award takes it past the troupe's XP ceiling of ${ceiling}` + (rangeXp > 0 ? ` (${night.ceiling} now, and the ${rangeXp} this game adds).` : ".")
              )}
            </p>
            {catchUp && ceiling !== null && (
              <p className="text-sm">
                {caught.length
                  ? `${caughtUpLine(caught)} A character more than ${catchUp.gap} XP below the ceiling gets ${extraText(catchUp)}, as an entry of its own, until it is within ${catchUp.gap}.`
                  : `Nobody here is more than ${catchUp.gap} XP below the ceiling after the game, so nobody gets catch-up XP.`}
              </p>
            )}
            {past.length > 0 && (
              <p role="alert" className="rounded-md border border-gold/50 px-3 py-2 text-sm text-gold">
                This takes {names(past)} past {night.monthly_xp} XP earned in play this month, more than {book ? "the book suggests" : "this troupe's monthly figure"}. You can still award it.
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={toRange}
                onChange={(e) => {
                  setToRange(e.target.checked);
                  setConfirming(false);
                }}
              />
              Also add to floor and ceiling
              {chart && <span className="text-xs text-mist">(the chart's figure for a character at the floor)</span>}
            </label>
            {unexplained && <p className="text-sm text-blood-bright">Say why {unexplained.line.character_name}'s XP is set by hand.</p>}
            <div className="flex flex-wrap items-center gap-3">
              {confirming ? (
                <>
                  <Button type="submit" disabled={award.isPending}>
                    {plain ? `Yes, award ${amount} XP to ${plural(lines.length)}` : `Yes, award ${total} XP to ${plural(getting.length)}`}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                    Back
                  </Button>
                </>
              ) : (
                <Button type="submit" disabled={!reason.trim() || !!unexplained}>
                  Award…
                </Button>
              )}
            </div>
            {confirming && (
              <p role="status" className="text-sm text-gold">
                {plain ? `Each gets an award entry of ${amount} XP` : "Each gets an award entry of their own XP"} for “{reason.trim()}”, once for this game, and check-in closes. A
                mistake can be corrected from the character's Experience tab.
                {heldBack > 0 && ` The ceiling holds back ${heldBack} XP, and those entries say so.`}
                {toRange && !chart && ` The troupe's XP floor and ceiling go up by ${amount}.`}
                {caught.length > 0 && ` ${caughtUpLine(caught)}`}
              </p>
            )}
          </>
        )}
        <ErrorText error={award.error} />
      </form>
    </Card>
  );
}

/** One character's XP before the award: its kind and band, the adjustments to tick, and its figure, which staff can set by hand. */
function LineRow({
  line,
  night,
  figure,
  amount,
  asked,
  capped,
  held,
  ceiling,
  catchUp,
  choice,
  onChange,
}: {
  line: XpLine;
  night: GameNight;
  figure: number;
  // What it gets, held to the ceiling; what it would get before the ceiling, and what the ceiling holds back.
  amount: number;
  asked: number;
  capped: number;
  held: number;
  ceiling: number | null;
  catchUp: number;
  choice: Choice;
  onChange: (change: Partial<Choice>) => void;
}) {
  const name = line.character_name;
  const settings = night.game_xp;
  const byHand = choice.override !== null;
  return (
    <li className="flex flex-col gap-2 py-2.5 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span>
          <span className="text-parchment">{name}</span>
          <span className="ml-2 text-xs text-mist">
            {line.kind === "absentee" ? "Absentee" : "Attended"}
            {line.band !== null && `, ${line.band} band (${line.earned_xp} earned in play)`}: {figure} XP
          </span>
        </span>
        <span className="text-gold" aria-label={`${name} gets ${amount} XP`}>
          {amount} XP
          {capped > 0 && <span className="ml-1 text-xs text-mist">({capped} held back by the cap)</span>}
          {held > 0 && <span className="ml-1 text-xs text-mist">({heldLine(asked, held)})</span>}
          {catchUp > 0 && <span className="ml-1 text-xs">(+{catchUp} catch-up)</span>}
          {byHand && <span className="ml-1 text-xs text-mist">(set by hand)</span>}
        </span>
      </div>
      {!byHand && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1" role="group" aria-label={`Adjustments for ${name}`}>
          {settings.adjustments.map((a) => {
            const left = usesLeft(a, line);
            const ticked = choice.ticks.includes(a.key);
            return (
              <label key={a.key} className={`flex min-h-8 items-center gap-1.5 ${left === 0 ? "opacity-60" : ""}`}>
                <input
                  type="checkbox"
                  checked={ticked}
                  disabled={left === 0 && !ticked}
                  onChange={(e) => onChange({ ticks: e.target.checked ? [...choice.ticks, a.key] : choice.ticks.filter((k) => k !== a.key) })}
                />
                {a.name} {signed(a.amount)}
                {left === 0 && <span className="text-xs text-mist">(had it this month)</span>}
              </label>
            );
          })}
          <Button type="button" variant="ghost" className="min-h-8 text-xs" aria-label={`Set ${name}'s XP by hand`} onClick={() => onChange({ override: asked, ticks: [] })}>
            Set by hand…
          </Button>
        </div>
      )}
      {byHand && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="number"
            min={0}
            max={1000}
            aria-label={`XP for ${name}, set by hand`}
            value={choice.override ?? 0}
            onChange={(e) => onChange({ override: Math.max(0, Number(e.target.value) || 0) })}
            className="w-20"
          />
          <Input aria-label={`Why ${name}'s XP is set by hand`} placeholder="Why" maxLength={300} value={choice.reason} onChange={(e) => onChange({ reason: e.target.value })} className="min-w-48 flex-1" />
          <Button type="button" variant="ghost" className="min-h-8 px-2" onClick={() => onChange({ override: null, reason: "" })}>
            Use the {settings.bands.length ? "chart" : "figure"}
          </Button>
          {ceiling !== null && <p className="w-full text-xs text-mist">The monthly cap doesn't hold back a figure set by hand, but the XP ceiling of {ceiling} still does.</p>}
        </div>
      )}
    </li>
  );
}

/** The game's XP once awarded: the same for everyone, or what each character got. */
function Awarded({ night }: { night: GameNight }) {
  const dates = useDates();
  const same = night.given.every((g) => g.amount === night.xp.amount && g.band === null && g.kind === "attended" && !g.adjustments.length && g.override === null && !g.catch_up && !g.ceiling_held);
  const when = (
    <>
      {night.xp.awarded_at && <> on {dates.dateTime(night.xp.awarded_at)}</>}
      {night.xp.awarded_by && <> by {night.xp.awarded_by.display_name}</>}
    </>
  );
  return (
    <Card title="The game's XP" className="md:col-span-2">
      {same ? (
        <p className="text-sm">
          {night.xp.amount} XP awarded to everyone here who calls this troupe home{when}.
        </p>
      ) : (
        <>
          <p className="text-sm">Awarded{when}.</p>
          <ul aria-label="What each character got" className="mt-2 divide-y divide-ash border-y border-ash text-sm">
            {night.given.map((g) => (
              <li key={g.character_id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                <span>
                  {g.character_name}
                  <span className="ml-2 text-xs text-mist">
                    {[
                      g.kind === "absentee" ? "absentee" : "attended",
                      g.band && `${g.band} band`,
                      ...g.adjustments,
                      g.capped > 0 && `${g.capped} held back by the cap`,
                      (g.ceiling_held ?? 0) > 0 && `${g.ceiling_held} held back by the ceiling`,
                      (g.catch_up ?? 0) > 0 && `+${g.catch_up} catch-up`,
                      g.override !== null && `set by hand: ${g.override_reason}`,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </span>
                <span className="text-gold">{g.amount} XP</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
