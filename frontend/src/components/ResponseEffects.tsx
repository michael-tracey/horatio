import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../api/client";
import type { EffectIn, LowerIn, ResponseEffectsOut, WorkItemOut } from "../api/types";
import { kept } from "../draft";
import { useAction } from "../hooks";
import { LowerBackgroundForm } from "./LowerBackground";
import { Button, ErrorText, Field, Select } from "./ui";

type Kind = EffectIn["kind"];
type AwardKind = NonNullable<EffectIn["award"]>;
type Finding = NonNullable<EffectIn["finding"]>;

/** One effect staff can choose: `key` tells apart the letter awards, all of kind "letter_award", and the findings. */
export type EffectChoice = { key: string; kind: Kind; award?: AwardKind; finding?: Finding; label: string; aimed: boolean };

/**
 * What examining a letter can find (#1495), for an Examine a letter action not yet resolved:
 * nothing, a forgery (only of a letter that is one), or who really wrote it.
 */
function findingChoices(effects: ResponseEffectsOut): EffectChoice[] {
  const e = effects.examining;
  if (!e || e.found) return [];
  const choice = (finding: Finding, words: string): EffectChoice => ({ key: `letter_examined:${finding}`, kind: "letter_examined", finding, label: `Examining “${e.subject}”: ${words}`, aimed: false });
  return [choice("nothing", "nothing found"), ...(e.forged_as ? [choice("forgery", "it's a forgery")] : []), choice("writer", `written by ${e.sender_name}`)];
}

/**
 * The effects staff can apply, as the list offers them; effects on another character need one
 * chosen. An Examine a letter action's findings come first (#1495). Then the letter awards the
 * troupe turned on (#1494), each for the response's character until the troupe's next cycle opens.
 */
export function effectChoices(effects: ResponseEffectsOut): EffectChoice[] {
  const cost = effects.indirect_cost;
  const plain = (kind: Kind, label: string, aimed: boolean): EffectChoice => ({ key: kind, kind, label, aimed });
  return [
    ...findingChoices(effects),
    plain("hungry_dead", "Call of the Hungry Dead: another character loses 1 action, once (p. 181)", true),
    ...(cost ? [plain("indirect_attack", `Indirect influence attack: another character loses ${cost} ${cost === 1 ? "action" : "actions"} (p. 512)`, true)] : []),
    plain("crafts", "Crafts: Resources +1 this month (p. 93)", false),
    plain("performance", "Performance: Fame +1 this month (p. 96)", false),
    plain("overtaxed", "Overtaxed Resources: −2 for six games or three months (p. 103)", false),
    ...(effects.recovering && !effects.halved ? [plain("recovery", "Recovering from overtaxing: halve the wait (p. 103)", false)] : []),
    plain("lowered", "Lower a background: any character's, for a while (p. 98)", true),
    ...effects.letter_awards.map(
      (a): EffectChoice => ({ key: `letter_award:${a.kind}`, kind: "letter_award", award: a.kind, label: `${a.name}: one letter, until the next cycle opens`, aimed: false }),
    ),
  ];
}

/**
 * What a response does besides its words (backend: horatio.downtime_effects): actions
 * another character loses, a background raised or lowered for a while, a letter award
 * (#1494). Folded away until staff open it, and only for storytellers and assistants.
 */
export function ResponseEffects({ item }: { item: WorkItemOut }) {
  // An Examine a letter action (#1495) is resolved here, with what was found.
  const examining = item.keyword_key === "examine_letter";
  const [open, setOpen] = useState(false);
  // A Craft or Perform action (#509) comes with its boost ready to apply.
  const boost: Kind | "" = item.keyword_key === "craft" ? "crafts" : item.keyword_key === "perform" ? "performance" : "";
  // The chosen effect's key.
  const [kind, setKind] = useState<string>(boost);
  const [target, setTarget] = useState("");
  const client = useQueryClient();
  const key = ["response-effects", item.id];
  const path = { params: { path: { response_id: item.id } } };
  const effects = useQuery({ queryKey: key, queryFn: () => unwrap(api.GET("/api/responses/{response_id}/effects", path)), enabled: open });
  const apply = useAction(
    async ({ choice, lowered }: { choice: EffectChoice; lowered?: LowerIn }) => {
      const found = await unwrap(
        api.POST("/api/responses/{response_id}/effects", { ...path, body: { kind: choice.kind, award: choice.award ?? null, finding: choice.finding ?? null, character_id: target || null, lowered: lowered ?? null } }),
      );
      client.setQueryData(key, found);
      setKind((now) => kept(now, choice.key, ""));
      setTarget((now) => kept(now, target, ""));
    },
    [["background-changes"], ["background-lowering"]],
  );
  const remove = useAction(
    async (id: string) => {
      client.setQueryData(key, await unwrap(api.DELETE("/api/responses/{response_id}/effects/{effect_id}", { params: { path: { response_id: item.id, effect_id: id } } })));
    },
    [["background-changes"], ["background-lowering"]],
  );

  if (!open)
    return (
      <Button variant="ghost" className="self-start px-0" aria-expanded={false} onClick={() => setOpen(true)}>
        {examining ? "What examining the letter found, and other effects…" : "Effects on allowances and backgrounds…"}
      </Button>
    );
  const data = effects.data;
  const choices = data ? effectChoices(data) : [];
  const chosen = choices.find((c) => c.key === kind);
  return (
    <section className="flex flex-col gap-2 border-t border-ash pt-2" aria-label={`Effects of ${item.character_name}'s action`}>
      <Button variant="ghost" className="self-start px-0" aria-expanded onClick={() => setOpen(false)}>
        {examining ? "What examining the letter found, and other effects" : "Effects on allowances and backgrounds"}
      </Button>
      <ErrorText error={effects.error} />
      {data?.examining && (
        <p className="text-sm text-mist">
          {item.character_name} reads “{data.examining.subject}” as from {data.examining.shown_sender}.{" "}
          {data.examining.forged_as ? `${data.examining.sender_name} forged it, as ${data.examining.forged_as}.` : `${data.examining.sender_name} wrote it.`} What you find shows on the letter for{" "}
          {item.character_name} alone.
        </p>
      )}
      {data && data.applied.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {data.applied.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span className="text-gold">{a.text}</span>
              <Button variant="ghost" className="min-h-8 px-2" aria-label={`Take back ${a.text}`} disabled={remove.isPending} onClick={() => remove.mutate(a.id)}>
                Take back
              </Button>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <form
          className="grid gap-2 sm:grid-cols-[2fr_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (chosen && kind !== "lowered") apply.mutate({ choice: chosen });
          }}
        >
          <Field label="Effect">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Choose…</option>
              {choices.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          {chosen?.aimed ? (
            <Field label="On">
              <Select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Choose…</option>
                {data.targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <span className="text-xs text-mist sm:pb-2">{chosen ? `On ${item.character_name}` : ""}</span>
          )}
          {kind !== "lowered" && (
            <Button type="submit" variant="secondary" disabled={!chosen || (chosen.aimed && !target) || apply.isPending}>
              Apply
            </Button>
          )}
        </form>
      )}
      {/* Lowering a background asks which, by how much, how it comes back and why. */}
      {data && chosen && kind === "lowered" && target && (
        <LowerBackgroundForm
          key={target}
          characterId={target}
          characterName={data.targets.find((t) => t.id === target)?.name ?? ""}
          pending={apply.isPending}
          onLower={(lowered) => apply.mutate({ choice: chosen, lowered })}
        />
      )}
      {boost && (
        <p className="text-xs text-mist">
          {item.character_name} took {item.keyword_actions === 1 ? "1 " + item.keyword + " action" : `${item.keyword_actions} ${item.keyword} actions`} this cycle. Two, one to
          make or rehearse and one to sell or perform, raise {boost === "crafts" ? "Resources" : "Fame"} by 1 for the month.
        </p>
      )}
      <ErrorText error={apply.error ?? remove.error} />
    </section>
  );
}
