import type { FeedingIn, MyDowntime, MyFeedingOut } from "../../api/types";
import { useClanName } from "../../components/ClanNames";
import { Button, Card, Field, Input, Notice, Select } from "../../components/ui";
import { herdShared, needText, tally } from "../../feeding";
import { Patrols, RackFeeding, TerritoryChoice } from "./FeedingVessels";
import type { KeywordFeeding } from "./keywords";

/** Why the Feeding section is closed under Quick Hands, Quick Work (Vol. II Issue 1, p. 76). */
export const QUICK_HANDS_FEEDING =
  "Using Quick Hands, Quick Work, you don't feed this cycle: no feeding actions, no Herd of your own and no Herd from others. You start the next game at half Blood. You can still give your Herd to others.";

/** What turning Quick Hands, Quick Work on takes out of the Feeding section. */
export function withoutFeeding(value: FeedingIn): FeedingIn {
  return { ...value, actions: 0, herd_own: 0, territory: "" };
}

/**
 * The Feeding section of the downtime form: feeding actions out of the general
 * actions, and the character's Herd shared out (its own feeding, gifts to other
 * characters, saved for game, other), never more dots than it has; and with Blood
 * Resonance, the humor the character hunts for; with feeding territories, the
 * territory it feeds in and its patrols. With the Rack, a vessel taken from it stands
 * in for the actions and Herd. The tally is advisory; storytellers decide. Under
 * Quick Hands, Quick Work the character doesn't feed: only giving its Herd away and
 * patrols are left.
 */
export function FeedingCard({
  feeding,
  value,
  onChange,
  actionsLeft,
  characterId,
  onDowntime,
  quickHands = false,
  keywords,
}: {
  feeding: MyFeedingOut;
  value: FeedingIn;
  onChange: (value: FeedingIn) => void;
  /** General actions not spent elsewhere on the form. */
  actionsLeft: number;
  characterId: string;
  /** The downtime as taking a vessel left it. */
  onDowntime: (saved: MyDowntime) => void;
  /** Quick Hands, Quick Work is on this cycle. */
  quickHands?: boolean;
  /**
   * With keywords (#509): whether the form offers Feed and Patrol, whose answers are the
   * feeding actions, the territory and the patrols, and what they give now.
   */
  keywords?: { feed: boolean; patrol: boolean; fromAnswers: KeywordFeeding };
}) {
  const named = useClanName();
  const { needed, reasons } = needText(feeding.need);
  const territory = feeding.territories.find((t) => t.id === value.territory);
  const counted = tally(feeding.need, value, feeding.received, territory?.name);
  const shared = herdShared(value);
  const gifts = value.gifts ?? [];
  const locked = feeding.locked;
  const number = (n: string) => Math.max(0, Number(n) || 0);
  const setGift = (i: number, change: Partial<(typeof gifts)[number]>) =>
    onChange({
      ...value,
      gifts: gifts.map((g, j) => (j === i ? { ...g, ...change } : g)),
    });
  const hunted = feeding.humors.find((h) => h.key === value.resonance);
  const unchosen = feeding.recipients.filter((r) => !gifts.some((g) => g.character_id === r.character_id));

  const noFeeding = quickHands && <Notice>{QUICK_HANDS_FEEDING}</Notice>;
  // Feed and Patrol answers stand in for the section's own feeding actions, territory and
  // patrols, but for what was entered here before the form had them.
  const fromAnswers = keywords?.fromAnswers;
  const byFeed = !!keywords?.feed && (fromAnswers?.actions != null || (!value.actions && !value.territory));
  const byPatrol = !!keywords?.patrol && (fromAnswers?.patrols != null || !(value.patrols ?? []).some((p) => p.actions));
  const fedIn = byFeed && value.territory ? feeding.territories.find((t) => t.id === value.territory) : undefined;
  const patrols = byPatrol ? (
    (value.patrols ?? []).length > 0 && (
      <p className="mt-3 text-sm">
        Patrolling{" "}
        {(value.patrols ?? [])
          .map(
            (p) =>
              `${feeding.territories.find((t) => t.id === p.territory_id)?.name ?? "a territory"} (${p.actions === 1 ? "1 action" : `${p.actions} actions`})`,
          )
          .join(", ")}
        , from your Patrol actions.
      </p>
    )
  ) : (
    <Patrols feeding={feeding} value={value} onChange={onChange} actionsLeft={actionsLeft} />
  );

  if (feeding.rack)
    return (
      <Card title="Feeding">
        {locked && <Notice>A storyteller has answered your feeding, so it can no longer change.</Notice>}
        {/* What its clan weakness says about feeding, as without the Rack: a Ventrue's prey says which cards suit it (#1218). */}
        {!noFeeding &&
          (feeding.need.notes ?? []).map((n) => (
            <p key={n} className="mb-2 text-xs text-mist">
              {named(n)}
            </p>
          ))}
        {noFeeding || <RackFeeding feeding={feeding} characterId={characterId} onDowntime={onDowntime} />}
        <div className="mt-3 sm:max-w-sm">
          <Field label="Where and how">
            <Input disabled={locked} value={value.where ?? ""} onChange={(e) => onChange({ ...value, where: e.target.value })} placeholder="Optional" />
          </Field>
        </div>
        {patrols}
      </Card>
    );

  return (
    <Card title="Feeding">
      {noFeeding || (
        <p className="mb-3 text-sm">
          You need <strong className="text-gold">{needed}</strong> feeding this cycle: {named(reasons)}.
          {/* What the character's clan weakness says about feeding (#1197): a Giovanni's painful bite. */}
          {(feeding.need.notes ?? []).map((n) => (
            <span key={n} className="block text-xs text-mist">
              {named(n)}
            </span>
          ))}
        </p>
      )}
      {locked && <Notice>A storyteller has answered your feeding, so it can no longer change.</Notice>}
      {!quickHands && (
        <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
          {byFeed ? (
            <p className="text-sm">
              <strong className="text-gold">{value.actions === 1 ? "1 feeding action" : `${value.actions ?? 0} feeding actions`}</strong>
              {fedIn && `, and feeding in ${fedIn.name}`}, from your Feed actions below.{" "}
              <span className="text-mist">To feed, choose Feed for one of your actions.</span>
            </p>
          ) : (
            <Field label="Actions spent feeding" hint={`Taken from your downtime actions (${actionsLeft} left).`}>
              <Input
                type="number"
                min={0}
                max={(value.actions ?? 0) + Math.max(0, actionsLeft)}
                disabled={locked}
                value={value.actions ?? 0}
                onChange={(e) => onChange({ ...value, actions: number(e.target.value) })}
              />
            </Field>
          )}
          <Field label="Where and how">
            <Input disabled={locked} value={value.where ?? ""} onChange={(e) => onChange({ ...value, where: e.target.value })} placeholder="Optional" />
          </Field>
        </div>
      )}
      {!quickHands && feeding.humors.length > 0 && (
        <div className="mt-3 sm:max-w-sm">
          <Field
          label="Resonance you hunt for"
          hint={hunted ? `${hunted.name} blood brings ${hunted.feelings}. Staff say what you found.` : "Blood Resonance (Vol. 2, pp. 294-297): the humor you look for. Staff say what you found."}
        >
          <Select disabled={locked} value={value.resonance ?? ""} onChange={(e) => onChange({ ...value, resonance: e.target.value as FeedingIn["resonance"] })}>
            <option value="">Any</option>
            {feeding.humors.map((h) => (
              <option key={h.key} value={h.key}>
                {h.name}
              </option>
            ))}
          </Select>
          </Field>
        </div>
      )}
      {!quickHands && !byFeed && <TerritoryChoice feeding={feeding} value={value} onChange={onChange} />}
      {patrols}

      {feeding.herd > 0 && (
        <fieldset className="mt-4 flex flex-col gap-3 border-t border-ash pt-3" disabled={locked}>
          <legend className="sr-only">Herd</legend>
          <p className="text-sm">
            Herd:{" "}
            <span className={shared > feeding.herd ? "text-blood-bright" : "text-mist"}>
              {shared} of your {feeding.herd} {feeding.herd === 1 ? "dot" : "dots"} shared out
            </span>
            {feeding.need.herd_factor !== 1 && (
              <span className="text-mist"> · {feeding.need.herd_factor === 0 ? "your Herd doesn't count towards your own feeding" : `each dot counts ${feeding.need.herd_factor}×`}</span>
            )}
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            {!quickHands && (
              <Field label="Use for my feeding">
                <Input type="number" min={0} max={feeding.herd} value={value.herd_own ?? 0} onChange={(e) => onChange({ ...value, herd_own: number(e.target.value) })} />
              </Field>
            )}
            <Field label="Save for game" hint="Recorded for staff.">
              <Input type="number" min={0} max={feeding.herd} value={value.herd_saved ?? 0} onChange={(e) => onChange({ ...value, herd_saved: number(e.target.value) })} />
            </Field>
            <Field label="Other">
              <Input type="number" min={0} max={feeding.herd} value={value.herd_other ?? 0} onChange={(e) => onChange({ ...value, herd_other: number(e.target.value) })} />
            </Field>
          </div>
          {(value.herd_other ?? 0) > 0 && (
            <Field label="What the other dots are for">
              <Input value={value.herd_other_text ?? ""} onChange={(e) => onChange({ ...value, herd_other_text: e.target.value })} />
            </Field>
          )}
          {gifts.map((g, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_6rem_auto] sm:items-end">
              <Field label="Give to…">
                <Select value={g.character_id} onChange={(e) => setGift(i, { character_id: e.target.value })}>
                  {feeding.recipients
                    .filter((r) => r.character_id === g.character_id || unchosen.includes(r))
                    .map((r) => (
                      <option key={r.character_id} value={r.character_id}>
                        {r.name}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field label="Dots">
                <Input type="number" min={0} max={feeding.herd} value={g.amount ?? 0} onChange={(e) => setGift(i, { amount: number(e.target.value) })} />
              </Field>
              <Button variant="ghost" onClick={() => onChange({ ...value, gifts: gifts.filter((_, j) => j !== i) })}>
                Remove
              </Button>
            </div>
          ))}
          {unchosen.length > 0 && (
            <Button variant="secondary" className="self-start" onClick={() => onChange({ ...value, gifts: [...gifts, { character_id: unchosen[0]!.character_id, amount: 1 }] })}>
              Give Herd to another character
            </Button>
          )}
        </fieldset>
      )}

      {!quickHands && feeding.received.length > 0 && (
        <ul className="mt-4 text-sm">
          {feeding.received.map((r) => (
            <li key={r.character_id}>
              {r.character_name} gave you {r.amount} Herd.
              {!r.submitted && <span className="text-mist"> (Not submitted yet.)</span>}
            </li>
          ))}
        </ul>
      )}
      {!quickHands && (
        <p role="status" className={`mt-4 text-sm ${counted.enough ? "text-gold" : "text-mist"}`}>
          {counted.text}
        </p>
      )}
    </Card>
  );
}
