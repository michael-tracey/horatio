import { useState, type ReactNode } from "react";
import type { FightCardOut, FightLine, FightOut } from "../../api/types";
import { Badge, Button, ErrorText, Select } from "../../components/ui";
import { ATTACKS, attackState, celerityWords, HOLD_BONUS, type CardChange } from "./fight";

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

/** A pressed-or-not button for Acted and Holds. */
function Toggle({ on, label, onClick, disabled }: { on: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "inline-flex min-h-10 items-center rounded-full border px-3 text-sm disabled:opacity-50",
        on ? "border-gold/60 bg-gold/10 text-gold" : "border-line text-mist hover:text-parchment",
      )}
    >
      {on ? `✓ ${label}` : label}
    </button>
  );
}

/**
 * The fight in the scene (issue #1369): Start a fight, or the turn and round with Next
 * round, Next turn and End fight. Rounds are counted, never timed. `names` are the
 * pinned characters', to say who started it.
 */
export function FightBar({
  fight,
  pinned,
  names,
  online,
  pending,
  error,
  onStart,
  onNext,
  onEnd,
}: {
  fight: FightOut | null | undefined;
  pinned: string[];
  names: Map<string, string>;
  online: boolean;
  pending: boolean;
  error: unknown;
  onStart: (startedBy: string | null) => void;
  onNext: (to: "round" | "turn") => void;
  onEnd: () => void;
}) {
  const [starting, setStarting] = useState(false);
  const [startedBy, setStartedBy] = useState("");
  const [ending, setEnding] = useState(false);
  const needs = !online && <p className="text-xs text-mist">The fight needs a connection.</p>;

  if (!fight) {
    if (pinned.length === 0) return null;
    return (
      <section aria-label="Fight" className="flex flex-col gap-2">
        {starting ? (
          <div className="flex max-w-md flex-col gap-2 rounded-lg border border-ash bg-dusk p-3">
            <label className="flex flex-col gap-1 text-sm">
              Who started it?
              <Select value={startedBy} onChange={(e) => setStartedBy(e.target.value)}>
                <option value="">Nobody in the scene</option>
                {pinned.map((id) => (
                  <option key={id} value={id}>
                    {names.get(id) ?? "Someone"}
                  </option>
                ))}
              </Select>
              <span className="text-xs text-mist">They take a surprise action before the initiative order.</span>
            </label>
            <div className="flex gap-2">
              <Button
                disabled={pending || !online}
                onClick={() => {
                  onStart(startedBy || null);
                  setStarting(false);
                  setStartedBy("");
                }}
              >
                Start
              </Button>
              <Button variant="secondary" onClick={() => setStarting(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="secondary" className="self-start" disabled={!online} onClick={() => setStarting(true)}>
            Start a fight
          </Button>
        )}
        {needs}
        <ErrorText error={error} />
      </section>
    );
  }

  const more = fight.round < fight.last_round;
  return (
    <section aria-label="Fight" className="flex flex-col gap-2 rounded-lg border border-blood/60 bg-dusk p-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-lg text-gold">
          Turn {fight.turn} · {fight.round_name}
        </h2>
        <span className="text-xs text-mist">
          {fight.round === 0 ? "Everyone acts, in initiative order." : "Only those fast enough act this round, in initiative order."}
          {" "}A standard and a simple action each.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {more && (
          <Button disabled={pending || !online} onClick={() => onNext("round")}>
            Next round
          </Button>
        )}
        <Button variant={more ? "secondary" : "primary"} disabled={pending || !online} onClick={() => onNext("turn")}>
          Next turn
        </Button>
        {ending ? (
          <>
            <span className="text-sm">End the fight? Who acted and the counters are cleared.</span>
            <Button
              variant="danger"
              disabled={pending || !online}
              onClick={() => {
                onEnd();
                setEnding(false);
              }}
            >
              End it
            </Button>
            <Button variant="ghost" onClick={() => setEnding(false)}>
              Keep going
            </Button>
          </>
        ) : (
          <Button variant="ghost" disabled={!online} onClick={() => setEnding(true)}>
            End fight
          </Button>
        )}
      </div>
      {needs}
      <ErrorText error={error} />
    </section>
  );
}

/**
 * One card's part in the round: Acted or Holds, the +5 a hold gives, the attacks at
 * it against the book's limits (core p. 282), and its Celerity rounds. A combat
 * maneuver for the round (#1370) goes in `children`.
 */
export function FightStrip({
  name,
  card,
  limits,
  surprise,
  next,
  online,
  onChange,
  children,
}: {
  name: string;
  card: FightCardOut;
  limits: FightOut["limits"];
  surprise: boolean;
  next: boolean;
  online: boolean;
  onChange: (change: CardChange) => void;
  children?: ReactNode;
}) {
  return (
    <section aria-label={`${name} in the fight`} className="flex flex-col gap-2 rounded-md border border-ash p-2 text-sm">
      {(surprise || next) && (
        <p className="flex flex-wrap gap-1.5">
          {surprise && <Badge tone="blood">Surprise action</Badge>}
          {next && <Badge tone="gold">Up next</Badge>}
        </p>
      )}
      {card.acts ? (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Toggle on={card.acted} label="Acted" disabled={!online} onClick={() => onChange({ acted: !card.acted })} />
            <Toggle on={card.holding} label="Holds" disabled={!online} onClick={() => onChange({ holding: !card.holding })} />
          </div>
          {card.bonus && <p className="text-gold">+{HOLD_BONUS} initiative this round, from holding</p>}
          {card.holding && <p className="text-xs text-mist">Holding both actions: +{HOLD_BONUS} initiative the next round they act in.</p>}
        </>
      ) : (
        <p className="text-mist">
          Sits out this round.
          {card.bonus && ` +${HOLD_BONUS} initiative kept for the next round they act in.`}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <span className="text-xs text-mist">Attacked this round</span>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {ATTACKS.map(([kind, label]) => {
            const count = card[kind];
            const most = limits[kind] ?? 0;
            const state = attackState(count, most);
            return (
              <div key={kind} className="flex items-center gap-1">
                <span className={cx(state === "over" ? "text-blood-bright" : state === "at" ? "text-gold" : "")} aria-label={`${label} attacks: ${count} of ${most}`}>
                  {label} {count}/{most}
                </span>
                <Button variant="secondary" className="px-3" aria-label={`One fewer ${label} attack at ${name}`} disabled={!online || count === 0} onClick={() => onChange({ attacked: kind, by: -1 })}>
                  −
                </Button>
                <Button variant="secondary" className="px-3" aria-label={`A ${label} attack at ${name}`} disabled={!online} onClick={() => onChange({ attacked: kind, by: 1 })}>
                  +
                </Button>
              </div>
            );
          })}
        </div>
        {ATTACKS.some(([kind]) => attackState(card[kind], limits[kind] ?? 0) === "over") && (
          <p className="text-xs text-blood-bright" role="alert">
            Over the book's limit: at most two Physical attacks, one Mental and one Social at a character a round.
          </p>
        )}
      </div>
      <label className="flex flex-wrap items-center gap-2 text-xs text-mist">
        <span>Acts in {celerityWords(card)}</span>
        <Select
          aria-label={`Celerity rounds for ${name}`}
          className="w-auto"
          disabled={!online}
          value={card.set_by_staff ? String(card.celerity_rounds) : ""}
          onChange={(e) => onChange({ celerity_rounds: e.target.value === "" ? null : Number(e.target.value) })}
        >
          <option value="">From the sheet ({card.sheet_celerity_rounds})</option>
          {[0, 1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      </label>
      {children}
    </section>
  );
}

/** On the character's own Play View: the fight staff are running it in, and where it stands (#1369). */
export function FightNotice({ fight }: { fight: FightLine }) {
  const part = !fight.acts ? "You sit out this round." : fight.acted ? "You've acted this round." : fight.holding ? "You're holding your actions." : "You've still to act this round.";
  return (
    <p role="status" className="rounded-md border border-blood/60 bg-dusk px-3 py-2 text-sm">
      <span className="text-gold">
        In a fight: turn {fight.turn}, {fight.round_name.toLowerCase()}.
      </span>{" "}
      {part}
      {fight.bonus && ` +${HOLD_BONUS} initiative ${fight.acts ? "this round" : "the next round you act in"}, from holding.`}
    </p>
  );
}
