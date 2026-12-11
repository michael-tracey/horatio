import { useState, type ReactNode } from "react";
import type { EquipmentItemOut } from "../../api/types";
import { pageLabel } from "../../components/TraitInfo";
import { Badge, Button, ErrorText, Loader } from "../../components/ui";
import { NO_EQUIPMENT } from "../character/EquipmentTab";
import { ExpiryLine } from "../character/ExpiryLine";
import { ItemActions } from "../character/ItemActions";
import {
  combatFirst,
  factsText,
  playText,
  qualityText,
} from "../troupe/equipment";
import { USE, usesLeftText } from "../../production";
import { ITEM, itemsGoing, usesGoing, type makeTap, type Shown } from "./tracker";
import { useEquipment } from "./useEquipment";

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

const GROUPS: { title: string; kinds: string[] }[] = [
  { title: "Weapons", kinds: ["melee", "ranged"] },
  { title: "Protective gear", kinds: ["protective"] },
  { title: "Other equipment", kinds: ["miscellaneous"] },
  { title: "Vampiric texts", kinds: ["text"] },
];

/**
 * The Play View's Equipment tab: what the character holds, laid out for the table,
 * weapons first, then armour, then the rest, and Vampiric Texts last. Each item
 * says what its qualities do in play ("Fast: +3 initiative"); on a phone its card
 * opens to each quality's full effect, its special effects and its description,
 * which a wider screen shows at once. Items are equipped in the Pools tab's drawer,
 * where their qualities change the pools (#306); a text is never equipped. A
 * visiting character's equipment shows wherever it plays.
 *
 * With `view` and `tap`, its player (or staff) gives an item to another character
 * or discards it, as a tap (#282): it leaves the tab at once, even with no signal,
 * and the game's gives and discards are listed with Undo, as in the game's log. An
 * item with uses left (a vial's doses, #1374) has Use, a tap that takes one off,
 * listed with Undo too; at none left it is used up.
 *
 * `kept`: the items as the Play View has them (a Stock NPC's, #1043), shown when
 * there is no signal to ask for the tab's own; `empty`, what it says with none.
 */
export function EquipmentTab({
  characterId,
  actions,
  view,
  tap,
  kept,
  empty = NO_EQUIPMENT,
}: {
  characterId: string;
  actions?: (item: EquipmentItemOut) => ReactNode;
  view?: Shown;
  tap?: (what: Parameters<typeof makeTap>[0]) => void;
  kept?: EquipmentItemOut[];
  empty?: ReactNode;
}) {
  const { equipment, error } = useEquipment(characterId);
  const held = equipment?.items ?? kept;
  if (!held)
    return error ? (
      <ErrorText error={error} />
    ) : (
      <Loader />
    );
  const going = view ? itemsGoing(view.log) : new Set<string>();
  const items = combatFirst(held.filter((i) => !going.has(i.id)));
  // Giving and discarding need the tab's own answer: who may, and to whom.
  const passing = tap && equipment?.can_pass ? equipment : null;
  const itemTap = (item: EquipmentItemOut, note: string, to?: { id: string; name: string }) =>
    tap?.({
      kind: "change",
      tracker: `${ITEM}${item.id}`,
      amount: -1,
      note,
      equipment: { to_character_id: to?.id ?? null, item_name: item.name, to_name: to?.name ?? "" },
    });
  const useTap = (item: EquipmentItemOut) =>
    tap?.({
      kind: "change",
      tracker: `${USE}${item.id}`,
      amount: -1,
      note: "",
      equipment: { to_character_id: null, item_name: item.name, to_name: "" },
    });
  // Uses taken off on this device and not yet sent come off the count at once.
  const usesLeft = (item: EquipmentItemOut) => (item.uses_left == null ? null : Math.max(0, item.uses_left - (view ? usesGoing(view.log, item.id) : 0)));
  const undo = (id: string) => tap?.({ kind: "undo", undoes: id });
  const passed =
    view && tap ? (
      <>
        <UsedThisGame view={view} undo={undo} />
        <PassedThisGame view={view} undo={undo} />
      </>
    ) : null;
  if (items.length === 0)
    return (
      <div className="flex flex-col gap-4">
        <p className="py-8 text-center text-mist">{empty}</p>
        {passed}
      </div>
    );
  return (
    <div className="flex flex-col gap-4">
      {GROUPS.map((g) => {
        const shown = items.filter((i) => g.kinds.includes(i.kind));
        if (shown.length === 0) return null;
        return (
          <section key={g.title} aria-label={g.title}>
            <h2 className="mb-2 text-base text-gold">{g.title}</h2>
            <ul className="grid items-start gap-3 md:grid-cols-2">
              {shown.map((item) => (
                <ItemCard
                  key={item.id}
                  item={item}
                  left={usesLeft(item)}
                  actions={
                    <>
                      {actions?.(item)}
                      {tap && view && item.uses_left != null && (
                        <Button
                          variant="secondary"
                          className="mt-2 min-h-10"
                          aria-label={`Use ${item.name}`}
                          disabled={(usesLeft(item) ?? 0) <= 0}
                          onClick={() => useTap(item)}
                        >
                          Use one
                        </Button>
                      )}
                      {passing && (
                        <div className="mt-2">
                          <ItemActions
                            item={item}
                            receivers={passing.receivers}
                            give={(to, note) => itemTap(item, note, to)}
                            discard={(note) => itemTap(item, note)}
                          />
                        </div>
                      )}
                    </>
                  }
                />
              ))}
            </ul>
          </section>
        );
      })}
      {passed}
    </div>
  );
}

/**
 * What an NPC carries, at a glance on its Scene card (#1043): weapons first, each
 * with its facts and what each quality does at the table, and under it the pools to
 * use it (`uses`, #1326): a weapon's attack with it, or what other gear changes.
 * Nothing for none.
 */
export function CarriedItems({ items, title = "Carries", uses }: { items: EquipmentItemOut[]; title?: string; uses?: (item: EquipmentItemOut) => string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="text-sm">
      <p className="text-gold">{title}</p>
      <ul aria-label={title} className="flex flex-col gap-0.5">
        {combatFirst(items).map((item) => {
          const does = [
            factsText(item.facts),
            ...item.qualities.map(playText),
            ...item.effects.map((e) => `★ ${e.name}`),
          ].filter(Boolean);
          const pools = uses?.(item) ?? [];
          return (
            <li key={item.id} aria-label={item.name}>
              {item.name}
              {does.length > 0 && <span className="text-mist"> · {does.join(" · ")}</span>}
              {pools.length > 0 && (
                <span className="block pl-3">
                  <span className="text-gold">{item.attacks?.length ? "Attack " : "Changes "}</span>
                  {pools.join(" · ")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The game's uses of items, newest first, each with Undo (#1374). */
function UsedThisGame({ view, undo }: { view: Shown; undo: (tapId: string) => void }) {
  const done = view.log.filter((e) => e.kind === "change" && e.tracker.startsWith(USE) && !e.undone);
  if (done.length === 0) return null;
  return (
    <section aria-label="Used this game">
      <h2 className="mb-2 text-base text-gold">Used this game</h2>
      <ul className="flex flex-col gap-2 text-sm">
        {done.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ash bg-dusk px-3 py-2">
            <span>{e.text}</span>
            <Button variant="secondary" className="min-h-10" aria-label={`Undo ${e.text}`} onClick={() => undo(e.id)}>
              Undo
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The game's gives and discards, newest first, each with Undo while nothing else has happened to it. */
function PassedThisGame({ view, undo }: { view: Shown; undo: (tapId: string) => void }) {
  const done = view.log.filter((e) => e.kind === "change" && e.tracker.startsWith(ITEM) && !e.undone);
  if (done.length === 0) return null;
  return (
    <section aria-label="Given or discarded this game">
      <h2 className="mb-2 text-base text-gold">Given or discarded this game</h2>
      <ul className="flex flex-col gap-2 text-sm">
        {done.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ash bg-dusk px-3 py-2">
            <span>
              {e.text}
              {e.note && <span className="text-mist"> “{e.note}”</span>}
            </span>
            <Button variant="secondary" className="min-h-10" aria-label={`Undo ${e.text}`} onClick={() => undo(e.id)}>
              Undo
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One item: its facts and what each quality does in play; on a phone, a tap opens the rest. */
function ItemCard({
  item,
  left = item.uses_left ?? null,
  actions,
}: {
  item: EquipmentItemOut;
  /** Its uses left, as the Play View has them; null for an item that isn't used up. */
  left?: number | null;
  actions?: ReactNode;
}) {
  const uses = usesLeftText(left, item.uses_unit);
  const [open, setOpen] = useState(false);
  const facts = factsText(item.facts);
  const more =
    item.qualities.some((q) => q.effect) ||
    item.effects.some((e) => e.effect) ||
    !!item.description;
  return (
    <li
      aria-label={item.name}
      className="rounded-lg border border-ash bg-dusk p-3 text-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        disabled={!more}
        onClick={() => setOpen(!open)}
        className="flex w-full flex-col gap-1 text-left md:pointer-events-none"
      >
        <span className="flex w-full flex-wrap items-baseline justify-between gap-2">
          <span className="text-base font-medium text-parchment">
            {item.name}
          </span>
          <span className="flex items-center gap-2">
            {item.special && <Badge tone="gold">Special</Badge>}
            {more && (
              <span aria-hidden className="text-xs text-mist md:hidden">
                {open ? "Less ▴" : "More ▾"}
              </span>
            )}
          </span>
        </span>
        <span className="text-xs text-mist">
          {item.kind_name}
          {item.archaic && " · archaic: shoots with Firearms or Athletics"}
          {facts && ` · ${facts}`}
        </span>
        {item.qualities.length > 0 && (
          <span className="mt-1 flex flex-col gap-0.5">
            {item.qualities.map((q, i) => (
              <span key={`${q.name}/${i}`} className="text-parchment">
                {playText(q)}
              </span>
            ))}
          </span>
        )}
        {item.effects.length > 0 && (
          <span className="flex flex-col gap-0.5">
            {item.effects.map((e) => (
              <span key={e.name} className="text-gold">
                ★ {e.name}
              </span>
            ))}
          </span>
        )}
      </button>
      {(uses || item.blood_of_name) && (
        <p aria-label="Uses left" className={cx("mt-1 text-xs", left === 0 ? "text-mist" : "text-gold")}>
          {item.blood_of_name && `Blood of ${item.blood_of_name}`}
          {item.blood_of_name && uses && " · "}
          {uses}
        </p>
      )}
      {item.expiry && (
        <div className="mt-1">
          <ExpiryLine expiry={item.expiry} />
        </div>
      )}
      {item.out_of_use && <p className="mt-1 text-xs text-blood-bright">{item.out_of_use}</p>}
      {more && (
        <div
          className={cx(
            "mt-2 flex-col gap-1.5 border-t border-ash/60 pt-2 text-xs text-mist md:flex",
            open ? "flex" : "hidden",
          )}
        >
          {item.qualities
            .filter((q) => q.effect)
            .map((q, i) => (
              <p key={`${q.name}/${i}`}>
                <span className="text-parchment">{qualityText(q)}:</span>{" "}
                {q.effect}
                {pageLabel(q.page) && (
                  <span className="whitespace-nowrap">
                    {" "}
                    ({pageLabel(q.page)})
                  </span>
                )}
              </p>
            ))}
          {item.effects.map((e) => (
            <p key={e.name}>
              <span className="text-gold">★ {e.name}:</span> {e.effect}
              {item.special_troupe_name && (
                <span> ({item.special_troupe_name}'s own)</span>
              )}
            </p>
          ))}
          {item.description && (
            <p className="whitespace-pre-line text-parchment/90">
              {item.description}
            </p>
          )}
        </div>
      )}
      {actions}
    </li>
  );
}
