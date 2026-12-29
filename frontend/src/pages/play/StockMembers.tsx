import type { ReactNode } from "react";
import type { EquipmentItemOut, PlayView } from "../../api/types";
import { Button } from "../../components/ui";
import { CarriedItems } from "./Equipment";
import { OwnNumbersNote } from "./ownNumbers";
import { MEMBER, memberDown, memberHealth, type Damage } from "./tracker";

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

type Member = PlayView["stock_members"][number];
type Change = (tracker: string, amount: number, damage?: Damage) => void;

/** What a group's members carry (#1056), each its own, and what the group carries: the items no member was given. */
export function itemsByMember(view: Pick<PlayView, "stock" | "stock_items">): { group: EquipmentItemOut[]; of: (number: number) => EquipmentItemOut[] } {
  const holder = view.stock?.item_members ?? {};
  return {
    group: view.stock_items.filter((i) => !holder[i.id]),
    of: (number) => view.stock_items.filter((i) => holder[i.id] === number),
  };
}

/**
 * A group of Stock NPCs' members (#1056) on its Scene card or Play View: a block
 * each, headed by its name, with its kind's resource and its health levels to tap, and what it
 * carries. A member with every level marked is struck off: out of the fight
 * (MET: VTM p. 490). Staff strike one off by hand too, fled or surrendered with
 * levels left, and bring it back (#1075). They share the stat block shown beside them.
 */
export function StockMembers({ view, change, big, uses }: { view: PlayView; change: Change; big?: boolean; uses?: (item: EquipmentItemOut) => string[] }) {
  const members = view.stock_members ?? [];
  const standing = members.filter((m) => !memberDown(view, m)).length;
  const items = itemsByMember(view);
  return (
    <section aria-label="Members" className="flex flex-col gap-2">
      <p className="flex items-baseline justify-between text-sm">
        <span className="text-gold">Members</span>
        <span className="text-mist">
          {standing} of {members.length} standing
        </span>
      </p>
      <OwnNumbersNote view={view} />
      <ul className={cx("grid gap-3", big && "md:grid-cols-2")}>
        {members.map((m) => (
          <MemberRow key={m.number} view={view} member={m} change={change} big={big} carries={items.of(m.number)} uses={uses} />
        ))}
      </ul>
      <CarriedItems items={items.group} title="The group carries" uses={uses} />
    </section>
  );
}

function MemberRow({
  view,
  member,
  change,
  big,
  carries,
  uses,
}: {
  view: PlayView;
  member: Member;
  change: Change;
  big?: boolean;
  carries: EquipmentItemOut[];
  uses?: (item: EquipmentItemOut) => string[];
}) {
  const health = `${MEMBER}${member.number}/health`;
  const blood = `${MEMBER}${member.number}/blood`;
  const struck = `${MEMBER}${member.number}/struck`;
  const total = memberHealth(view);
  const marks = member.marks;
  const down = memberDown(view, member);
  const has = (kind: Damage) => marks.includes(kind);
  const size = big ? "min-h-12" : "min-h-10 px-2";
  return (
    // A block of its own (#1326): a darker ground and a bar down its side set it apart
    // from the card and from the next member, and its name heads it.
    <li
      aria-label={member.name}
      className={cx("flex flex-col gap-1.5 rounded-md border border-l-4 bg-night/70 p-2.5", down ? "border-blood/60 border-l-blood" : "border-ash border-l-gold/70")}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className={cx("font-display leading-tight", big ? "text-xl" : "text-lg", down ? "text-mist line-through" : "text-gold")}>{member.name}</h3>
        <span className="font-display text-lg whitespace-nowrap" aria-label={`Health: ${marks.length} of ${total} marked`}>
          {marks.length}
          <span className="text-sm text-mist"> / {total} marked</span>
        </span>
      </div>
      {down && <p className="-mt-1 text-xs text-blood-bright">Out of the fight</p>}
      <div className="flex flex-wrap gap-1" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i}
            className={cx("h-2.5 w-2.5 rounded-sm border", marks[i] === "aggravated" ? "border-blood bg-blood" : marks[i] === "normal" ? "border-mist bg-mist" : "border-line bg-night")}
          />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button variant="danger" className={size} disabled={marks.length >= total} onClick={() => change(health, 1, "normal")}>
          + Normal
        </Button>
        <Button variant="danger" className={size} disabled={marks.length >= total} onClick={() => change(health, 1, "aggravated")}>
          + Aggravated
        </Button>
        <Button variant="secondary" className={size} disabled={!has("normal")} onClick={() => change(health, -1, "normal")}>
          Heal normal
        </Button>
        <Button variant="secondary" className={size} disabled={!has("aggravated")} onClick={() => change(health, -1, "aggravated")}>
          Heal aggravated
        </Button>
        <Button
          variant="secondary"
          className={cx(size, "col-span-2")}
          aria-label={`${member.struck ? "Bring back" : "Strike off"} ${member.name}`}
          onClick={() => change(struck, member.struck ? -1 : 1)}
        >
          {member.struck ? "Bring back" : "Strike off"}
        </Button>
      </div>
      {/* Its extra tracks, such as armour, and the Willpower staff gave the group (#1691). */}
      {(member.tracks ?? []).map((t) => (
        <Track key={t.key} name={t.name} track={t} change={(n) => change(`${MEMBER}${member.number}/${t.key}`, n)} />
      ))}
      <Track name={view.blood_name} track={member.blood} change={(n) => change(blood, n)} />
      {member.willpower && <Track name="Willpower" track={member.willpower} change={(n) => change(`${MEMBER}${member.number}/willpower`, n)} />}
      <CarriedItems items={carries} uses={uses} />
    </li>
  );
}

/** One of a member's trackers in a row: what is left of it, − and +. */
function Track({ name, track, change }: { name: string; track: { value: number; most: number }; change: (amount: number) => void }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 text-gold">{name}</span>
      <span className="font-display text-lg" aria-label={`${name}: ${track.value} of ${track.most}`}>
        {track.value}
        <span className="text-sm text-mist"> / {track.most}</span>
      </span>
      <Step label={`Spend ${name}`} tone="blood" disabled={track.value <= 0} onClick={() => change(-1)}>
        −
      </Step>
      <Step label={`Restore ${name}`} disabled={track.value >= track.most} onClick={() => change(1)}>
        +
      </Step>
    </div>
  );
}

function Step({ label, onClick, disabled, tone = "plain", children }: { label: string; onClick: () => void; disabled?: boolean; tone?: "plain" | "blood"; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "grid h-10 min-w-10 place-items-center rounded-full border px-2 text-lg font-semibold transition-colors active:scale-95 tap-off",
        tone === "blood" ? "border-blood bg-blood text-parchment hover:bg-blood-bright" : "border-line bg-night text-parchment hover:border-mist",
      )}
    >
      {children}
    </button>
  );
}
