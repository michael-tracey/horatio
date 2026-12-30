import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { SplatHouseRulesOut, TroupeOut } from "../../api/types";
import { EmptyState } from "../../components/EmptyState";
import { HouseMark, HouseSummary } from "../../components/HouseMark";
import { useClanName } from "../../components/ClanNames";
import { SectionLabel } from "../../components/Headings";
import { Card } from "../../components/ui";
import { useLoaded } from "../../loaded";
import { BookTraitChanges } from "./BookTraitChanges";
import { writtenStrength } from "./checkStrength";
import { pageText } from "./bookPage";
import { GameXpRules } from "./GameXpSettings";
import { startingText } from "./NewCharacterIncentive";
import { Chart } from "./LanguagesSection";
import { WrittenRulesList } from "./WrittenRulesList";

/** How a check is played, in a player's words. */
export const PLAYED: Record<string, string> = {
  refuse: "Not allowed",
  complete: "Needed to finish character creation",
  review: "Allowed, for the storytellers to review",
  note: "Allowed, noted for the storytellers",
  off: "Does not apply",
};

const BACKSTORY: Record<string, string> = {
  free: "Write your character's backstory freely.",
  either: "Write your character's backstory freely, or answer the troupe's questions.",
  wizard: "Answer the troupe's questions, then edit the backstory they build.",
};

/** The book's starting XP for a new character. */
const BOOK_XP = 30;

/**
 * What the troupe plays differently from the book, for its players to read before
 * they build or buy: its own prices, starting points, checks, merits and flaws,
 * downtime actions and other house rules, and how backstories are written. Read
 * only: running staff preview it from Setup, where they change the rules (#782, #1515).
 */
export function HouseRulesTab({ troupe, staff }: { troupe: TroupeOut; staff: boolean }) {
  const named = useClanName();
  const rules = useQuery({
    queryKey: ["house-rules", troupe.id],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/house-rules", { params: { path: { troupe_id: troupe.id } } })),
  });
  const written = useQuery({
    queryKey: ["written-rules", troupe.id],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/written-rules", { params: { path: { troupe_id: troupe.id } } })),
  });
  const loaded = useLoaded(rules);
  if (loaded.instead) return loaded.instead;
  const r = loaded.data;
  const words = written.data?.rules ?? [];
  const xp = troupe.new_character_xp !== BOOK_XP;
  const bySplat = (pick: (s: SplatHouseRulesOut) => unknown[]) => r.splats.filter((s) => pick(s).length > 0);
  const costs = bySplat((s) => s.costs);
  const starting = bySplat((s) => s.starting);
  const actions = bySplat((s) => s.actions);
  const nothing = !xp && !costs.length && !starting.length && !actions.length && !r.checks.length && !r.house_traits.length && !r.other.length && !r.book_traits?.length && !r.teachers?.length && !words.length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm text-mist">
          What {troupe.name} plays differently from the book. They apply to characters whose home troupe this is, and to characters being built for it.
          Everything not listed here is as written.
          {staff && (
            <>
              {" "}
              This is what players read.{" "}
              <Link to={`/troupes/${troupe.id}/setup/rules`} className="underline hover:text-parchment">
                Change them in Setup
              </Link>
              .
            </>
          )}
        </p>
        <Link to={`/rules?troupe=${troupe.id}`} className="text-sm text-mist underline hover:text-parchment">
          Browse every rule as played here
        </Link>
      </div>

      {nothing && (
        <Card>
          <EmptyState title={`${troupe.name} plays everything as written.`}>Its storytellers have set no house rules yet.</EmptyState>
        </Card>
      )}

      {words.length > 0 && (
        <Card title="Written rules">
          <WrittenRulesList rules={words} troupeId={troupe.id} />
        </Card>
      )}

      {costs.length > 0 && (
        <Card title="Costs">
          {costs.map((s) => (
            <SplatPart key={s.splat} label={s.label} split={costs.length > 1 || s.splat !== "vampire"}>
              {s.costs.map((c) => (
                <Row
                  key={`${c.category}/${c.subject}`}
                  subject={
                    <>
                      {named(c.subject)}
                      {c.page && <span className="text-mist"> {pageText(c.page)}</span>}
                    </>
                  }
                  now={c.price_text}
                  book={c.book_text}
                  note={c.text}
                />
              ))}
            </SplatPart>
          ))}
        </Card>
      )}

      {(xp || starting.length > 0) && (
        <Card title="Starting points">
          {xp && (
            <ul className="divide-y divide-ash">
              <Row subject="Experience" now={startingText(troupe)} book={`${BOOK_XP} XP`} />
            </ul>
          )}
          {starting.map((s) => (
            <SplatPart key={s.splat} label={s.label} split={starting.length > 1 || s.splat !== "vampire"}>
              {s.starting.map((c) => (
                <Row key={c.category} subject={c.category} now={c.text} book={c.book_text} />
              ))}
            </SplatPart>
          ))}
        </Card>
      )}

      {r.checks.length > 0 && (
        <Card title="Checks">
          <ul className="divide-y divide-ash">
            {r.checks.map((c) => (
              <Row
                key={c.rule}
                subject={
                  <>
                    {c.rule}
                    {c.page && <span className="text-mist"> {pageText(c.page)}</span>}
                  </>
                }
                note={c.own ? "the troupe's own check" : null}
                now={PLAYED[c.house] ?? c.house}
                book={c.own ? "Not in the book" : writtenStrength(c, (s) => PLAYED[s] ?? s)}
              />
            ))}
          </ul>
        </Card>
      )}

      {(r.teachers?.length ?? 0) > 0 && (
        <Card title="Teachers">
          <p className="mb-2 text-sm text-mist">Where learning from a teacher differs from the book here. A teacher is a character of the troupe who qualifies, or an NPC the storytellers approve.</p>
          <ul aria-label="Teacher rules" className="list-disc space-y-1 pl-5 text-sm">
            {r.teachers?.map((t) => <li key={t}>{t}</li>)}
          </ul>
        </Card>
      )}

      {r.house_traits.length > 0 && (
        <Card
          title="House merits and flaws"
          actions={
            <Link to={`/rules?category=merits&troupe=${troupe.id}`} className="text-sm text-mist underline hover:text-parchment">
              See all merits
            </Link>
          }
        >
          <ul className="divide-y divide-ash">
            {r.house_traits.map((h) => (
              <li key={`${h.splat}/${h.category}/${h.name}`} className="flex flex-col gap-1 py-2.5 text-sm">
                <span className="text-parchment">
                  {h.name} ({h.points} {h.points === 1 ? "point" : "points"}, {h.kind})
                  <HouseMark label={h.label} />
                </span>
                <span className="text-xs text-mist">
                  {h.availability === "staff" ? "Given by the storytellers only." : "Available when building for the troupe."}
                  {h.availability === "building" && h.creation_only && " Only during character creation."}
                  {h.requirement && ` Requires ${h.requirement}.`}
                </span>
                {h.description && <p className="text-xs text-mist">{h.description}</p>}
                <HouseSummary summary={h.summary} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <BookTraitChanges changes={r.book_traits ?? []} />

      {actions.length > 0 && (
        <Card title="Downtime actions">
          {actions.map((s) => (
            <SplatPart key={s.splat} label={s.label} split={actions.length > 1 || s.splat !== "vampire"}>
              {s.actions.map((a) => (
                <Row key={a.who} subject={a.who} now={a.amount_text} book={a.book_text ?? "None"} />
              ))}
            </SplatPart>
          ))}
        </Card>
      )}

      {r.other.length > 0 && (
        <Card title="Other house rules">
          <ul className="divide-y divide-ash">
            {r.other.map((o) => (
              <Row key={o.name} subject={o.name} now={o.text} book={o.book_text}>
                {o.table && <Chart ratings={o.table} doubled={false} className="mt-1" />}
              </Row>
            ))}
          </ul>
        </Card>
      )}

      <GameXpRules troupeId={troupe.id} />

      <Card title="Backstories">
        <p className="text-sm">{BACKSTORY[r.backstory_mode] ?? r.backstory_mode}</p>
        <p className="mt-1 text-sm text-mist">
          {r.backstory_required
            ? "The storytellers approve it before the troupe accepts the character."
            : "The troupe can accept a character before its backstory is approved."}
        </p>
      </Card>

      {troupe.quests_enabled && (
        <Card title="Quests">
          <p className="text-sm">
            This troupe runs quests. Each character can ask for {troupe.quest_requests_per_cycle} {troupe.quest_requests_per_cycle === 1 ? "quest" : "quests"}{" "}
            each downtime cycle.
          </p>
        </Card>
      )}
    </div>
  );
}

/** One splat's part of a card: under its name when the troupe has rules for several. */
function SplatPart({ label, split, children }: { label: string; split: boolean; children: ReactNode }) {
  return (
    <section className="not-first:mt-4">
      {split && <SectionLabel className="mb-1">{label}</SectionLabel>}
      <ul className="divide-y divide-ash">{children}</ul>
    </section>
  );
}

/** A house rule: what it is about, how the troupe plays it, and how the book does. */
function Row({ subject, now, book, note, children }: { subject: ReactNode; now: string; book?: string | null; note?: string | null; children?: ReactNode }) {
  const named = useClanName();
  return (
    <li className="flex flex-col gap-0.5 py-2.5 text-sm sm:flex-row sm:items-baseline sm:gap-4">
      <span className="min-w-0 flex-1">
        <span className="text-parchment">{typeof subject === "string" ? named(subject) : subject}</span>
        {note && <span className="block text-xs text-mist">House rule: {named(note)}</span>}
        {children}
      </span>
      <span className="flex flex-col sm:items-end sm:text-right">
        <span className="text-gold">{named(now)}</span>
        {book && <span className="text-xs text-mist">By the book: {named(book)}</span>}
      </span>
    </li>
  );
}
