import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import type { CharacterOut } from "../../api/types";
import { useClanName } from "../../components/ClanNames";
import { HouseMark } from "../../components/HouseMark";
import { StepButton } from "../../components/StepButton";
import { Badge, Button, Card, ErrorText, Notice, type Variant } from "../../components/ui";
import { useAction } from "../../hooks";
import { AskStaff } from "./AskStaff";
import { askable as canAsk, askException, chooseTeacher, costText, describe, teacherOf, toChange, unaskable, withBuyOffs, type Cart, type CartLine } from "./cart";
import { TeacherPicker } from "./TeacherPicker";

type CartOut = components["schemas"]["CartOut"];

function post(characterId: string, lines: CartLine[], dryRun: boolean, signal?: AbortSignal) {
  return unwrap(
    api.POST("/api/characters/{character_id}/cart", {
      params: { path: { character_id: characterId } },
      body: { changes: lines.map(toChange), dry_run: dryRun },
      signal,
    }),
  );
}

const pricesKey = (characterId: string, lines: CartLine[]) => ["cart", characterId, lines];

/** How long the cart must stay as it is before it is priced. */
const SETTLE_MS = 250;

/** What each line in the cart costs, or why it is refused, as the server would
 * make them now: asked again whenever the cart or the saved sheet changes. Taps
 * in quick succession (two dots raised) are priced once, for the cart they end
 * with: the server prices each cart to the end even once it has changed, and
 * that work held up the answer that counts. */
export function useCartPrices(characterId: string, lines: CartLine[]) {
  const now = JSON.stringify(lines);
  const [settled, setSettled] = useState(now);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(now), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [now]);
  const prices = useQuery({
    queryKey: pricesKey(characterId, lines),
    // A cart that has changed since is not waited on: its request is dropped,
    // which frees the browser's connection for the one that counts.
    queryFn: ({ signal }) => post(characterId, lines, true, signal),
    enabled: lines.length > 0 && settled === now,
  });
  // Only an answer for these very lines.
  const data = prices.data && prices.data.lines.length === lines.length ? prices.data : undefined;
  return { ...prices, data, totals: data ? totals(data) : null };
}

export function totals(prices: CartOut) {
  const costs = prices.lines.map((l) => l.cost ?? 0);
  const spends = costs.filter((c) => c > 0).reduce((n, c) => n + c, 0);
  const refunds = -costs.filter((c) => c < 0).reduce((n, c) => n + c, 0);
  return {
    spends,
    refunds,
    net: spends - refunds,
    left: prices.balance - spends + refunds,
    refused: prices.lines.some((l) => l.refused !== null),
    // A moot flaw's buy-off may go into XP debt (p. 236): the server allowed it.
    intoDebt: prices.lines.some((l) => l.into_debt),
  };
}

// Ask before leaving the page while the cart holds changes.
export { useLeaveWarning } from "../../hooks";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The cart in the sheet's side panel: each change with what it costs, the
 * totals, and Spend XP (Apply picks during creation), which makes them all or
 * none.
 */
export function CartPanel({
  character,
  cart,
  balance,
  creating,
  houseLabels,
  onSpent,
}: {
  character: CharacterOut;
  cart: Cart;
  balance: number;
  creating: boolean;
  /** After Spend XP has applied the cart and left it empty: the sheet goes back to reading (#1055, #1115). */
  onSpent?: () => void;
  /** The troupe's own merits and flaws, by "category/name", to mark with a ★. */
  houseLabels?: Map<string, string>;
}) {
  const prices = useCartPrices(character.id, cart.lines);
  const client = useQueryClient();
  const named = useClanName();
  const [message, setMessage] = useState<ReactNode>(null);
  // A refused line being asked of staff as an exception.
  const [asking, setAsking] = useState<CartLine | null>(null);
  // What was bought shows on the sheet and its specialisations, so those are asked again first.
  const spend = useAction(async () => {
    const lines = cart.lines;
    const result = await post(character.id, lines, false);
    if (result.applied) {
      cart.clear();
      // At once, unlike a form (#1776): kept open, it would shut on whatever was begun next.
      onSpent?.();
      const net = totals(result).net;
      const waits = result.lines.some((l) => l.needs_approval);
      setMessage(
        <Notice>
          {creating ? "Picks applied." : net > 0 ? `Spent ${net} XP.` : net < 0 ? `Gained ${-net} XP.` : "Done."}
          {waits && " Some of it waits for the home troupe's approval."}
        </Notice>,
      );
    } else {
      client.setQueryData(pricesKey(character.id, lines), result);
      setMessage(<ErrorText error="Nothing was spent: a change was refused. It is marked below." />);
    }
    return result;
  }, [["sheet", character.id], ["specializations", character.id]]);
  // A purchase that makes a flaw moot brings the flaw's buy-off into the cart (p. 236).
  const moots = prices.data?.lines.flatMap((l) => l.moots) ?? [];
  const update = cart.update;
  // Once for each answer: the cart it adds to is priced again, and that answer names none.
  useEffect(() => {
    if (moots.length) update((ls) => withBuyOffs(ls, moots));
  }, [prices.data]);
  const t = prices.totals;
  const lines = cart.lines;
  const reason = !lines.length
    ? null
    : !t
      ? null
      : t.left < 0 && !t.intoDebt
        ? `That is ${-t.left} XP more than ${character.name} has.`
        : t.refused
          ? "A change can't be made; see the line marked."
          : null;

  return (
    <Card dense title="Cart" className="scroll-mt-4" actions={lines.length > 0 && <span className="text-xs text-mist">{plural(lines.length, "change")}</span>}>
      <div id="cart" className="flex flex-col gap-3">
        {lines.length === 0 ? (
          <>
            {message}
            <p className="text-sm text-mist">
              {creating
                ? "Picks you place or take back here wait in the cart until you apply them."
                : "Raise, lower, add or change traits and they wait here; nothing is spent until you press Spend XP."}
            </p>
          </>
        ) : (
          <>
            <ul aria-label="Changes in the cart" className="flex flex-col gap-2 text-sm">
              {lines.map((line, i) => {
                const priced = prices.data?.lines[i];
                const cost = costText(priced?.cost);
                const exception = line.kind === "set" ? line.exception : undefined;
                // Only what an exception sets aside can be asked of the home troupe's staff.
                const askable = canAsk(line, priced);
                const cantAsk = unaskable(line, priced);
                return (
                  <li key={`${describe(line)}/${i}`} className="flex flex-col gap-0.5">
                    <span className="flex items-start justify-between gap-2">
                      <span className={priced?.refused ? "text-blood-bright" : undefined}>
                        {named(describe(line))}
                        {"name" in line && houseLabels?.get(`${line.category}/${line.name}`) && (
                          <HouseMark label={houseLabels.get(`${line.category}/${line.name}`)!} short />
                        )}
                        {/* Not priced yet: say so, rather than look free. */}
                        {!priced && !prices.error ? <span className="text-mist"> · …</span> : cost && <span className="text-mist"> · {cost}</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {exception && <Badge tone="gold">Exception</Badge>}
                        {priced?.needs_approval && <Badge tone="gold">Needs approval</Badge>}
                        <StepButton
                          label={`Take ${named(describe(line))} out of the cart`}
                          onClick={() => {
                            setMessage(null);
                            cart.remove(line);
                          }}
                        >
                          ×
                        </StepButton>
                      </span>
                    </span>
                    {priced?.refused && <span className="text-xs text-blood-bright">{named(priced.refused)}</span>}
                    {line.kind === "set" && line.moot && (
                      <span className="text-xs text-mist">
                        {line.moot} makes it moot, so it is bought off with it (p. 236)
                        {priced?.into_debt ? ", into XP debt: the next XP earned pays that off first." : "."}
                      </span>
                    )}
                    {!priced?.refused && priced?.because && <span className="text-xs text-gold">{named(priced.because)}</span>}
                    {/* Kept while the line is priced again, so typing an NPC's name keeps its place. */}
                    {line.kind === "set" && (priced?.teacher || line.teacher_id || line.npc_teacher) && (
                      <TeacherPicker
                        characterId={character.id}
                        bought={{ category: line.category, name: line.name, detail: line.detail, rating: line.to, current: line.from }}
                        label={describe(line)}
                        value={teacherOf(line)}
                        onChange={(choice) => {
                          setMessage(null);
                          cart.update((ls) => chooseTeacher(ls, line, choice));
                        }}
                      />
                    )}
                    {priced && priced.repriced.length > 0 && <Repriced lines={priced.repriced} />}
                    {exception && (
                      <span className="text-xs text-mist">
                        Asked of staff{exception.free ? ", free" : ""}: {exception.reason}
                        {priced?.breaks.length ? <span className="block">Against the rules: {named(priced.breaks.join(" "))}</span> : null}
                      </span>
                    )}
                    {cantAsk && <span className="text-xs text-mist">{named(cantAsk)}</span>}
                    {askable && asking !== line && (
                      <button type="button" className="self-start text-xs text-gold underline" onClick={() => setAsking(line)}>
                        Ask staff
                      </button>
                    )}
                    {askable && asking === line && (
                      <AskStaff
                        name={describe(line)}
                        refusal={priced?.refused ?? ""}
                        onCancel={() => setAsking(null)}
                        onAsk={(asked) => {
                          setAsking(null);
                          setMessage(null);
                          cart.update((ls) => askException(ls, line, asked));
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            {!creating && (
              <dl className="grid grid-cols-3 gap-2 border-t border-ash pt-2 text-center text-xs">
                <div>
                  <dt className="text-mist">Spends</dt>
                  <dd className="text-base">{t ? `${t.spends} XP` : "…"}</dd>
                </div>
                <div>
                  <dt className="text-mist">Refunds</dt>
                  <dd className="text-base">{t ? `${t.refunds} XP` : "…"}</dd>
                </div>
                <div>
                  <dt className="text-mist">Left</dt>
                  <dd className={t && t.left < 0 ? "text-base text-blood-bright" : "text-base text-gold"}>{t ? `${t.left} XP` : `${balance} XP`}</dd>
                </div>
              </dl>
            )}
            {message}
            {reason && <p className="text-xs text-blood-bright">{reason}</p>}
            {!reason && t && t.left < 0 && t.intoDebt && (
              <p className="text-xs text-gold">
                {character.name} goes {-t.left} XP into debt, for a flaw bought off as it became moot.
              </p>
            )}
            <ErrorText error={prices.error ?? spend.error} />
            <div className="flex flex-wrap gap-2">
              <Button disabled={!t || !!reason || spend.isPending} onClick={() => spend.mutate(undefined)}>
                {creating ? "Apply picks" : "Spend XP"}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setMessage(null);
                  cart.clear();
                }}
              >
                Clear
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

/** Earlier buys a Generation change reprices, before acceptance: their total is in the line's cost, and each is its own line in the XP history. */
function Repriced({ lines }: { lines: CartOut["lines"][number]["repriced"] }) {
  const total = lines.reduce((n, r) => n + r.cost, 0);
  return (
    <span className="text-xs text-mist">
      Earlier buys repriced at the new Generation{total ? `, ${costText(total)} in all` : ""}:{" "}
      {lines.map((r) => `${r.purchase} (${costText(r.cost)})`).join(", ")}.
    </span>
  );
}

/** On a phone the cart sits below the sheet: a bar at the foot of the screen says what is in it, and goes there. */
export function CartBar({ characterId, cart }: { characterId: string; cart: Cart }) {
  const prices = useCartPrices(characterId, cart.lines);
  if (!cart.lines.length) return null;
  const net = prices.totals?.net;
  const left = prices.totals?.left;
  // What is left to spend after them, as the top of the sheet says it on a phone.
  const summary = `${plural(cart.lines.length, "change")}${net != null && net !== 0 ? ` · ${costText(net)}` : ""}${left == null ? "" : left < 0 ? ` · ${-left} XP short` : ` · ${left} XP left`}`;
  return (
    <div data-cart-bar className="fixed inset-x-0 bottom-0 z-20 border-t border-ash bg-night/95 px-safe-4 py-2 pb-safe-2 backdrop-blur lg:hidden">
      <button
        aria-label={`${summary} · Review`}
        className="flex min-h-10 w-full items-center justify-between gap-2 text-sm"
        onClick={() => document.getElementById("cart")?.scrollIntoView({ behavior: "smooth", block: "center" })}
      >
        <span>{summary}</span>
        <span className="text-gold">Review</span>
      </button>
    </div>
  );
}

/**
 * Finish character creation. It can't be taken back, so it asks first, saying
 * what changes; with changes still in the cart, whether to apply them or drop them.
 * `onFinished` waits for the character to be asked for again, so it is no longer in creation.
 */
export function FinishCreation({
  character,
  cart,
  disabled,
  variant,
  children,
  className,
  onFinished,
}: {
  character: CharacterOut;
  cart: Cart;
  disabled?: boolean;
  /** The first button's look: the Sheet's quick picks keep it quiet (#915). */
  variant?: Variant;
  children: ReactNode;
  className?: string;
  onFinished?: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const finish = useAction(
    async (withCart: "apply" | "drop" | null) => {
      if (withCart === "apply") {
        const result = await post(character.id, cart.lines, false);
        const refused = result.lines.find((l) => l.refused)?.refused;
        if (!result.applied) throw new Error(`Nothing was applied: ${refused ?? "a change was refused"}`);
        cart.clear();
      }
      await unwrap(api.POST("/api/characters/{character_id}/creation/complete", { params: { path: { character_id: character.id } } }));
      if (withCart === "drop") cart.clear();
    },
    [["character", character.id]],
    {
      done: () => {
        setAsking(false);
        onFinished?.();
      },
    },
  );
  const done = (withCart: "apply" | "drop" | null) => finish.mutate(withCart);
  const pending = cart.lines.length > 0;
  return (
    <div className={className}>
      {asking ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="text-sm text-gold">
            Finish creating {character.name}? After this, the starting picks are fixed and new dots cost XP.
          </p>
          {pending && (
            <Notice>
              {plural(cart.lines.length, "change")} in the cart {cart.lines.length === 1 ? "is" : "are"} not applied yet. Apply them, or drop them, before finishing?
            </Notice>
          )}
          <div className="flex flex-wrap gap-2">
            {pending ? (
              <>
                <Button disabled={finish.isPending} onClick={() => done("apply")}>
                  Apply them and finish
                </Button>
                <Button variant="secondary" disabled={finish.isPending} onClick={() => done("drop")}>
                  Drop them and finish
                </Button>
              </>
            ) : (
              <Button disabled={finish.isPending} onClick={() => done(null)}>
                Yes, finish creation
              </Button>
            )}
            <Button variant="ghost" onClick={() => setAsking(false)}>
              {pending ? "Cancel" : "Not yet"}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant={variant} disabled={disabled || finish.isPending} onClick={() => setAsking(true)}>
          {children}
        </Button>
      )}
      <ErrorText error={finish.error} />
    </div>
  );
}
