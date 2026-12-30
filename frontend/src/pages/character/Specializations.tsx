import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { CharacterOut, SheetTraitOut, TraitOut } from "../../api/types";
import { Button, ErrorText, Input } from "../../components/ui";
import { useAction } from "../../hooks";
import { ruleAbout } from "../troupe/teacherRules";
import { ChoiceSelect } from "./ChoiceSelect";
import { detailNeed, detailNeeded, FIELD_PLACEHOLDER, fieldNeeded } from "./fields";
import { TeacherPicker, useTeacherOptions, type Bought } from "./TeacherPicker";
import { hasTeacher, NO_TEACHER, teacherFields, type TeacherChoice } from "./teachers";

const CUSTOM = "Custom";
const NO_FIELDS = new Set<string>();

export function useSpecializations(characterId: string) {
  return useQuery({
    queryKey: ["specializations", characterId],
    queryFn: () =>
      unwrap(api.GET("/api/characters/{character_id}/specializations", { params: { path: { character_id: characterId } } })),
  });
}

export type Kind = NonNullable<ReturnType<typeof useSpecializations>["data"]>[number];

const teacherRulesQuery = (characterId: string) => ({
  queryKey: ["character-teacher-rules", characterId],
  queryFn: () => unwrap(api.GET("/api/characters/{character_id}/teacher-rules", { params: { path: { character_id: characterId } } })),
});

/** The troupe's teacher rules that apply to the character now (horatio.teaching). */
export function useTeacherRules(characterId: string, enabled: boolean) {
  return useQuery({ ...teacherRulesQuery(characterId), enabled });
}

/**
 * A skill or background's specialisations, under it on the sheet: what the
 * character has, and (if they can edit) a way to add another or remove one.
 * Options come from the troupe's list where it has one. Ones held without the skill
 * or background (`orphaned`: an import, or an older sheet) can only be removed.
 * An NPC's are set straight, in the quick builder, with no teacher and no
 * experience spent (#1360).
 */
export function SpecializationRow({
  character,
  kind,
  editable,
  orphaned = false,
  tuck = "",
}: {
  character: CharacterOut;
  kind: Kind;
  editable: boolean;
  orphaned?: boolean;
  /** Classes that hide its + Add and × while the sheet is read on a phone. */
  tuck?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  // One a teacher rule is about, waiting for its teacher before it is added.
  const [teaching, setTeaching] = useState<{ name: string; detail: string; label: string } | null>(null);
  const [teacher, setTeacher] = useState<TeacherChoice>(NO_TEACHER);
  const npc = character.kind === "npc";
  const rules = useTeacherRules(character.id, editable && !npc);
  const bought: Bought | null = teaching ? { category: kind.category, name: teaching.name, detail: teaching.detail, rating: 1, current: 0 } : null;
  // The sheet's guess was wrong when the server says it needs none: add it as it is.
  const needless = useTeacherOptions(character.id, bought).data === null;
  // The list it shows is asked again first, before the rest of the page.
  const change = useAction(
    (body: { name: string; detail: string; rating: number; teacher?: string; teacher_id?: string }): Promise<unknown> =>
      npc
        ? unwrap(
            api.PUT("/api/characters/{character_id}/npc/ratings", {
              params: { path: { character_id: character.id } },
              body: { category: kind.category, name: body.name, detail: body.detail, rating: body.rating },
            }),
          )
        : unwrap(
            api.PUT("/api/characters/{character_id}/traits", {
              params: { path: { character_id: character.id } },
              body: { category: kind.category, teacher: "", ...body },
            }),
          ),
    [["specializations", character.id]],
    // The one asked its teacher for, unless another is by now.
    { done: (_, body) => setTeaching((now) => (now?.name === body.name && now.detail === body.detail ? null : now)) },
  );
  const client = useQueryClient();
  /** Add one, first asking for its teacher where a rule is about it. */
  const add = async (name: string, detail: string) => {
    if (npc) return change.mutate({ name, detail, rating: 1 });
    // Picked before the rules arrived: they are waited for.
    const applying = rules.data ?? (await client.fetchQuery(teacherRulesQuery(character.id)));
    if ((applying ?? []).some((r) => ruleAbout(r, kind.category, name))) {
      setTeaching({ name, detail, label: name === CUSTOM ? detail : name });
      setTeacher(NO_TEACHER);
    } else change.mutate({ name, detail, rating: 1 });
  };
  const held = kind.held.map((h) => {
    const name = h.name ?? "";
    const detail = h.detail ?? "";
    return { name, detail, label: name === CUSTOM ? detail : detail ? `${name}: ${detail}` : name };
  });
  const heldLabels = new Set(held.map((h) => h.label));
  const options = kind.options.filter((o) => !heldLabels.has(o));
  // How many it may hold, by the rules' checks (the troupe's chart of languages, two
  // a dot with Natural Linguist), counting only those not given by another trait.
  const allowed = kind.allowed ?? kind.parent_rating;
  const room = !orphaned && kind.counted < Math.max(allowed, 1);
  const pick = (option: string) => {
    // A troupe's options and free text are both stored as Custom with the text.
    void (kind.from_troupe ? add(CUSTOM, option) : add(option, ""));
    setOpen(false);
  };
  const missing = kind.counted < allowed;

  return (
    <div className="mb-1 ml-3 border-l border-ash pl-3 text-xs">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className={kind.counted > allowed ? "text-blood-bright" : missing ? "text-gold" : "text-mist"}>
          {orphaned ? `${kind.name} without ${kind.parent_name}` : `${kind.name} ${kind.counted} of ${allowed}`}
        </span>
        {held.map((h) => (
          <span key={`${h.name}/${h.detail}`} className="inline-flex items-center gap-1 rounded border border-ash px-1.5 text-parchment">
            {h.label}
            {editable && (
              <button
                aria-label={`Remove ${h.label}`}
                className={`text-mist hover:text-blood-bright ${tuck}`}
                onClick={() => change.mutate({ name: h.name, detail: h.detail, rating: 0 })}
              >
                ×
              </button>
            )}
          </span>
        ))}
        {editable && room && (
          <button
            aria-label={`Add to ${kind.name}`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={`rounded border px-1.5 ${open ? "border-gold text-gold" : `border-dashed border-mist/60 text-mist hover:border-gold hover:text-gold ${tuck}`}`}
          >
            {open ? "Close" : "+ Add"}
          </button>
        )}
      </span>
      {/* Only those counted against the skill need it: not ones another trait gives. */}
      {orphaned && kind.counted > 0 && <p className="mt-1 text-mist">{orphanedText(kind)}</p>}
      {open && (
        <div className="mt-1.5 flex flex-col gap-1.5 rounded border border-ash bg-night/50 p-2">
          <div className="flex flex-wrap gap-1">
            {options.map((o) => (
              <button
                key={o}
                disabled={change.isPending}
                onClick={() => pick(o)}
                className="rounded border border-ash px-1.5 py-0.5 text-parchment hover:border-gold hover:text-gold"
              >
                {o}
              </button>
            ))}
            {options.length === 0 && !kind.custom && <span className="text-mist">Nothing left to choose.</span>}
          </div>
          {kind.custom && (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                void add(CUSTOM, text.trim());
                setText("");
                setOpen(false);
              }}
            >
              <Input aria-label={`Name a ${kind.name}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Or name your own" className="min-h-7 w-44 py-0.5 text-xs" />
              <Button type="submit" variant="secondary" className="min-h-7 px-2 py-0.5 text-xs" disabled={!text.trim() || change.isPending}>
                Add
              </Button>
            </form>
          )}
        </div>
      )}
      {teaching && (
        <div className="mt-1.5 flex flex-col gap-1.5 rounded border border-ash bg-night/50 p-2">
          <span className="text-parchment">Add {teaching.label}</span>
          <TeacherPicker
            characterId={character.id}
            bought={bought!}
            label={teaching.label}
            value={teacher}
            onChange={setTeacher}
          />
          <span className="flex flex-wrap gap-1.5">
            <Button
              variant="secondary"
              className="min-h-7 px-2 py-0.5 text-xs"
              disabled={!(needless || hasTeacher(teacher)) || change.isPending}
              onClick={() =>
                change.mutate({ name: teaching.name, detail: teaching.detail, rating: 1, ...teacherFields(teacher) })
              }
            >
              {needless ? "Add" : "Add with this teacher"}
            </Button>
            <Button variant="ghost" className="min-h-7 px-2 py-0.5 text-xs" onClick={() => setTeaching(null)}>
              Cancel
            </Button>
          </span>
        </div>
      )}
      <ErrorText error={change.error} />
    </div>
  );
}

/** What to do about specialisations held without their skill or background. */
export function orphanedText(kind: Pick<Kind, "category" | "parent_name">): string {
  const text = `Take ${kind.parent_name} to keep them, or remove them.`;
  // The native tongue is no language from Linguistics, so it isn't listed (MET: VTM p. 94).
  return kind.category === "linguistics_specializations" ? `${text} A native tongue needs no Linguistics and isn't listed here.` : text;
}

/** The kinds of specialisation the character holds some of without the skill or
 * background they specialise, which the sheet would otherwise not show. */
export function orphanedKinds(kinds: Kind[], traits: Pick<SheetTraitOut, "category" | "name" | "rating">[]): Kind[] {
  return kinds.filter(
    (k) => k.held.length > 0 && !traits.some((t) => t.category === k.parent_category && t.name === k.parent_name && t.rating !== 0),
  );
}

/** A Crafts, Performance or Science held without its field: set one. Or a Retainer
 * or identity held without a name, from before each was named: name it (`named`).
 * Or a merit or flaw held without the particular it turns on, from before it was
 * asked: name it (`asks`, its catalogue entry: whom Intolerance is of, #1412). */
export function SetField({
  character,
  trait,
  named,
  asks,
  taken,
  suggested,
}: {
  character: CharacterOut;
  trait: Pick<SheetTraitOut, "category" | "name">;
  named?: string;
  asks?: TraitOut;
  /** What the trait's other copies are for, not to choose again (#1434). */
  taken?: string[];
  /** The one choice it can be for, to start on for the player to confirm (#1434). */
  suggested?: string;
}) {
  const [field, setField] = useState(suggested ?? "");
  const save = useAction(() =>
    unwrap(
      api.PUT("/api/characters/{character_id}/traits/detail", {
        params: { path: { character_id: character.id } },
        body: { category: trait.category, name: trait.name, detail: field.trim() },
      }),
    ),
  );
  if (asks) {
    return (
      <div className="-mt-0.5 mb-1 ml-3 flex flex-wrap items-center gap-1.5 border-l border-blood/60 pl-3 text-xs">
        <span className="text-blood-bright">
          {detailNeeded(trait.name)}.{asks.detail_asks && ` ${asks.detail_asks}`}
        </span>
        {asks.choices ? (
          <ChoiceSelect label={`${trait.name} detail`} className="min-h-8 py-1 text-xs" choices={asks.choices} fields={NO_FIELDS} value={field} onChange={setField} taken={taken} />
        ) : (
          <Input
            aria-label={`${trait.name} detail`}
            value={field}
            onChange={(e) => setField(e.target.value)}
            placeholder={detailNeed(asks)?.placeholder}
            className="min-h-8 w-48 py-1 text-xs"
          />
        )}
        <Button variant="secondary" className="min-h-8 px-2 py-1 text-xs" disabled={!field.trim() || save.isPending} onClick={() => save.mutate(undefined)}>
          Set
        </Button>
        <ErrorText error={save.error} />
      </div>
    );
  }
  return (
    <div className={`-mt-0.5 mb-1 ml-3 flex flex-wrap items-center gap-1.5 border-l pl-3 text-xs ${named ? "border-ash" : "border-blood/60"}`}>
      <span className={named ? "text-mist" : "text-blood-bright"}>{named ? `Name this ${named}` : fieldNeeded(trait.name)}:</span>
      <Input
        aria-label={`${trait.name} ${named ? "name" : "field"}`}
        value={field}
        onChange={(e) => setField(e.target.value)}
        placeholder={named ? detailNeed({ name: trait.name, needs_field: false, instance: named })?.placeholder : FIELD_PLACEHOLDER}
        className="min-h-8 w-40 py-1 text-xs"
      />
      <Button variant="secondary" className="min-h-8 px-2 py-1 text-xs" disabled={!field.trim() || save.isPending} onClick={() => save.mutate(undefined)}>
        Set
      </Button>
      <ErrorText error={save.error} />
    </div>
  );
}
