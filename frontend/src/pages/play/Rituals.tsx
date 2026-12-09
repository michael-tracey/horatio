import type { ReactNode } from "react";
import type { PlayView, Ritual, RitualKind, TestPool } from "../../api/types";
import { PageRef, pageLabel } from "../../components/TraitInfo";
import { Button, Rating } from "../../components/ui";
import type { makeTap } from "./tracker";
import type { UseTaps } from "./UsePower";

type TapWhat = Parameters<typeof makeTap>[0];

/** What the log and the toast call a cast: "Blood Mastery (Thaumaturgy ritual)". */
export function castName(kind: Pick<RitualKind, "name">, ritual: Pick<Ritual, "name">): string {
  return kind.name === "Rituals" ? `${ritual.name} (ritual)` : `${ritual.name} (${kind.name} ritual)`;
}

/**
 * The taps for casting a ritual (issue #1368): its Blood spent, naming the ritual in
 * the note, as a power's Use does, so the log reads "Spent 1 Blood on Blood Mastery
 * (Thaumaturgy ritual)". One that costs none is a note, "Cast …", so the cast is
 * still in the log for the staff running the game.
 */
export function castTaps(kind: Pick<RitualKind, "name">, ritual: Pick<Ritual, "name" | "blood">): TapWhat[] {
  const name = castName(kind, ritual);
  return ritual.blood > 0 ? [{ kind: "change", tracker: "blood", amount: -ritual.blood, note: name }] : [{ kind: "note", note: `Cast ${name}` }];
}

/**
 * The Rituals card on the Pools tab (issue #1368): the rituals the character knows,
 * by kind, each kind with its test pool (drawn by `poolRow`, as the pools above are)
 * and its rule, each ritual with what casting it costs and takes, its summary and
 * page, and a Cast button whose toast has Undo. How long it takes is words only:
 * there is no timer (#828). One made over days or in downtime has no Cast button.
 */
export function Rituals({
  kinds,
  pools,
  poolRow,
  view,
  use,
}: {
  kinds: RitualKind[];
  pools: TestPool[];
  poolRow: (pool: TestPool) => ReactNode;
  view?: Pick<PlayView, "blood" | "blood_name">;
  use?: UseTaps;
}) {
  if (kinds.length === 0) return null;
  return (
    <section aria-label="Rituals" className="rounded-lg border border-ash bg-dusk p-3">
      <header className="mb-2">
        <h2 className="text-base text-gold">Rituals</h2>
      </header>
      <div className="flex flex-col gap-4">
        {kinds.map((kind) => {
          const pool = kind.pool ? pools.find((p) => p.key === kind.pool) : undefined;
          return (
            <div key={kind.name} role="group" aria-label={`${kind.name} rituals`}>
              <h3 className="text-sm font-semibold text-parchment">{kind.name}</h3>
              {pool && <ul>{poolRow(pool)}</ul>}
              {kind.test && <p className="text-xs text-mist">Test: {kind.test}.</p>}
              {kind.rule && (
                <p className="text-xs text-mist">
                  {kind.rule}
                  {pageLabel(kind.page) && (
                    <span className="whitespace-nowrap">
                      {" "}
                      (<PageRef page={kind.page} />)
                    </span>
                  )}
                </p>
              )}
              <ol className="mt-2 flex flex-col gap-2 text-sm">
                {kind.rituals.map((r) => (
                  <li key={r.trait}>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <p>
                        <Rating value={r.level} of={r.level} className="min-w-5 text-gold" /> <strong className="font-semibold">{r.name}</strong>
                        {r.time && <span className="text-xs text-mist"> · {r.time}</span>}
                      </p>
                      {view && use && <Cast kind={kind} ritual={r} view={view} use={use} />}
                    </div>
                    {r.note && (
                      <p className="text-mist">
                        {r.note}
                        {pageLabel(r.page) && (
                          <span className="whitespace-nowrap text-xs">
                            {" "}
                            (<PageRef page={r.page} />)
                          </span>
                        )}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Cast({ kind, ritual, view, use }: { kind: RitualKind; ritual: Ritual; view: Pick<PlayView, "blood" | "blood_name">; use: UseTaps }) {
  if (!ritual.at_game) return <span className="text-xs text-mist">Not cast at a game</span>;
  const short = view.blood.value < ritual.blood;
  const label = `Cast ${ritual.name}${ritual.blood > 0 ? `, ${ritual.blood} ${view.blood_name}` : ""}`;
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {short && <span className="text-xs text-mist">Not enough {view.blood_name}</span>}
      <Button
        type="button"
        variant="danger"
        className="min-h-10 shrink-0 px-3 pointer-coarse:min-h-11"
        disabled={short}
        aria-label={label}
        onClick={() => use(castTaps(kind, ritual))}
      >
        Cast{ritual.blood > 0 ? ` · ${ritual.blood} ${view.blood_name}` : ""}
      </Button>
    </span>
  );
}
