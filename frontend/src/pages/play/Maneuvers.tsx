import { useCallback, useEffect, useState } from "react";
import { Segmented } from "../../components/Segmented";
import { Button, Select } from "../../components/ui";
import type { ManeuverRule } from "../../api/types";
import type { Challenge } from "./challenge";
import type { Challenging } from "./Challenge";
import {
  barsAll,
  current,
  giveBack,
  maneuver,
  newFight,
  offered,
  paidName,
  paidPage,
  physicalAttack,
  poolText,
  readUses,
  spend,
  STOCK_HELP,
  ways,
  type Applied,
  type Help,
  type ManeuverKey,
  type Means,
  type Paid,
  type Uses,
  type Where,
} from "./maneuvers";

/** What the Play View gives the picker: where the phone is, what the character has to pay with, and the taps that pay. */
export type Maneuvering = {
  characterId: string;
  where: Where;
  means: Means;
  /** What its flaws and clan weaknesses do to maneuvers and help (#1616). */
  rules: readonly ManeuverRule[];
  spendWillpower: () => void;
  restoreWillpower: () => void;
  /** Spends Courageous, as the Status tab does; absent without it. */
  spendCourageous?: () => void;
};

function keptStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The free uses spent, kept on this phone for the character: a fight or game later still knows them. */
export function useUses(characterId: string, where: Where, storage: Storage | null = keptStorage()): [Uses, (next: Uses) => void] {
  const key = `horatio.maneuvers.${characterId}`;
  const [kept, setKept] = useState<Uses | null>(() => {
    try {
      return readUses(storage?.getItem(key) ?? null);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (kept) storage?.setItem(key, JSON.stringify(kept));
    } catch {
      // Kept for this visit only.
    }
  }, [kept, key, storage]);
  const set = useCallback((next: Uses) => setKept(next), []);
  return [current(kept, where), set];
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "±0";
}

/** "Counted in your pool: Disarm −2, a Stock NPC's help +1": what the maneuvers and help changed. */
export function CountedIn({ c }: { c: Challenge }) {
  const parts = [
    ...c.maneuvers.map((a) => maneuver(a.key)).filter((m) => m.pool).map((m) => poolText(m)),
    ...(c.help === "stock" ? [`a Stock NPC's help ${signed(STOCK_HELP)}`] : []),
  ];
  if (!parts.length) return null;
  return <p className="text-xs text-parchment/90">Counted in your pool: {parts.join(", ")}</p>;
}

/**
 * Combat maneuvers for the challenge (issue #1370; MET: VTM pp. 280–284): declared
 * before the test, each paid for as the book allows, with what it does to the pool
 * and the damage. Help in a big fight (Assist Attacker, Assist Defender, a Stock NPC's
 * +1) is chosen here too. Defending, it says what a Stamina focus and an ally's
 * Assist Defender do. What a flaw rules out isn't offered, and a line says why.
 */
export function ManeuverPicker({ c, update, m }: { c: Challenge; update: Challenging["update"]; m: Maneuvering }) {
  const [uses, setUses] = useUses(m.characterId, m.where);
  const started = c.tests.length > 0 || !!c.relented;
  const list = offered(c, m.rules);
  const attack = physicalAttack(c.pool.key);
  const defending = c.kind === "opposed" && c.role === "defender";
  const dodge = defending && c.pool.key === "dodge";
  // Assist Attacker gives nothing but a free maneuver (p. 282), so it's no help to one who can't use any.
  const unassisted = barsAll(m.rules) && !defending;
  const assisted = c.help === "ally" && attack && !defending && !unassisted;
  const left = list.filter((x) => !c.maneuvers.some((a) => a.key === x.key));
  const [choice, setChoice] = useState<ManeuverKey | "">("");
  const chosen = left.find((x) => x.key === choice) ?? left[0];
  const open = chosen ? ways(chosen, c.maneuvers, uses, m.means, m.where.game, assisted) : [];
  const [paying, setPaying] = useState<Paid | "">("");
  const paid = open.includes(paying as Paid) ? (paying as Paid) : open[0];
  const broke = paid === "willpower" && m.means.willpower !== undefined && m.means.willpower <= 0;
  const helps = (attack && !defending) || dodge;

  const declare = () => {
    if (!chosen || !paid) return;
    if (paid === "willpower") m.spendWillpower();
    if (paid === "courageous-spent") m.spendCourageous?.();
    setUses(spend(uses, paid, m.where.game));
    update((now) => (now ? { ...now, mine: now.mine + chosen.pool, maneuvers: [...now.maneuvers, { key: chosen.key, paid }] } : now));
    setChoice("");
    setPaying("");
  };
  const takeOff = (a: Applied) => {
    if (a.paid === "willpower") m.restoreWillpower();
    setUses(giveBack(uses, a.paid));
    update((now) => (now ? { ...now, mine: now.mine - maneuver(a.key).pool, maneuvers: now.maneuvers.filter((x) => x.key !== a.key) } : now));
  };
  const help = (next: Help) =>
    update((now) => {
      if (!now) return now;
      // The assist's free maneuver goes with the ally's help.
      const dropped = next === "ally" ? [] : now.maneuvers.filter((a) => a.paid === "assist");
      const pool = (next === "stock" ? STOCK_HELP : 0) - (now.help === "stock" ? STOCK_HELP : 0) - dropped.reduce((sum, a) => sum + maneuver(a.key).pool, 0);
      return { ...now, help: next, mine: now.mine + pool, maneuvers: now.maneuvers.filter((a) => !dropped.includes(a)) };
    });
  const focuses = (["Strength", "Dexterity"] as const).filter((f) => m.means.focuses.includes(f));
  const notes = [
    ...m.rules.filter((r) => (r.on_help ? helps : attack && !defending)).map((r) => `${r.source}: ${r.note}.`),
    !defending && list.length > 0 && m.means.courageous && m.means.heldLost && `Courageous gives no free maneuver while held, with ${m.means.heldLost}; spending it still does.`,
    !defending && list.length > 0 && "Declare it before the test. One maneuver a round (p. 280).",
    defending && m.means.focuses.includes("Stamina") && "Stamina focus: a combat maneuver can't knock you out or down unless the attacker's Physical is higher than yours (p. 280).",
    assisted && "Assist Attacker: your ally spends their standard action, and one maneuver is free; you can still pay for one of your own (pp. 282–283).",
    defending && c.help === "ally" && "Assist Defender: your ally spends a simple action to step in and becomes the target, throwing against the attacker. Win, and the attack is stopped for you both (p. 283).",
    c.help === "stock" && `A Stock NPC's help: ${signed(STOCK_HELP)} to your ${defending ? "Dodge" : "attack"} (p. 283).`,
  ].filter((n): n is string => !!n);

  if (list.length === 0 && !helps && notes.length === 0) return null;
  return (
    <section aria-label="Combat maneuvers" className="w-full rounded-lg border border-ash bg-dusk p-3 text-sm">
      <h2 className="text-base text-gold">{list.length > 0 ? "Combat maneuver" : "In the fight"}</h2>
      {c.maneuvers.length > 0 && (
        <ul aria-label="Maneuvers declared" className="mt-1 flex flex-col gap-1.5">
          {c.maneuvers.map((a) => {
            const x = maneuver(a.key);
            return (
              <li key={a.key} className="rounded-md border border-gold/40 bg-gold/10 px-2 py-1.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-parchment">
                    <strong>{x.name}</strong>
                    {x.pool ? <span className="text-gold"> {signed(x.pool)} to your pool</span> : null}
                    <span className="block text-xs text-mist">
                      {a.paid === "willpower" ? "1 Willpower spent" : a.paid === "courageous-spent" ? "Courageous spent" : paidName(a.paid)} (p. {paidPage(a.paid)})
                    </span>
                  </p>
                  {!started && (
                    <Button variant="ghost" className="min-h-8 shrink-0 px-2 text-xs" onClick={() => takeOff(a)}>
                      Take it off
                    </Button>
                  )}
                </div>
                {x.damage && <p className="text-xs text-gold">Damage: {x.damage}</p>}
                <p className="text-xs text-parchment/90">
                  {x.summary} <span className="text-mist">(p. {x.page})</span>
                </p>
                {x.staminaResists && <p className="text-xs text-mist">A Stamina-focused target resists it unless your Physical is higher (p. 280).</p>}
                {a.paid === "courageous-spent" && !started && <p className="text-xs text-mist">Taken off, Courageous stays spent: its Undo is on the Status tab.</p>}
              </li>
            );
          })}
        </ul>
      )}
      {!started && chosen && open.length > 0 && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-0.5">
            <span className="text-xs text-mist">Maneuver</span>
            <Select aria-label="Maneuver" value={chosen.key} onChange={(e) => setChoice(e.target.value as ManeuverKey)} className="w-auto">
              {left.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                  {x.pool ? ` (${signed(x.pool)})` : ""}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-xs text-mist">Paid by</span>
            <Select aria-label="Paid by" value={paid} onChange={(e) => setPaying(e.target.value as Paid)} className="w-auto">
              {open.map((p) => (
                <option key={p} value={p}>
                  {paidName(p)}
                  {p === "willpower" && m.means.willpower !== undefined ? ` (${m.means.willpower} left)` : ""}
                </option>
              ))}
            </Select>
          </label>
          <Button variant="secondary" className="min-h-10" disabled={broke} onClick={declare}>
            Use {chosen.name}
          </Button>
        </div>
      )}
      {!started && chosen && open.length === 0 && c.maneuvers.length > 0 && (
        <p className="mt-1 text-xs text-mist">One maneuver of your own a challenge; an ally's Assist Attacker can add one more, free (p. 283).</p>
      )}
      {!started && chosen && open.length > 0 && <p className="mt-1 text-xs text-parchment/90">{chosen.summary}</p>}
      {broke && <p className="mt-1 text-xs text-blood-bright">No Willpower left to spend.</p>}
      {helps && (
        <Segmented
          label="Help in a big fight"
          value={c.help}
          options={[
            { value: "none", label: "No help" },
            ...(unassisted ? [] : [{ value: "ally" as const, label: defending ? "An ally steps in" : "An ally assists" }]),
            { value: "stock", label: `A Stock NPC helps (${signed(STOCK_HELP)})` },
          ]}
          disabled={started}
          onChange={help}
          className="mt-2"
        />
      )}
      {notes.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs text-parchment/90" aria-label="Maneuver rules">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {list.length > 0 && focuses.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-mist">
          <span>
            Free once a combat:{" "}
            {focuses.map((f) => `${f} focus ${uses.focuses.includes(f) ? "used" : "ready"}`).join(", ")}
            {m.where.fight ? " (this fight)" : ""}
          </span>
          {!m.where.fight && uses.focuses.length > 0 && (
            <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={() => setUses(newFight(uses, m.where, Date.now()))}>
              A new fight: free maneuvers back
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
