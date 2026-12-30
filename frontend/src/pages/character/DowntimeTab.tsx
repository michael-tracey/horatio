import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useRef, useState } from "react";
import { api, ApiError, sentFor, unwrap } from "../../api/client";
import type { AllowanceLineOut, AnswerIn, FeedingIn, HeldLetterOut, InfluenceStandingOut, KeywordChoiceOut, LearningOut, MyDowntime, PackageChoicesOut, ProjectOut, QuestChoiceOut, QuestionOut, QuickHandsOut, RecipeChoiceOut, TargetChoiceOut, TerritoryOut, UpkeepIn } from "../../api/types";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { feedingActionsSpent } from "../../feeding";
import { useAction, useOpener } from "../../hooks";
import { useSaves } from "../../savesItself";
import { chosenAction, offered, reachable, reachNote } from "../../influence";
import { DISCOVERY_BLOCK, LOOKUP_LEVEL, LOOKUP_NOTE } from "../../influenceLookups";
import { questChoiceText } from "../quests/quests";
import { actionCost, aimedAt, COUNTER_NAMES, counterOf, MOST_NAMED, NAMED_LENGTH, namedOf, projectOf, withCounter, withNamed, withProject, withTargets, type Counter } from "./aim";
import { BlockTarget } from "./BlockTarget";
import { useLeaveWarning } from "./CartPanel";
import { type Answers, EMPTY_FORM, type Form, formReducer, toAnswers, unsaved } from "./downtimeForm";
import { FeedingCard, withoutFeeding } from "./FeedingCard";
import { KeywordChooser, KeywordFields, ReadyMade } from "./KeywordFields";
import { baseCost, feedingFromAnswers, keywordOf, withKeywordFeeding } from "./keywords";
import { ProjectsCard } from "./Projects";
import { NominationsForm } from "../nominations/NominationsForm";
import { RemembrancesForm } from "../nominations/RemembrancesForm";
import { useLoaded } from "../../loaded";
import { pending, upkeepSpent, withChoice } from "./upkeep";
import { UpkeepCard } from "./UpkeepCard";

/** Action questions, the Quest action and the Produce action each spend an action of their kind. */
const spends = (q: QuestionOut) => q.kind === "action" || q.kind === "quest" || q.kind === "produce";

/** "+3", "−2": an allowance line or adjustment, with a true minus. */
function signed(n: number): string {
  return n < 0 ? `\u2212${-n}` : `+${n}`;
}

/** Actions only for one thing, as a question shows them: "1 Science action (Chemistry only)". */
export function restrictedText(lines: AllowanceLineOut[], actionKind: string | null | undefined): string[] {
  return lines
    .filter((b) => b.only && b.action_kind === actionKind)
    .map((b) => `${b.amount} ${b.source.split(":")[0]} ${b.amount === 1 ? "action" : "actions"} (${b.only} only)`);
}

/** How long typing has to stop for before the answers are saved. */
const AUTOSAVE_MS = 2000;

/** The answers as sent to the server, and the edit they go up to. */
type Sent = { version: number; answers: AnswerIn[]; feeding: FeedingIn | null };

/** An action just removed, to put back with Undo. */
type Removed = { question: string; index: number; answer: Answers[number] };

/** `npc`: a sheeted NPC's, played while it is assigned (#1361); an NPC keeps no projects. */
export function DowntimeTab({ characterId, npc = false }: { characterId: string; npc?: boolean }) {
  const path = { params: { path: { character_id: characterId } } };
  const key = ["downtime", characterId];
  const client = useQueryClient();
  const who = useOpener();
  const downtime = useQuery({
    queryKey: key,
    queryFn: async () => {
      try {
        return await unwrap(api.GET("/api/characters/{character_id}/downtime", path));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });
  // The character's projects, for "Counts toward" and the Projects card (#507).
  const projects = useQuery({
    queryKey: ["projects", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/projects", path)),
    enabled: !npc,
  });
  const [form, change] = useReducer(formReducer, EMPTY_FORM);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const dates = useDates();
  // Whatever the server sends is merged in, never over a part edited since the last save.
  useEffect(() => {
    if (downtime.data) change({ type: "loaded", downtime: downtime.data });
  }, [downtime.data]);

  // Saving waits on its own answer, not a refetch of the page. Saves go one at a time.
  const save = useMutation({
    scope: { id: `downtime-${characterId}` },
    mutationFn: ({ answers, feeding }: Sent) =>
      unwrap(
        api.PUT("/api/characters/{character_id}/downtime/answers", {
          ...path,
          body: { answers, feeding },
          ...sentFor(who),
        }),
      ),
    onSuccess: (saved, sent) => {
      change({ type: "saved", version: sent.version });
      client.setQueryData(key, saved);
      setSavedAt(new Date());
    },
  });
  // Quick Hands, Quick Work goes up at once, with the form as it stands: it changes the allowance.
  const quick = useAction(async (on: boolean) => {
    const d = downtime.data!;
    const fed = d.feeding && form.feeding ? (on ? withoutFeeding(form.feeding) : form.feeding) : null;
    if (on && fed) change({ type: "feeding", feeding: fed });
    const saved = await unwrap(
      api.PUT("/api/characters/{character_id}/downtime/answers", {
        ...path,
        body: { answers: toAnswers(form.draft), feeding: fed, quick_hands: on },
        ...sentFor(who),
      }),
    );
    client.setQueryData(key, saved);
    setSavedAt(new Date());
    return saved;
  });
  // A flaw's upkeep (#1375) goes up at once too, with the form as it stands: it spends actions.
  const upkeep = useAction(async (change: UpkeepIn) => {
    const d = downtime.data!;
    const saved = await unwrap(
      api.PUT("/api/characters/{character_id}/downtime/answers", {
        ...path,
        body: { answers: toAnswers(form.draft), feeding: d.feeding && form.feeding ? form.feeding : null, upkeep: withChoice(d.upkeep ?? [], change) },
        ...sentFor(who),
      }),
    );
    client.setQueryData(key, saved);
    setSavedAt(new Date());
    return saved;
  });
  const saves = useSaves<number>();
  const submit = useAction(async (sent: Sent) => {
    const answers = unwrap(
      api.PUT("/api/characters/{character_id}/downtime/answers", {
        ...path,
        body: { answers: sent.answers, feeding: sent.feeding },
        ...sentFor(who),
      }),
    );
    saves.sending(sent.version, answers);
    await answers;
    change({ type: "saved", version: sent.version });
    setSavedAt(new Date());
    const submitted = await unwrap(api.POST("/api/characters/{character_id}/downtime/submit", path));
    client.setQueryData(key, submitted);
    return submitted;
  });

  const dirty = unsaved(form);
  const failed = save.isError && save.variables?.version === form.version;
  const saving = save.isPending || submit.isPending;
  // The Feeding section goes with the answers once it has been loaded.
  const sent = (f: Form, d: MyDowntime): Sent => ({
    version: f.version,
    answers: toAnswers(f.draft),
    feeding: d.feeding && f.feeding ? f.feeding : null,
  });
  // For the timer and for leaving, which run after the render they were set up in.
  const latest = useRef({
    form,
    data: downtime.data,
    busy: submit.isPending,
  });
  useEffect(() => {
    latest.current = {
      form,
      data: downtime.data,
      busy: submit.isPending,
    };
  });
  /** `always`: the button, which says it is saved even with nothing new. */
  const saveNow = (always = false) => {
    const { form, data, busy } = latest.current;
    if (!data || busy) return;
    if (always ? !saves.onItsWay(form.version) : unsaved(form) && !saves.has(form.version)) saves.sending(form.version, save.mutateAsync(sent(form, data)));
  };

  // Autosave once typing stops. A save that failed isn't tried again until the next edit.
  useEffect(() => {
    if (!dirty || failed || saving) return;
    const timer = setTimeout(saveNow, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [form.version, dirty, failed, saving]);
  // Save at once when the player switches away (a phone's other app) or leaves the tab.
  useEffect(() => {
    const away = () => document.visibilityState === "hidden" && saveNow();
    document.addEventListener("visibilitychange", away);
    return () => {
      document.removeEventListener("visibilitychange", away);
      saveNow();
    };
  }, []);
  // Leaving saves first, and asks when that can't be done (#1748).
  const beforeLeaving = async () => !failed && (await saves.toLeave(() => (unsaved(latest.current.form) ? latest.current.form.version : null), saveNow));
  useLeaveWarning(dirty || saving, { inApp: true, saved: beforeLeaving });

  const loaded = useLoaded(downtime);
  if (loaded.instead) return loaded.instead;
  const d = loaded.data;
  if (!d)
    return (
      <div className="flex flex-col gap-4">
        <Empty>
          {npc
            ? "There is no open downtime for this NPC. An NPC takes part in its troupe's downtimes while it's assigned to someone."
            : "There is no open downtime for this character. Downtimes come from its home troupe."}
        </Empty>
        {!npc && <ProjectsCard characterId={characterId} />}
      </div>
    );

  const { draft, feeding } = form;
  // Keywords (#509): those each question offers, and what Feed and Patrol answers give the Feeding section.
  const keywords = d.keywords ?? [];
  const offeredBy = d.question_keywords ?? {};
  const offered = (q: QuestionOut) => (offeredBy[q.id] ?? []).map((k) => keywords.find((w) => w.key === k)).filter((k): k is KeywordChoiceOut => !!k);
  const keyworded = d.questions.filter((q) => q.id in offeredBy).flatMap((q) => (draft[q.id] ?? []).map((a) => a.structured));
  const fromKeywords = feedingFromAnswers(keyworded, keywords);
  const offersEffect = (effect: string) => keywords.some((k) => k.effect === effect && Object.values(offeredBy).some((keys) => keys.includes(k.key)));
  const shownFeeding = feeding ? withKeywordFeeding(feeding, fromKeywords) : null;
  // Feeding actions and patrols come out of the general actions, but for those Feed and Patrol answers give, which spend their own.
  const fed =
    d.feeding && shownFeeding
      ? feedingActionsSpent(
          {
            ...shownFeeding,
            actions: fromKeywords.actions != null ? 0 : shownFeeding.actions,
            patrols: fromKeywords.patrols != null ? [] : shownFeeding.patrols,
          },
          d.feeding.rack ?? false,
          (d.feeding.territories ?? []).length > 0,
        )
      : 0;
  const targets = d.targets ?? [];
  // Staff's word that an action isn't against those it is aimed at, as the server has it.
  const notAgainst = (question: string, index: number) => !!d.answers.find((a) => a.question_id === question && a.slot === index + 1)?.not_against;
  // An action aimed at someone whose Haven has Location costs two (#507); its keyword sets what it costs before that.
  const costOf = (q: QuestionOut, index: number) => {
    if (q.kind !== "action") return 1;
    const fields = draft[q.id]?.[index]?.structured;
    return baseCost(fields, keywords) * actionCost(fields, targets, notAgainst(q.id, index));
  };
  // Ready-made actions: what it is learning, and keywords it takes each cycle, not yet among its answers.
  const answered = Object.values(draft).flatMap((answers) => answers.map((a) => a.structured));
  const unconfirmed = (d.learning ?? []).filter((l) => !answered.some((f) => f?.owed_action_id === l.id));
  const requiredMissing = (d.required_keywords ?? []).filter((k) => !answered.some((f) => keywordOf(f) === k));
  const learnKey = keywords.find((k) => k.effect === "learn")?.key;
  const readyIn = (key: string | undefined) => (key ? d.questions.find((q) => (offeredBy[q.id] ?? []).includes(key))?.id : undefined);
  // Each flaw's upkeep, as just chosen while that saves.
  const upkeepLines = pending(d.upkeep ?? [], upkeep.isPending && upkeep.variables ? withChoice(d.upkeep ?? [], upkeep.variables) : undefined);
  const used = (kind: string) =>
    d.questions
      .filter((q) => q.action_kind === kind)
      .reduce((n, q) => n + (draft[q.id] ?? []).reduce((m, _a, i) => m + costOf(q, i), 0), 0) +
    (kind === "general" ? fed : 0) +
    upkeepSpent(upkeepLines, kind);
  const active = (projects.data?.projects ?? []).filter((p) => p.status === "active");
  const setAnswers = (question: string, answers: Answers) => change({ type: "answers", question, answers });
  const remove = (question: string, index: number) => {
    const answers = draft[question] ?? [];
    setRemoved({ question, index, answer: answers[index]! });
    setAnswers(question, answers.filter((_, j) => j !== index));
  };
  const undo = () => {
    if (!removed) return;
    const answers = [...(draft[removed.question] ?? [])];
    answers.splice(removed.index, 0, removed.answer);
    setAnswers(removed.question, answers);
    setRemoved(null);
  };

  const status = saving ? (
    "Saving…"
  ) : failed ? (
    <span className="text-blood-bright">
      Couldn't save:{" "}
      <button type="button" className="underline hover:text-parchment" onClick={() => saveNow(true)}>
        try again
      </button>
    </span>
  ) : dirty ? (
    "Not saved yet"
  ) : submit.isSuccess ? (
    `Submitted. You can keep editing until ${dates.deadline(d.grace_ends_at)}.`
  ) : (
    savedAt && `Saved ${dates.time(savedAt)}`
  );

  // The troupe's absentee downtimes ask for a game attended lately (issue #438).
  if (d.closed)
    return (
      <Card title={d.cycle_name}>
        <p className="text-sm">{d.closed}</p>
      </Card>
    );

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
      <div className="flex flex-col gap-4">
        {d.quick_hands && (
          // While it saves, the box shows the choice just made.
          <QuickHandsCard
            choice={quick.isPending ? { ...d.quick_hands, on: quick.variables } : d.quick_hands}
            busy={quick.isPending || saving}
            error={quick.error}
            onChange={(on) => quick.mutate(on)}
          />
        )}
        {upkeepLines.length > 0 && <UpkeepCard lines={upkeepLines} busy={upkeep.isPending || saving} error={upkeep.error} onChange={(change) => upkeep.mutate(change)} />}
        {d.feeding && feeding && (
          <FeedingCard
            quickHands={d.quick_hands?.on ?? false}
            feeding={d.feeding}
            value={shownFeeding ?? feeding}
            keywords={{
              feed: offersEffect("feed"),
              patrol: offersEffect("patrol"),
              fromAnswers: fromKeywords,
            }}
            onChange={(value) => change({ type: "feeding", feeding: value })}
            actionsLeft={(d.allowance.general ?? 0) - used("general")}
            characterId={characterId}
            onDowntime={(saved) => client.setQueryData(key, saved)}
          />
        )}
        {d.questions.map((q) => {
          const remaining = spends(q) ? (d.allowance[q.action_kind!] ?? 0) - used(q.action_kind!) : 0;
          const answers = draft[q.id] ?? [];
          // Undo puts it back while there is room for it.
          const canUndo = removed?.question === q.id && remaining > 0 && (q.max_answers == null || answers.length < q.max_answers);
          return (
            <QuestionCard
              key={q.id}
              characterId={characterId}
              question={q}
              answers={answers}
              remaining={remaining}
              influence={q.kind === "action" ? d.influence?.find((s) => s.action_kind === q.action_kind) : undefined}
              restricted={spends(q) ? restrictedText(d.breakdown, q.action_kind) : []}
              quests={d.quests ?? []}
              recipes={d.recipes ?? []}
              targets={targets}
              canCounter={!!d.can_counter}
              projects={active}
              costs={answers.map((_a, i) => costOf(q, i))}
              offered={q.id in offeredBy ? offered(q) : null}
              keywords={keywords}
              territories={d.feeding?.territories ?? []}
              letters={d.letters ?? []}
              package={d.package ?? null}
              learning={readyIn(learnKey) === q.id ? unconfirmed : []}
              required={requiredMissing
                .filter((k) => readyIn(k) === q.id)
                .map((k) => keywords.find((w) => w.key === k)!)
                .filter(Boolean)}
              onChange={(next) => setAnswers(q.id, next)}
              onRemove={(i) => remove(q.id, i)}
              onUndo={canUndo ? undo : undefined}
            />
          );
        })}
        {/* Apart from the answers: they save as they are added, and spend no actions (#470, #471). */}
        {d.remembrances && <RemembrancesForm characterId={characterId} />}
        {d.player_nominations && <NominationsForm characterId={characterId} />}
        {!npc && <ProjectsCard characterId={characterId} />}
        {requiredMissing.length > 0 && (
          <p className="text-sm text-gold">
            Still to add: {requiredMissing.map((k) => keywords.find((w) => w.key === k)?.name ?? k).join(", ")}. Your character takes{" "}
            {requiredMissing.length === 1 ? "it" : "them"} each cycle.
          </p>
        )}
        <ErrorText error={save.error ?? submit.error} />
        {/* On a phone, the buttons and what became of them stay at the foot of the screen. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-lg:sticky max-lg:bottom-0 max-lg:z-10 max-lg:-mx-4 max-lg:border-t max-lg:border-ash max-lg:bg-night/95 max-lg:px-4 max-lg:py-3 max-lg:pb-safe-3 max-lg:backdrop-blur">
          <Button variant="secondary" onClick={() => saveNow(true)} disabled={saving}>
            Save draft
          </Button>
          <Button onClick={() => submit.mutate(sent(form, d))} disabled={saving}>
            {d.status === "submitted" ? "Save and resubmit" : "Submit downtime"}
          </Button>
          <p role="status" aria-live="polite" className="text-sm text-mist">
            {status}
          </p>
        </div>
      </div>
      {/* On a phone, the deadline and status come first, before the questions. */}
      <aside className="contents lg:flex lg:flex-col lg:gap-4">
        <Card title={d.cycle_name} className="order-first lg:order-none">
          <p className="text-sm">
            Due <time dateTime={d.closes_at}>{dates.deadline(d.closes_at)}</time>
          </p>
          <p className="text-xs text-mist">Accepted until {dates.deadline(d.grace_ends_at)}</p>
          {d.completion_xp_awarded != null ? (
            <p className="mt-2 text-sm text-gold">You earned {d.completion_xp_awarded} XP for completing it.</p>
          ) : (
            d.completion_xp > 0 && <p className="mt-2 text-sm">Submitting it earns {d.completion_xp} XP.</p>
          )}
          <div className="mt-3">
            {d.status === "submitted" ? <Badge tone="gold">Submitted{d.late ? " (late)" : ""}</Badge> : <Badge>Draft</Badge>}
          </div>
        </Card>
        <Card title="Your actions">
          <ul className="text-sm">
            {Object.entries(d.allowance)
              .filter(([, n]) => n > 0)
              .map(([kind, n]) => (
                <li key={kind} className="flex justify-between">
                  <span className="capitalize">{kind.replace(/_/g, " ")}</span>
                  <span>
                    {used(kind)} / {n}
                  </span>
                </li>
              ))}
          </ul>
          <ul className="mt-3 border-t border-ash pt-2 text-xs text-mist">
            {d.breakdown.map((b, i) => (
              <li key={i}>
                {signed(b.amount)} {b.action_kind.replace(/_/g, " ")} {Math.abs(b.amount) === 1 ? "action" : "actions"}{" "}
                {b.source === "Everyone" ? "(everyone gets these)" : `from ${b.source}`}
                {b.only && ` (${b.only} only)`}
                {b.note && <span className="block pl-3">{b.note}</span>}
              </li>
            ))}
            {d.adjustments.map((a, i) => (
              <li key={`adj${i}`}>
                {signed(a.delta)} {a.action_kind.replace(/_/g, " ")}: {a.reason}
              </li>
            ))}
          </ul>
          {Object.entries(d.short ?? {}).map(([kind, n]) => (
            <p key={kind} className="mt-2 text-xs text-blood-bright">
              {n} {kind.replace(/_/g, " ")} {n === 1 ? "action" : "actions"} short of what is owed this month.
            </p>
          ))}
        </Card>
      </aside>
    </div>
  );
}

/** Quick Hands, Quick Work (Vol. II Issue 1, p. 76): chosen each cycle, until the downtime is submitted. */
function QuickHandsCard({ choice, busy, error, onChange }: { choice: QuickHandsOut; busy: boolean; error: unknown; onChange: (on: boolean) => void }) {
  return (
    <Card title="Quick Hands, Quick Work">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={choice.on} disabled={busy || !choice.can_change} onChange={(e) => onChange(e.target.checked)} />
        <span>
          Use Quick Hands, Quick Work this cycle (+2 actions; no feeding; start next game at half Blood)
          {!choice.can_change && <span className="block text-xs text-mist">Fixed once the downtime is submitted.</span>}
        </span>
      </label>
      <ErrorText error={error} />
    </Card>
  );
}

function QuestionCard({
  characterId,
  question,
  answers,
  remaining,
  influence,
  restricted,
  quests,
  recipes,
  targets,
  canCounter,
  projects,
  costs,
  offered,
  keywords,
  territories,
  letters,
  package: packing,
  learning,
  required,
  onChange,
  onRemove,
  onUndo,
}: {
  characterId: string;
  question: QuestionOut;
  answers: Answers;
  remaining: number;
  influence?: InfluenceStandingOut;
  /** Actions of its kind only for one thing: "1 Science action (Chemistry only)". */
  restricted: string[];
  quests: QuestChoiceOut[];
  /** What a Produce action can make (#1374). */
  recipes: RecipeChoiceOut[];
  targets: TargetChoiceOut[];
  canCounter: boolean;
  projects: ProjectOut[];
  /** What each answer costs, in actions. */
  costs: number[];
  /** The keywords its answers can take, or null when they take none (#509). */
  offered: KeywordChoiceOut[] | null;
  /** Every keyword the form knows. */
  keywords: KeywordChoiceOut[];
  territories: TerritoryOut[];
  /** The letters the character holds, for Examine a letter (#1495). */
  letters: HeldLetterOut[];
  /** Whom a package can go to and what it can enclose, for Send a package (#1497). */
  package: PackageChoicesOut | null;
  /** Ready-made Learn actions to confirm here. */
  learning: LearningOut[];
  /** Keywords the character takes each cycle, ready to add here. */
  required: KeywordChoiceOut[];
  onChange: (answers: Answers) => void;
  onRemove: (index: number) => void;
  /** Puts back the action just removed from this question. */
  onUndo?: () => void;
}) {
  const noQuests = question.kind === "quest" && quests.length === 0;
  const canAdd = spends(question) && !noQuests && remaining > 0 && (question.max_answers == null || answers.length < question.max_answers);
  const set = (i: number, value: Answers[number]) => onChange(answers.map((a, j) => (j === i ? value : a)));
  // With only one keyword to choose, it is chosen.
  const fresh = (): Answers[number] => (offered?.length === 1 ? { body: "", structured: { keyword: offered[0]!.key } } : { body: "" });
  const learn = offered?.find((k) => k.effect === "learn");

  return (
    <Card
      title={
        <>
          {question.prompt}
          {question.required && <span className="ml-1 text-blood-bright">*</span>}
        </>
      }
    >
      {question.help_text && <p className="mb-3 text-sm text-mist">{question.help_text}</p>}
      {restricted.length > 0 && <p className="mb-3 text-sm text-mist">Of these, {restricted.join(", ")}. Staff judge what fits.</p>}
      <div className="flex flex-col gap-3">
        <ReadyMade
          learning={canAdd || remaining >= 0 ? learning : []}
          learn={learn}
          required={canAdd ? required : []}
          onAdd={(structured) => onChange([...answers, { body: "", structured }])}
        />
        {answers.map((a, i) => {
          const key = keywordOf(a.structured);
          const keyword = key ? keywords.find((k) => k.key === key) : undefined;
          // A keyword first; an answer from before keywords, with no keyword, reads as Narrative.
          const describing = !offered || !!keyword || !!a.body.trim();
          return (
            <div key={i} className="flex flex-col gap-2">
              {question.kind === "quest" && <QuestChoice quests={quests} fields={a.structured} onChange={(structured) => set(i, { ...a, structured })} />}
              {question.kind === "produce" && <RecipeChoice recipes={recipes} fields={a.structured} onChange={(structured) => set(i, { ...a, structured })} />}
              {offered && (offered.length > 1 || (keyword && !offered.includes(keyword))) && (
                <KeywordChooser
                  offered={offered}
                  keywords={keywords}
                  fields={a.structured}
                  onChange={(structured) => set(i, { ...a, structured })}
                />
              )}
              {keyword && (
                <KeywordFields keyword={keyword} fields={a.structured} territories={territories} letters={letters} package={packing} onChange={(structured) => set(i, { ...a, structured })} />
              )}
              {describing && (
                <AnswerInput
                  question={question}
                  value={a.body}
                  placeholder={
                    keyword?.effect === "send_package" ? "Write the letter here: it is what they read." : offered ? "Describe it in a sentence or two: what, where and how." : undefined
                  }
                  onChange={(body) => set(i, { ...a, body })}
                />
              )}
              {influence && influence.actions.length > 0 && (
                <InfluenceFields characterId={characterId} standing={influence} fields={a.structured} onChange={(structured) => set(i, { ...a, structured })} />
              )}
              {question.kind === "action" && describing && (
                <ActionFields
                  targets={targets}
                  canCounter={canCounter && !offered}
                  single={!!keyword?.fields.includes("character")}
                  needed={!!keyword && (keyword.fields.includes("character") || keyword.fields.includes("target"))}
                  projects={projects}
                  cost={costs[i] ?? 1}
                  fields={a.structured}
                  onChange={(structured) => set(i, { ...a, structured })}
                />
              )}
              {spends(question) && (
                <Button variant="ghost" className="self-start px-0" onClick={() => onRemove(i)}>
                  Remove this action
                </Button>
              )}
            </div>
          );
        })}
        {onUndo && (
          <p className="flex items-center gap-2 text-sm text-mist">
            Action removed.
            <Button variant="secondary" onClick={onUndo}>
              Undo
            </Button>
          </p>
        )}
        {canAdd && (
          <Button variant="secondary" className="self-start" onClick={() => onChange([...answers, fresh()])}>
            Add an action ({remaining} left)
          </Button>
        )}
        {noQuests && answers.length === 0 && <Empty>No quests to choose. Quests shared with this character, or posted to the troupe, show here.</Empty>}
        {spends(question) && !noQuests && answers.length === 0 && !canAdd && <Empty>No actions of this kind left.</Empty>}
      </div>
    </Card>
  );
}

/** The aimed-at choice that names someone not listed, in words (#1362). */
const NOT_LISTED = "not-listed";

/**
 * Who an action is aimed at, whether it cancels or observes, and the project it
 * counts toward (#507). Those it is aimed at never learn of it. The list offers only
 * the characters players are shown, so someone else is named in words (#1362).
 */
function ActionFields({
  targets,
  canCounter,
  single = false,
  needed = false,
  projects,
  cost,
  fields,
  onChange,
}: {
  targets: TargetChoiceOut[];
  canCounter: boolean;
  /** Its keyword asks for one character (Observe, Cancel). */
  single?: boolean;
  /** Its keyword asks who it is aimed at. */
  needed?: boolean;
  projects: ProjectOut[];
  cost: number;
  fields: Record<string, unknown> | undefined;
  onChange: (fields: Record<string, unknown>) => void;
}) {
  const [naming, setNaming] = useState(false);
  const [words, setWords] = useState("");
  const aimed = aimedAt(fields);
  const named = namedOf(fields);
  const count = aimed.length + named.length;
  const counter = counterOf(fields);
  const project = projectOf(fields);
  const name = (id: string) => targets.find((t) => t.id === id)?.name ?? "Someone";
  const others = targets.filter((t) => !aimed.includes(t.id));
  const canName = named.length < MOST_NAMED;
  // A project it counted toward stays a choice, though it has finished since.
  const counted = project && !projects.some((p) => p.id === project) ? [{ id: project, name: "A finished project" }] : [];
  const addNamed = () => {
    if (!words.trim()) return;
    onChange(withNamed(fields, [...named, words]));
    setWords("");
    setNaming(false);
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {aimed.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full border border-ash px-3 py-1">
              {name(id)}
              <button
                type="button"
                className="text-mist hover:text-parchment"
                aria-label={`No longer aimed at ${name(id)}`}
                onClick={() => onChange(withTargets(fields, aimed.filter((a) => a !== id)))}
              >
                ×
              </button>
            </span>
          ))}
          {named.map((w) => (
            <span key={w} className="inline-flex items-center gap-1 rounded-full border border-dashed border-ash px-3 py-1">
              “{w}”
              <button
                type="button"
                className="text-mist hover:text-parchment"
                aria-label={`No longer aimed at “${w}”`}
                onClick={() => onChange(withNamed(fields, named.filter((n) => n !== w)))}
              >
                ×
              </button>
            </span>
          ))}
          {!naming && (others.length > 0 || canName) && !(single && count > 0) && (
            <Select
              aria-label="Aimed at"
              className="w-auto"
              value=""
              onChange={(e) => {
                if (e.target.value === NOT_LISTED) setNaming(true);
                else if (e.target.value) onChange(withTargets(fields, [...aimed, e.target.value]));
              }}
            >
              <option value="">{count ? "Also aimed at…" : needed ? "Aimed at…" : "Aimed at… (optional)"}</option>
              {others.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              {canName && <option value={NOT_LISTED}>Someone not listed…</option>}
            </Select>
          )}
        </div>
        {naming && (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Who you mean"
              className="w-auto grow"
              autoFocus
              maxLength={NAMED_LENGTH}
              placeholder="Who you mean, such as “the new Harpy's ghoul”"
              value={words}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addNamed();
                }
              }}
            />
            <Button type="button" variant="secondary" disabled={!words.trim()} onClick={addNamed}>
              Add
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setNaming(false);
                setWords("");
              }}
            >
              Cancel
            </Button>
          </div>
        )}
        {count > 0 && <p className="text-xs text-mist">They don't learn who aimed it at them. Only your storytellers see it.</p>}
        {named.length > 0 && <p className="text-xs text-mist">Your storytellers work out who you mean by someone not listed.</p>}
        {cost > 1 && (
          <p role="note" className="text-xs text-gold">
            This costs 2 actions.
          </p>
        )}
      </div>
      {canCounter && count === 1 && (
        <Field label="With the Computer skill" hint="Cancel or observe one of their actions this month (MET: VTM p. 93). Your storytellers decide which, and whether it works.">
          <Select value={counter ?? ""} onChange={(e) => onChange(withCounter(fields, (e.target.value || null) as Counter | null))}>
            <option value="">Neither</option>
            {(Object.keys(COUNTER_NAMES) as Counter[]).map((c) => (
              <option key={c} value={c}>
                {COUNTER_NAMES[c]} one of {aimed[0] ? `${name(aimed[0])}'s` : "their"} actions
              </option>
            ))}
          </Select>
        </Field>
      )}
      {(projects.length > 0 || project) && (
        <Field label="Counts toward">
          <Select value={project} onChange={(e) => onChange(withProject(fields, e.target.value))}>
            <option value="">No project</option>
            {[...projects, ...counted].map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  );
}

/**
 * What a Produce action makes (#1374): one of the recipes the character's powers, rituals
 * or skills give, what kind where the recipe offers a choice, and for blood whose it is
 * and how many points. Staff work out the rest from the book.
 */
function RecipeChoice({
  recipes,
  fields,
  onChange,
}: {
  recipes: RecipeChoiceOut[];
  fields: Record<string, unknown> | undefined;
  onChange: (fields: Record<string, unknown> | undefined) => void;
}) {
  const chosen = typeof fields?.recipe === "string" ? fields.recipe : "";
  const recipe = recipes.find((r) => r.key === chosen);
  const option = typeof fields?.choice === "string" ? fields.choice : "";
  const whose = typeof fields?.whose === "string" ? fields.whose : "";
  const points = typeof fields?.points === "number" ? fields.points : 1;
  return (
    <div className="flex flex-col gap-2">
      <Field label="What to make">
        <Select
          value={chosen}
          onChange={(e) => {
            const key = e.target.value;
            const next = recipes.find((r) => r.key === key);
            onChange(key === chosen ? fields : key ? { recipe: key, ...(next?.blood ? { points: 1 } : {}) } : undefined);
          }}
        >
          <option value="">Choose…</option>
          {recipes.map((r) => (
            <option key={r.key} value={r.key}>
              {r.name} ({r.page})
            </option>
          ))}
        </Select>
      </Field>
      {recipe && <p className="text-sm text-mist">{recipe.description}</p>}
      {recipe && recipe.options.length > 0 && (
        <Field label="Which kind">
          <Select value={option} onChange={(e) => onChange({ ...fields, choice: e.target.value || undefined })}>
            <option value="">Choose…</option>
            {recipe.options.map((o) => (
              <option key={o.key} value={o.key}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {recipe?.blood && (
        <div className="flex flex-wrap gap-3">
          <Field label="Whose blood">
            <Input value={whose} maxLength={100} onChange={(e) => onChange({ ...fields, whose: e.target.value })} />
          </Field>
          <Field label="Points">
            <Input type="number" min={1} max={20} className="w-24" value={points} onChange={(e) => onChange({ ...fields, points: Number(e.target.value) || 1 })} />
          </Field>
        </div>
      )}
    </div>
  );
}

/** The quest a Quest action is for: one the character leads or is in, or can join by choosing it. */
function QuestChoice({
  quests,
  fields,
  onChange,
}: {
  quests: QuestChoiceOut[];
  fields: Record<string, unknown> | undefined;
  onChange: (fields: Record<string, unknown> | undefined) => void;
}) {
  const chosen = typeof fields?.quest_id === "string" ? fields.quest_id : "";
  return (
    <Field label="Which quest">
      <Select
        value={chosen}
        onChange={(e) => {
          const id = e.target.value;
          // The scenario it was for goes with the quest it was for.
          onChange(id === chosen ? fields : id ? { quest_id: id } : undefined);
        }}
      >
        <option value="">Choose…</option>
        {quests.map((q) => (
          <option key={q.id} value={q.id}>
            {questChoiceText(q)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** An influence answer's specialisation and named action, offering only the actions the character can reach. */
function InfluenceFields({
  characterId,
  standing,
  fields,
  onChange,
}: {
  characterId: string;
  standing: InfluenceStandingOut;
  fields: Record<string, unknown> | undefined;
  onChange: (fields: Record<string, unknown>) => void;
}) {
  const specialization = typeof fields?.specialization === "string" ? fields.specialization : "";
  const action = chosenAction(standing.actions, fields);
  const others = standing.options.filter((o) => !standing.held.includes(o));
  const choose = (next: { specialization?: string; action?: string }) => {
    const spec = next.specialization ?? specialization;
    const key = next.action ?? action?.key ?? "";
    const kept = standing.actions.find((a) => a.key === key);
    // An action from before they had names keeps its level until it changes.
    const { level: _old, ...rest } = fields ?? {};
    // What a discovery block hides goes with it.
    if (key !== DISCOVERY_BLOCK) {
      delete rest.block;
      delete rest.block_entry;
    }
    onChange({
      ...rest,
      specialization: spec || undefined,
      action: kept && reachable(standing, kept, spec) ? key : undefined,
    });
  };
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label="Specialisation">
        <Select value={specialization} onChange={(e) => choose({ specialization: e.target.value })}>
          <option value="">None</option>
          {standing.held.length > 0 && (
            <optgroup label="Yours">
              {standing.held.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </optgroup>
          )}
          <optgroup label={standing.held.length ? "Others" : "All"}>
            {others.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </optgroup>
        </Select>
      </Field>
      <Field
        label="Action"
        hint={[reachNote(standing, specialization, action), action?.level === LOOKUP_LEVEL && !action.conflict && LOOKUP_NOTE].filter(Boolean).join(" ") || null}
      >
        <Select value={action?.key ?? ""} onChange={(e) => choose({ action: e.target.value })}>
          <option value="">Choose…</option>
          {[...offered(standing, specialization), ...(action && !reachable(standing, action, specialization) ? [action] : [])].map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      {action?.key === DISCOVERY_BLOCK && <BlockTarget characterId={characterId} fields={fields} onChange={onChange} />}
    </div>
  );
}

function AnswerInput({
  question,
  value,
  placeholder,
  onChange,
}: {
  question: QuestionOut;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
}) {
  switch (question.answer_type) {
    case "choice":
      return (
        <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={question.prompt}>
          <option value="">Choose…</option>
          {question.options?.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </Select>
      );
    case "yes_no":
      return (
        <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={question.prompt}>
          <option value="">Choose…</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </Select>
      );
    case "number":
      return <Input type="number" value={value} onChange={(e) => onChange(e.target.value)} aria-label={question.prompt} />;
    case "short_text":
      return <Input value={value} onChange={(e) => onChange(e.target.value)} aria-label={question.prompt} />;
    default:
      return <Textarea value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={question.prompt} />;
  }
}
