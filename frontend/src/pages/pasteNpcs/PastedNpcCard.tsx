import { useState, type ReactNode } from "react";
import { useClanName } from "../../components/ClanNames";
import { RadioList } from "../../components/RadioList";
import { Badge, Button, ErrorText, Field, Input, Select, Textarea } from "../../components/ui";
import { CustomKindFields, NEW_CUSTOM, upTo, type Custom } from "../troupe/NewNpc";
import { groupedKinds, type NpcKind } from "../troupe/npcKinds";
import { allowedPowers, ELDER, GROUP_MAX, INFERNAL_INVESTMENT, SIZES } from "../troupe/stockNpcs";
import type { Words } from "../statBlocks/blocks";
import { differences, isIn, isMoot, ownBlock, problemOf, wholeOf, type Changes, type Difference, type Reviewed, type Whole, type Whose } from "./drafts";
import { SheetTraits } from "./SheetTraits";
import { PARTS } from "./sheetReader";
import { TEXT_MAX, type Book, type Extra, type Giant, type Part, type Place, type ReadNpc } from "./reader";

const BOXES_MAX = 100;
const TRACKS_MAX = 10;
const TRACK_NAME_MAX = 40;
const NOTE_MAX = 200;

type Edit = (edits: Partial<Whole>) => void;

/** One pasted NPC: what was read, for staff to put right, and what to do with the rest of it. */
export function PastedNpcCard({ npc, changes, review, book, twice, inScene, onChange }: {
  npc: ReadNpc;
  changes: Changes;
  /** What the server says it would be; undefined until it first answers. */
  review: Reviewed | undefined;
  book: Book;
  /** Another in the paste has its name. */
  twice: boolean;
  /** They are for a scene, which only Stock NPCs are made as Quick NPCs for. */
  inScene: boolean;
  onChange: (changes: Changes) => void;
}) {
  const named = useClanName();
  const w = wholeOf(npc, changes, review?.same_name);
  const edit: Edit = (edits) => onChange({ ...changes, edits: { ...changes.edits, ...edits } });
  const taken = isIn(changes);
  const problem = taken ? problemOf(npc, changes, review) : null;
  const differing = review?.source ? differences(npc, changes, review.source, named) : [];
  const block = review?.source ? ownBlock(review.source, named) : null;
  const extras = npc.extras.flatMap((extra, i) => (isMoot(extra, block) ? [] : [{ extra, i }]));
  return (
    <Shell name={w.name.trim() || "Unnamed"} badge={!taken ? <Badge>Left out</Badge> : problem ? <Badge tone="blood">To put right</Badge> : <Badge tone="gold">Ready</Badge>}>
      {!!review?.same_name.length && <SameNames npc={npc} review={review} changes={changes} onChange={onChange} />}
      {twice && taken && <p className="text-xs text-gold">Another in this paste has the same name: both are made unless you leave one out.</p>}
      {taken && (
        <>
          <Basics npc={npc} w={w} changes={changes} book={book} edit={edit} updating={typeof changes.clash === "object"} />
          {npc.sheeted ? (
            <>
              <p className="text-mist">
                It has a full sheet. Once it is made, build on it as on any sheeted NPC{inScene ? ": it is one of the troupe’s NPCs, not a Quick NPC, and is put in the scene" : ""}.
              </p>
              {/* They stay when one is put right, as they are about several. */}
              <Guess npc={npc} part="traits" changes={changes} of={[]} />
              <SheetTraits w={w} book={book} review={review} edit={edit} />
            </>
          ) : (
            <Specialisations npc={npc} w={w} changes={changes} book={book} edit={edit} />
          )}
          <Numbers npc={npc} w={w} changes={changes} review={review} edit={edit} />
          {differing.length > 0 && <Differing lines={differing} onChoose={(key, whose) => onChange({ ...changes, lines: { ...changes.lines, [key]: whose } })} />}
          {extras.length > 0 && (
            <Extras extras={extras} changes={changes} onPlace={(i, to) => onChange({ ...changes, places: { ...changes.places, [i]: to } })} />
          )}
          <Field label="Staff notes" hint={npc.sheeted ? "Kept as a line of its stat block, which copies and prints leave out unless asked." : typeof changes.clash === "object" ? "Added after the notes it has." : undefined}>
            <Textarea rows={2} value={w.notes} onChange={(e) => edit({ notes: e.target.value })} />
          </Field>
          <ErrorText error={problem} />
        </>
      )}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Source text={npc.source} />
        {changes.clash !== "skip" && (
          <Button type="button" variant="ghost" onClick={() => onChange({ ...changes, out: !changes.out })}>
            {changes.out ? "Put it back" : "Leave this one out"}
          </Button>
        )}
      </div>
    </Shell>
  );
}

function Shell({ name, badge, children }: { name: string; badge: ReactNode; children: ReactNode }) {
  return (
    <li aria-label={name} className="flex min-w-0 flex-col gap-4 rounded-lg border border-ash p-3 text-sm sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words font-display text-lg text-gold">{name}</h3>
        {badge}
      </div>
      {children}
    </li>
  );
}

const Source = ({ text }: { text: string }) => (
  <details className="min-w-0 max-w-full">
    <summary className="cursor-pointer py-2 text-xs text-mist hover:text-parchment">What was pasted</summary>
    <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-xs text-mist">{text}</pre>
  </details>
);

/** What a part was guessed from, until staff change it. */
function Guess({ npc, part, changes, of }: { npc: ReadNpc; part: Part; changes: Changes; of: (keyof Whole)[] }) {
  const guess = npc.guesses[part];
  if (!guess || of.some((k) => changes.edits[k] !== undefined)) return null;
  return <p className="break-words text-xs text-gold">Check this. {guess}.</p>;
}

function SameNames({ npc, review, changes, onChange }: { npc: ReadNpc; review: Reviewed; changes: Changes; onChange: (c: Changes) => void }) {
  const here = review.same_name;
  const value = changes.clash === undefined ? null : typeof changes.clash === "object" ? changes.clash.update : changes.clash;
  const about = (s: Reviewed["same_name"][number]) =>
    [s.stock ? `Stock ${s.stock.rating}` : "Sheeted", s.npc_kind_name, s.quick && "a Quick NPC", s.archived && "archived", s.retired && "retired"].filter(Boolean).join(", ");
  return (
    <div className="rounded-md border border-gold/40 bg-gold/10 px-3 py-2">
      <RadioList
        label={`The troupe has ${here[0]!.name} already${here.length > 1 ? `, ${here.length} of them` : ` (${about(here[0]!)})`}`}
        labelClassName="mb-1 text-sm text-parchment"
        value={value}
        options={[
          { value: "skip", label: "Skip it" },
          { value: "another", label: "Make another with the same name" },
          ...here
            .filter((s) => s.stock && !npc.sheeted)
            .map((s) => ({ value: s.character_id, label: here.length > 1 ? `Update the one there: ${about(s)}` : "Update the one there", hint: "Keeps its picture, notes and what is marked on it, and anything the paste doesn’t say." })),
        ]}
        // What was typed for one choice stays for another.
        onChange={(to) => onChange({ ...changes, clash: to === "skip" || to === "another" ? to : { update: to } })}
      />
    </div>
  );
}

function Basics({ npc, w, changes, book, edit, updating }: { npc: ReadNpc; w: Whole; changes: Changes; book: Book; edit: Edit; updating: boolean }) {
  const kind = book.kinds.find((k) => k.key === w.kind);
  const [least, most] = [kind?.rating_min ?? 1, kind?.rating_max ?? 5];
  // One the kind doesn't go to is still shown, for what is wrong to make sense.
  const ratings = upTo(least, most);
  if (w.rating !== null && !ratings.includes(w.rating)) ratings.push(w.rating);
  const choose = (key: string) => edit({ kind: key, ...(key === "custom" && !w.custom ? { custom: NEW_CUSTOM } : {}) });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Field label="Name" hint={updating ? "The one it updates keeps its own." : undefined}>
            <Input maxLength={200} disabled={updating} value={w.name} onChange={(e) => edit({ name: e.target.value })} />
          </Field>
          <Guess npc={npc} part="name" changes={changes} of={["name"]} />
        </div>
        <div className="flex flex-col gap-1">
          <Field label="Kind">
            <Select value={w.kind} onChange={(e) => choose(e.target.value)}>
              {groupedKinds(book.kinds).map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.kinds.map((k: NpcKind) => (
                    <option key={k.key} value={k.key}>
                      {k.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Field>
          <Guess npc={npc} part="kind" changes={changes} of={["kind", "custom"]} />
        </div>
      </div>
      {w.kind === "custom" && <CustomKindFields custom={(w.custom ?? NEW_CUSTOM) as Custom} onChange={(custom) => edit({ custom })} />}
      {!npc.sheeted && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <Field label="Rating">
            <Select value={w.rating ?? ""} onChange={(e) => edit({ rating: Number(e.target.value) || null })}>
              {w.rating === null && <option value="">Choose…</option>}
              {ratings.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </Field>
          <Guess npc={npc} part="rating" changes={changes} of={["rating"]} />
        </div>
        <div className="flex flex-col gap-1">
          <Field label="How many">
            <Select value={w.count} onChange={(e) => edit({ count: Number(e.target.value) })}>
              {upTo(1, GROUP_MAX).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Guess npc={npc} part="count" changes={changes} of={["count"]} />
        </div>
        <Field label="Size">
          <Select value={w.giant} onChange={(e) => edit({ giant: e.target.value as Giant })}>
            <option value="">Human</option>
            {SIZES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>}
      {!npc.sheeted && w.count > 1 && (
        <details>
          <summary className="cursor-pointer py-2 text-mist hover:text-parchment">
            Members’ names{Object.keys(w.members).length > 0 && `: ${Object.values(w.members).filter(Boolean).join(", ")}`}
          </summary>
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            {upTo(1, w.count).map((n) => (
              <Input key={n} aria-label={`Member ${n}’s name`} placeholder={`Member ${n}`} maxLength={TRACK_NAME_MAX} value={w.members[n] ?? ""} onChange={(e) => edit({ members: { ...w.members, [n]: e.target.value } })} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function Specialisations({ npc, w, changes, book, edit }: { npc: ReadNpc; w: Whole; changes: Changes; book: Book; edit: Edit }) {
  const kind = book.kinds.find((k) => k.key === w.kind);
  const allowed = kind ? allowedPowers(kind, book.disciplines) : [];
  const has = (type: string, name: string) => w.specializations.some((s) => s.type === type && s.name === name);
  const options = (type: "skill" | "power", names: string[]) =>
    names
      .filter((n) => !has(type, n))
      .map((n) => (
        <option key={n} value={`${type}:${n}`}>
          {n}
        </option>
      ));
  const others = book.disciplines.filter((d) => !allowed.includes(d));
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-mist">Specialisations</h4>
      {w.specializations.length > 0 ? (
        <ul aria-label="Specialisations" className="flex flex-wrap gap-2">
          {w.specializations.map((s) => (
            <li key={`${s.type}:${s.name}`} className="flex items-center rounded-full border border-ash pl-3">
              {s.name}
              <Button type="button" variant="ghost" aria-label={`Remove ${s.name}`} onClick={() => edit({ specializations: w.specializations.filter((x) => x !== s) })}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-mist">None</p>
      )}
      <Guess npc={npc} part="specializations" changes={changes} of={["specializations"]} />
      <Select
        aria-label="Add a specialisation"
        className="sm:max-w-xs"
        value=""
        onChange={(e) => {
          const at = e.target.value.indexOf(":");
          edit({ specializations: [...w.specializations, { type: e.target.value.slice(0, at) as "skill" | "power", name: e.target.value.slice(at + 1) }] });
        }}
      >
        <option value="">Add a specialisation…</option>
        <optgroup label="Skills">{options("skill", book.skills)}</optgroup>
        {allowed.length > 0 && <optgroup label={`${kind!.name} list`}>{options("power", allowed)}</optgroup>}
        {kind?.elder && <optgroup label="Epic (Issue 1 p. 113)">{options("power", [ELDER])}</optgroup>}
        <optgroup label="Infernal (V20 LARP SRD)">{options("power", [INFERNAL_INVESTMENT])}</optgroup>
        {others.length > 0 && <optgroup label="Other disciplines (not on the list)">{options("power", others)}</optgroup>}
      </Select>
    </div>
  );
}

const NUMBERS = ["health", "willpower", "resource", "perTurn"] as const;

function Numbers({ npc, w, changes, review, edit }: { npc: ReadNpc; w: Whole; changes: Changes; review: Reviewed | undefined; edit: Edit }) {
  const n = review?.source?.numbers;
  const spends = n?.resource_name ?? "Blood";
  const book = { health: n?.health[0]?.book, willpower: n?.willpower.book, resource: n?.resource_size.book, perTurn: n?.resource_per_turn.book };
  const labels = { health: w.count > 1 ? "Health, each" : "Health", willpower: "Willpower", resource: spends, perTurn: `${spends} a round` };
  const own = NUMBERS.filter((k) => w[k] !== null && book[k] !== undefined && w[k] !== book[k]);
  const by = npc.sheeted ? "by its sheet" : "by the book";
  const bookPart = (part: string) => n?.health.find((h) => h.name === part)?.book;
  const ownParts = PARTS.filter((p) => npc.sheeted && (w.parts[p] ?? null) !== null && w.parts[p] !== bookPart(p));
  const fields = NUMBERS.filter((k) => (k !== "health" || !npc.sheeted) && (spends || (k !== "resource" && k !== "perTurn")));
  const track = (i: number, change: Partial<Whole["tracks"][number]>) => edit({ tracks: w.tracks.map((t, j) => (j === i ? { ...t, ...change } : t)) });
  const boxes = (text: string, least = 0) => Math.min(BOXES_MAX, Math.max(least, Math.floor(Number(text) || 0)));
  return (
    <div className="flex flex-col gap-3">
      {npc.sheeted && (
        <div className="flex flex-col gap-1">
          <div className="grid grid-cols-3 gap-3">
            {PARTS.map((p) => (
              <Field key={p} label={p} hint={bookPart(p) === undefined ? undefined : `${bookPart(p)} ${by}`}>
                <Input type="number" min={0} max={BOXES_MAX} placeholder={bookPart(p)?.toString()} value={w.parts[p] ?? ""} onChange={(e) => edit({ parts: { ...w.parts, [p]: e.target.value === "" ? null : boxes(e.target.value) } })} />
              </Field>
            ))}
          </div>
          <Guess npc={npc} part="health" changes={changes} of={["parts"]} />
        </div>
      )}
      <div className={`grid grid-cols-2 gap-3 ${npc.sheeted ? "sm:grid-cols-3" : "sm:grid-cols-4"}`}>
        {fields.map((k) => (
          <div key={k} className="flex flex-col gap-1">
            <Field label={labels[k]} hint={book[k] === undefined ? undefined : `${book[k]} ${by}`}>
              <Input type="number" min={0} max={BOXES_MAX} placeholder={book[k]?.toString()} value={w[k] ?? ""} onChange={(e) => edit({ [k]: e.target.value === "" ? null : boxes(e.target.value) })} />
            </Field>
            <Guess npc={npc} part={k} changes={changes} of={[k]} />
          </div>
        ))}
      </div>
      {own.length + ownParts.length > 0 && (
        <Button type="button" variant="ghost" className="self-start" onClick={() => edit({ ...Object.fromEntries(own.map((k) => [k, null])), ...(npc.sheeted && { parts: {} }) })}>
          Use Horatio’s numbers instead
        </Button>
      )}
      <Guess npc={npc} part="tracks" changes={changes} of={["tracks"]} />
      {w.tracks.map((t, i) => (
        <div key={i} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label="Extra track">
              <Input maxLength={TRACK_NAME_MAX} value={t.name} onChange={(e) => track(i, { name: e.target.value })} />
            </Field>
          </div>
          <div className="w-20">
            <Field label="Boxes">
              <Input type="number" min={1} max={BOXES_MAX} value={t.boxes} onChange={(e) => track(i, { boxes: boxes(e.target.value, 1) })} />
            </Field>
          </div>
          <Button type="button" variant="ghost" aria-label={`Remove ${t.name || "this track"}`} onClick={() => edit({ tracks: w.tracks.filter((_, j) => j !== i) })}>
                Remove
              </Button>
        </div>
      ))}
      {w.tracks.length < TRACKS_MAX && (
        <Button type="button" variant="secondary" className="self-start" onClick={() => edit({ tracks: [...w.tracks, { name: "", boxes: 3 }] })}>
          Add an extra track
        </Button>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="How it heals">
          <Input maxLength={NOTE_MAX} value={w.heals} onChange={(e) => edit({ heals: e.target.value })} />
        </Field>
        <Field label="What it resists">
          <Input maxLength={NOTE_MAX} value={w.resists} onChange={(e) => edit({ resists: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}

const lineText = (l: Pick<Words, "label" | "text">) => [l.label, l.text].filter(Boolean).join(": ") || "Left out";

function Differing({ lines, onChoose }: { lines: Difference[]; onChoose: (key: string, whose: Whose) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-mist">Lines that aren’t as Horatio has them</h4>
      {lines.map((l) => (
        <RadioList
          key={l.key}
          label={l.about}
          labelClassName="text-xs text-mist"
          value={l.whose}
          options={[
            { value: "pasted", label: <Choice words={lineText(l.pasted)} />, hint: "As pasted, kept on its stat block" },
            { value: "horatio", label: <Choice words={l.own.text ? lineText(l.own) : "No such line"} />, hint: l.own.text ? "Horatio’s, which follows its rating and kind" : "Leaves it off the stat block" },
          ]}
          onChange={(whose) => onChoose(l.key, whose)}
        />
      ))}
    </div>
  );
}

const Choice = ({ words }: { words: string }) => <span className="break-words">{words}</span>;

const PLACES: [Place, string][] = [["notes", "Staff notes"], ["block", "Its stat block"], ["out", "Leave out"]];

function Extras({ extras, changes, onPlace }: { extras: { extra: Extra; i: number }[]; changes: Changes; onPlace: (i: number, to: Place) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-mist">What else it says</h4>
      <p className="text-xs text-mist">Horatio found no place for these lines. Say where each is kept.</p>
      <ul aria-label="What else it says" className="flex flex-col divide-y divide-ash">
        {extras.map(({ extra: e, i }) => (
          <li key={i} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:justify-between">
            <Long text={e.text} />
            <Select aria-label={`Where to keep “${e.text.slice(0, 60)}”`} className="shrink-0 sm:w-40" value={changes.places[i] ?? e.to} onChange={(ev) => onPlace(i, ev.target.value as Place)}>
              {PLACES.filter(([to]) => to !== "block" || e.text.length <= TEXT_MAX).map(([to, label]) => (
                <option key={to} value={to}>
                  {label}
                </option>
              ))}
            </Select>
          </li>
        ))}
      </ul>
    </div>
  );
}

const SHORT = 300;

/** Some of the paste, a long piece of it cut short until asked for. */
export function Long({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  return (
    <p className="min-w-0 whitespace-pre-wrap break-words">
      {all || text.length <= SHORT ? text : `${text.slice(0, SHORT)}… `}
      {text.length > SHORT && (
        <Button type="button" variant="ghost" onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </Button>
      )}
    </p>
  );
}
