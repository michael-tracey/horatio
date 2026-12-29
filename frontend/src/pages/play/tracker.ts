import type { InfluenceDetailsIn, ItemTapIn, OnOtherIn, PlayLogEntry, PlayView, TapIn, TemporaryDerangementIn } from "../../api/types";
import { TYPE_NAMES } from "../../influence";
import { USE, useText } from "../../production";
import { applyEquip, describeEquip, EQUIP } from "./equipped";
import { derangementsLeast } from "./lifted";
import { applyPick, applySwitch, bloodOver, describePick, describeSwitch, healthMost, PICK, pickedFor, SWITCH } from "./powers";

/**
 * The Play View's taps on the device. The server works the trackers out from
 * every tap in the order they happened (horatio/play.py); taps not yet sent
 * (the phone is offline, or the request is on its way) are shown on top of the
 * server's view by the same rules, so the screen answers a tap at once.
 */

export type Damage = "normal" | "aggravated";

/** A tap as the device records it: everything the server needs, with its own id. */
export type Tap = TapIn;

/** A log entry, either the server's or a tap still waiting to be sent. */
export type ShownEntry = PlayLogEntry & { pending?: boolean };

export type Shown = Omit<PlayView, "log"> & { log: ShownEntry[] };

const FIXED = ["blood", "willpower", "morality", "beast", "derangements"] as const;
/** A ghoul drinking vitae: +n adds that much to its vitae, which is `blood` (MET: VtM core p. 297). */
export const DRANK = "drank";
type Fixed = (typeof FIXED)[number];

function isFixed(tracker: string): tracker is Fixed {
  return (FIXED as readonly string[]).includes(tracker);
}

/** A random id for a tap, even where `crypto.randomUUID` is missing (plain http). */
export function tapId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// A random id's version, the 15th character: 4 on a tap made here, 8 on the damage a
// flaw does with it (#1617), 9 on the Beast trait a flaw gives with it (#1620). So they
// find each other on any device, with nothing more kept for any.
const VERSION = 14;
const versioned = (id: string, from: string, to: string) => (id[VERSION] === from ? id.slice(0, VERSION) + to + id.slice(VERSION + 1) : null);

/** The id of the damage a flaw does with a tap. */
export function resultOf(id: string): string | null {
  return versioned(id, "4", "8");
}

/** The id of the Beast trait a flaw gives with a tap that feeds. */
export function beastOf(id: string): string | null {
  return versioned(id, "4", "9");
}

/** The tap a flaw's damage or Beast trait came with, or null for any other tap. */
export function causeOf(id: string): string | null {
  return versioned(id, "8", "4") ?? versioned(id, "9", "4");
}

/** A new tap, stamped with when it happened here and the game it was made in. */
export function makeTap(
  what: {
    /** Chosen ahead, for a tap that must never be made twice (feeding's Blood). */
    id?: string;
    kind: Tap["kind"];
    tracker?: string;
    amount?: number;
    damage?: Damage | null;
    note?: string;
    undoes?: string | null;
    influence?: InfluenceDetailsIn | null;
    /** Adding a temporary derangement: its name and where it came from. */
    derangement?: TemporaryDerangementIn | null;
    /** Giving an item away ("item:<id>", −1): who to, and the names for the log. */
    equipment?: ItemTapIn | null;
    /** A power used on another character (a note, #823): whom, and what. */
    on_other?: OnOtherIn | null;
    /** Blood that wasn't spent, or went on healing, or a Beast trait that was no new gain: a flaw does no damage for it (#1617). Not sent. */
    unhurt?: boolean;
    /** The Blood of a feeding: a flaw can give a Beast trait with it (#1620). Not sent. */
    fed?: boolean;
  },
  gameId: string | null | undefined,
  now: Date = new Date(),
): Tap {
  return {
    id: what.id ?? tapId(),
    happened_at: now.toISOString(),
    game_id: gameId ?? null,
    kind: what.kind,
    tracker: what.tracker ?? "",
    amount: what.amount ?? 0,
    damage: what.damage ?? null,
    note: what.note?.trim() ?? "",
    undoes: what.undoes ?? null,
    influence: what.influence ?? null,
    derangement: what.derangement ?? null,
    equipment: what.equipment ?? null,
    on_other: what.on_other ?? null,
  };
}

/** The standing to ask a spend's details with: the tracker is an Influences counter whose spends are logged. */
export function influenceStanding(view: PlayView, tracker: string) {
  const type = view.expendables.find((e) => e.key === tracker)?.influence;
  return type ? view.influence.find((s) => s.type === type) : undefined;
}

/** An influence spend as the game's log reads it, as the server says it: "Elite: 5: No Party Crashers (News Media), To secure the Weather". */
export function spendText(view: PlayView, tracker: string, amount: number, details: InfluenceDetailsIn | null | undefined): string | null {
  const standing = influenceStanding(view, tracker);
  if (!standing || amount >= 0) return null;
  const name = TYPE_NAMES[standing.type] + (amount < -1 ? ` ×${-amount}` : "");
  const action = details && standing.actions.find((a) => a.key === details.action);
  if (!details || !action) return `${name}: details to come`;
  const said = action.label + (details.specialization ? ` (${details.specialization})` : "");
  return details.purpose?.trim() ? `${name}: ${said}, ${details.purpose.trim()}` : `${name}: ${said}`;
}

/** A temporary derangement's tracker in taps: +1 adds it, −1 removes it. */
export const TEMPORARY = "derangement:";

/** A temporary derangement as the log names it: "Phobia: fire, from Voice of Madness". */
export function temporaryLabel(t: { name: string; source: string }): string {
  return t.source ? `${t.name}, from ${t.source}` : t.name;
}

/** Giving an item to another character, or discarding it: "item:<id>", −1 (#282). It changes no tracker. */
export const ITEM = "item:";

/** A give or discard as the log reads it until the server has it: "Gave Silver Dagger to Bram". */
export function itemText(equipment: ItemTapIn | null | undefined): string {
  const name = equipment?.item_name || "an item";
  return equipment?.to_character_id ? `Gave ${name} to ${equipment.to_name || "another character"}` : `Discarded ${name}`;
}

/** A power used on another character as the log reads it until the server has it: "Used Fleshcraft: reshaped (Alien beauty) on Bram" (#823). */
export function onOtherText(on: OnOtherIn, view?: Pick<PlayView, "powers">): string {
  const what = (on.switch && view?.powers.find((p) => p.key === on.switch)?.name) || on.power;
  const picked = on.options?.length ? ` (${on.options.join(", ")})` : "";
  return `Used ${what}${picked} on ${on.character_name || "another character"}`;
}

/** Uses of an item taken off by taps not yet sent, and not undone (#1374): taken off its count already. */
export function usesGoing(log: ShownEntry[], itemId: string): number {
  return log.filter((e) => e.pending && e.kind === "change" && e.tracker === `${USE}${itemId}` && !e.undone).length;
}

/** The items given or discarded by taps not yet sent, and not undone: gone from the Equipment tab already. */
export function itemsGoing(log: ShownEntry[]): Set<string> {
  return new Set(log.filter((e) => e.pending && e.kind === "change" && e.tracker.startsWith(ITEM) && !e.undone).map((e) => e.tracker.slice(ITEM.length)));
}

/** Spending an abiding or innate status for the game: "status:Authority". */
export const STATUS = "status:";
/** Spending a fleeting status for good, by its record: "held:<id>". */
export const HELD = "held:";

export function isStatus(tracker: string): boolean {
  return tracker.startsWith(STATUS) || tracker.startsWith(HELD);
}

/** The status a tap spends, as the Status tab lists it. */
export function statusEntry(view: PlayView, tracker: string) {
  return isStatus(tracker) ? view.status?.carried.find((c) => c.key === tracker) : undefined;
}

/** A Retainer's health and Blood: "retainer:Bocephus/health" (core p. 105). */
export const RETAINER = "retainer:";

/** A power's charges, points or stack (#826): "charge:Kineticism". */
export const CHARGE = "charge:";

/** The counter a tap names, or undefined for another tracker. */
export function chargeOf(view: Pick<PlayView, "charges">, tracker: string) {
  return tracker.startsWith(CHARGE) ? (view.charges ?? []).find((c) => c.key === tracker) : undefined;
}

/** The Retainer kept under a key: its own, or one it had before it was named, saved or removed, which a waiting tap or the log can still have (#1585, #1592). */
export function retainerAt(retainers: PlayView["retainers"], key: string) {
  return retainers.find((r) => r.key === key) ?? retainers.find((r) => r.was?.includes(key));
}

/** The Retainer's tracker a tap names, or undefined for another tracker. */
export function retainerTracker(view: PlayView, tracker: string) {
  if (!tracker.startsWith(RETAINER)) return undefined;
  const at = tracker.lastIndexOf("/");
  const retainer = retainerAt(view.retainers ?? [], tracker.slice(0, at));
  if (!retainer) return undefined;
  const what = tracker.slice(at + 1);
  return { retainer, what, track: what === "blood" ? retainer.blood : what === "health" ? retainer.health : null };
}

/** A member of a group of Stock NPCs (#1056): "member:2/health", marked as health is, "member:2/blood", and "member:2/struck", struck off by hand (#1075). */
export const MEMBER = "member:";

/** An extra track staff gave an NPC (#1691), such as armour: "track:<id>", or "member:2/track:<id>" in a group. */
export const TRACK = "track:";

/** A member as the server names it: "Member 2", or its own name (#1691). */
export function memberName(number: number | string, view?: Pick<PlayView, "stock_members">): string {
  return view?.stock_members?.find((m) => String(m.number) === String(number))?.name ?? `Member ${number}`;
}

/** The member of a group a tap names, and which of its trackers; undefined for another tracker, or a member it hasn't. */
export function memberTracker(view: Pick<PlayView, "stock_members">, tracker: string) {
  if (!tracker.startsWith(MEMBER)) return undefined;
  const [number, what] = tracker.slice(MEMBER.length).split("/");
  const member = (view.stock_members ?? []).find((m) => String(m.number) === number);
  if (!member || !what) return undefined;
  if (what === "health" || what === "struck") return { member, what, track: undefined };
  // Its resource, and the Willpower and extra tracks staff gave the group (#1691).
  const track = what === "blood" ? member.blood : what === "willpower" ? member.willpower : member.tracks?.find((t) => t.key === what);
  return track ? { member, what, track } : undefined;
}

/** What a member's tracker is called: "Rage", "Willpower", "Armour". */
function memberTrackName(view: Pick<PlayView, "blood_name" | "numbers">, what: string | undefined): string {
  if (what === "blood") return view.blood_name;
  if (what === "willpower") return "Willpower";
  if (what === "struck") return "struck off";
  if (what?.startsWith(TRACK)) return view.numbers?.tracks.find((t) => TRACK + t.id === what)?.name ?? "An extra track";
  return "health";
}

/** A tracker of health levels, marked with damage: the character's own, or a member's of a group. */
export function isHealth(tracker: string): boolean {
  return tracker === "health" || (tracker.startsWith(MEMBER) && tracker.endsWith("/health"));
}

/** A member's health levels: the group's stat block's. */
export function memberHealth(view: Pick<PlayView, "stock">): number {
  return view.stock?.stats.health ?? 0;
}

/** Out of the fight: a member with every health level marked (MET: VTM p. 490), or struck off by hand (#1075). */
export function memberDown(view: Pick<PlayView, "stock">, member: { marks: string[]; struck?: boolean }): boolean {
  return !!member.struck || member.marks.length >= memberHealth(view);
}

/** An ally a power calls up (issue #827): "ally:Arms of the Abyss#2", and ".../health". */
export const ALLY = "ally:";

/** The ally a tap names, and which of its trackers (undefined for calling it up or dismissing it). */
export function allyTracker(view: PlayView, tracker: string) {
  if (!tracker.startsWith(ALLY)) return undefined;
  const [slot, what] = tracker.split("/");
  const ally = (view.summons ?? []).flatMap((s) => s.allies).find((a) => a.key === slot);
  if (!ally) return undefined;
  return { ally, what, track: what === "blood" ? ally.blood : what === "health" ? ally.health : undefined };
}

/** What a tracker is called, as the log names it. */
export function trackerName(view: PlayView, tracker: string): string {
  const names: Record<string, string> = {
    blood: view.blood_name,
    [DRANK]: "Drank vitae",
    willpower: "Willpower",
    health: "Health",
    morality: view.morality?.name ?? "Morality",
    beast: "Beast traits",
    derangements: "Derangement traits",
  };
  if (names[tracker]) return names[tracker];
  const found = view.expendables.find((e) => e.key === tracker);
  if (found) return found.detail ? `${found.name}: ${found.detail}` : found.name;
  const temporary = view.derangements.temporary.find((t) => t.key === tracker);
  if (temporary) return temporaryLabel(temporary);
  const kept = retainerTracker(view, tracker);
  if (kept) return `${kept.retainer.name || "Retainer"}: ${kept.what === "blood" ? "Blood" : "health"}`;
  const ally = allyTracker(view, tracker);
  if (ally) return ally.what ? `${ally.ally.name}: ${ally.what === "blood" ? "Blood" : "health"}` : ally.ally.name;
  if (tracker.startsWith(MEMBER)) {
    const [number, what] = tracker.slice(MEMBER.length).split("/");
    return `${/^\d+$/.test(number ?? "") ? memberName(number!, view) : "A member"}: ${memberTrackName(view, what)}`;
  }
  const charge = chargeOf(view, tracker);
  if (charge) return charge.name;
  const status = statusEntry(view, tracker);
  if (status) return status.name;
  if (tracker.startsWith(STATUS)) return tracker.slice(STATUS.length);
  if (tracker.startsWith(PICK)) return pickedFor(view, tracker.slice(PICK.length)).join(": ");
  const power = tracker.startsWith(SWITCH) ? view.powers.find((p) => SWITCH + p.key === tracker) : undefined;
  return power?.name ?? tracker;
}

/** The highest a tracker goes on this sheet; undefined for one it lacks. */
function most(view: PlayView, tracker: string): number | undefined {
  switch (tracker) {
    case "blood":
      return view.blood.most;
    case "willpower":
      return view.willpower.most;
    case "morality":
      return view.morality?.rating;
    case "beast":
      return view.panels.beast ? view.beast.most : undefined;
    case DRANK:
      return view.vitae ? view.blood.most : undefined;
    case "derangements":
      return view.derangements.most;
    case "health":
      return healthMost(view);
  }
  if (tracker.startsWith(TEMPORARY)) return view.derangements.temporary.some((t) => t.key === tracker) ? 1 : undefined;
  if (tracker.startsWith(RETAINER)) return retainerTracker(view, tracker)?.track?.most;
  if (tracker.startsWith(ALLY)) {
    const found = allyTracker(view, tracker);
    return found && (found.what ? (found.track ?? undefined)?.most : 1);
  }
  if (tracker.startsWith(MEMBER)) {
    const found = memberTracker(view, tracker);
    return found && (found.what === "health" ? memberHealth(view) : found.what === "struck" ? 1 : found.track?.most);
  }
  if (tracker.startsWith(CHARGE)) return chargeOf(view, tracker)?.most;
  if (isStatus(tracker)) return statusEntry(view, tracker) ? 1 : undefined;
  return view.expendables.find((e) => e.key === tracker)?.uses;
}

const clamp = (value: number, top: number, least = 0) => Math.max(least, Math.min(value, top));

/** Call up an ally (fresh, every level clear) or dismiss it, or tap its health or Blood while it is out, as the server does (issue #827). */
function applyAlly(view: PlayView, tracker: string, amount: number): [number, number] | null {
  const found = allyTracker(view, tracker);
  if (!found) return null;
  const { ally, what, track } = found;
  if (!what) {
    const before = ally.out ? 1 : 0;
    if (amount > 0 && !ally.out) {
      ally.out = true;
      ally.order = Math.max(0, ...(view.summons ?? []).flatMap((s) => s.allies).map((a) => a.order)) + 1;
      if (ally.health) ally.health.value = ally.health.most;
      if (ally.blood) ally.blood.value = ally.blood.most;
    } else if (amount < 0 && ally.out) {
      ally.out = false;
      ally.order = 0;
    }
    return [before, ally.out ? 1 : 0];
  }
  if (!track) return null;
  const before = track.value;
  if (ally.out) track.value = clamp(before + amount, track.most);
  return [before, track.value];
}

/**
 * Apply one change to `view` (changed in place), as the server does, and say
 * what the tracker was before and after (for health, boxes marked). What
 * switching a form or power also did goes in `said`.
 */
export function applyChange(view: PlayView, tracker: string, amount: number, damage: Damage | null = null, said: string[] = []): [number, number] | null {
  if (tracker.startsWith(SWITCH)) return applySwitch(view, tracker.slice(SWITCH.length), amount, said);
  if (tracker.startsWith(PICK)) return applyPick(view, tracker.slice(PICK.length), amount, said);
  if (tracker.startsWith(EQUIP)) return applyEquip(view, tracker.slice(EQUIP.length), amount, said);
  // An item given or discarded is no longer held, so no longer equipped.
  if (tracker.startsWith(ITEM) && amount < 0) {
    const id = tracker.slice(ITEM.length);
    view.equipped = view.equipped.filter((i) => i !== id);
    view.equipment = view.equipment.filter((i) => i.id !== id);
    return null;
  }
  const top = most(view, tracker);
  if (top === undefined) return null;
  if (isHealth(tracker)) {
    const marks = tracker === "health" ? view.health.marks : memberTracker(view, tracker)!.member.marks;
    const before = marks.length;
    const kind = damage ?? "normal";
    if (amount > 0) {
      for (let i = 0; i < amount && marks.length < top; i++) marks.push(kind);
    } else {
      for (let i = 0; i < -amount; i++) {
        const at = marks.lastIndexOf(kind);
        if (at < 0) break;
        marks.splice(at, 1);
      }
    }
    return [before, marks.length];
  }
  // A ghoul's vitae: drunk into a full pool it takes the place of human Blood, which is never spent.
  if (view.vitae && (tracker === "blood" || tracker === DRANK)) {
    const before = view.blood.value;
    view.blood.value = clamp(before + amount, top);
    view.vitae.human = clamp(view.vitae.human, view.vitae.pool - view.blood.value);
    return [before, view.blood.value];
  }
  if (isFixed(tracker)) {
    const t = tracker === "morality" ? view.morality! : view[tracker];
    const before = t.value;
    // Kept past the pool while the power lasts (#854); a tap made over the pool takes nothing more than it brings.
    const ceiling = tracker === "blood" && bloodOver(view) ? Math.max(top, before + Math.max(amount, 0)) : top;
    // A Malkavian never has fewer than 1 Derangement trait, but while her weakness is lifted (#1218).
    t.value = clamp(before + amount, ceiling, tracker === "derangements" ? derangementsLeast(view) : 0);
    return [before, t.value];
  }
  if (tracker.startsWith(TEMPORARY)) {
    const temporary = view.derangements.temporary.find((t) => t.key === tracker)!;
    const before = temporary.held ? 1 : 0;
    temporary.held = clamp(before + amount, top) > 0;
    return [before, temporary.held ? 1 : 0];
  }
  const status = statusEntry(view, tracker);
  if (status) {
    const before = status.spent ? 0 : 1;
    const after = clamp(before + amount, top);
    status.spent = after === 0;
    if (!status.spent) status.spent_by = null;
    return [before, after];
  }
  const charge = chargeOf(view, tracker);
  if (charge) {
    const before = charge.value;
    charge.value = clamp(before + amount, top);
    return [before, charge.value];
  }
  const member = memberTracker(view, tracker);
  if (member?.what === "struck") {
    const before = member.member.struck ? 1 : 0;
    member.member.struck = clamp(before + amount, top) > 0;
    return [before, member.member.struck ? 1 : 0];
  }
  const kept = retainerTracker(view, tracker)?.track ?? member?.track;
  if (kept) {
    const before = kept.value;
    kept.value = clamp(before + amount, top);
    return [before, kept.value];
  }
  if (tracker.startsWith(ALLY)) return applyAlly(view, tracker, amount);
  const found = view.expendables.find((e) => e.key === tracker)!;
  const before = found.left;
  found.left = clamp(before + amount, top);
  return [before, found.left];
}

/** The change as the log reads it: "Blood 7 → 6". */
export function describe(
  view: PlayView,
  tap: Pick<Tap, "kind" | "tracker" | "amount" | "damage" | "influence" | "equipment"> & Partial<Pick<Tap, "on_other">>,
  change: [number, number] | null,
  said: string[] = [],
): string {
  if (tap.kind === "note") return tap.on_other ? onOtherText(tap.on_other, view) : "Note";
  if (tap.tracker.startsWith(ITEM)) return itemText(tap.equipment);
  if (tap.tracker.startsWith(USE)) return useText(tap.equipment?.item_name);
  if (tap.tracker.startsWith(SWITCH)) return describeSwitch(view, tap.tracker.slice(SWITCH.length), tap.amount, said);
  if (tap.tracker.startsWith(PICK)) return describePick(view, tap.tracker.slice(PICK.length), tap.amount, said);
  if (tap.tracker.startsWith(EQUIP)) return describeEquip(view, tap.tracker.slice(EQUIP.length), tap.amount, said);
  const spent = tap.kind === "change" ? spendText(view, tap.tracker, tap.amount, tap.influence) : null;
  if (spent) return spent;
  if (tap.tracker === DRANK) {
    const text = `Drank ${tap.amount} vitae`;
    return change ? `${text}: Vitae ${change[0]} → ${change[1]}` : text;
  }
  if (tap.tracker.startsWith(MEMBER) && tap.tracker.endsWith("/struck")) {
    const whose = trackerName(view, tap.tracker).replace(/: struck off$/, "");
    const text = `${whose}: ${tap.amount > 0 ? "struck off" : "back in the fight"}`;
    return change ? text : `${text} (not on the sheet now)`;
  }
  if (isHealth(tap.tracker)) {
    const whose = tap.tracker === "health" ? "Health" : trackerName(view, tap.tracker).replace(/: health$/, "");
    const text = `${whose}: ${tap.amount > 0 ? "took" : "healed"} ${Math.abs(tap.amount)} ${tap.damage ?? "normal"}`;
    return change ? `${text} (${change[0]} → ${change[1]} marked)` : `${text} (not on the sheet now)`;
  }
  const name = trackerName(view, tap.tracker);
  if (isStatus(tap.tracker)) {
    if (tap.amount > 0) return `${name} back`;
    return tap.tracker.startsWith(HELD) ? `Spent ${name} for good` : `Spent ${name}`;
  }
  if (tap.tracker.startsWith(TEMPORARY)) return `Temporary derangement ${tap.amount > 0 ? "added" : "removed"}: ${name}`;
  if (tap.tracker.startsWith(ALLY) && !tap.tracker.includes("/")) return `${tap.amount > 0 ? "Called up" : "Dismissed"} ${name}`;
  return change ? `${name} ${change[0]} → ${change[1]}` : `${name} ${tap.amount > 0 ? "+" : "−"}${Math.abs(tap.amount)}`;
}

function copy(view: PlayView): Shown {
  return {
    ...view,
    blood: { ...view.blood },
    willpower: { ...view.willpower },
    beast: { ...view.beast },
    vitae: view.vitae ? { ...view.vitae } : null,
    derangements: { ...view.derangements, temporary: view.derangements.temporary.map((t) => ({ ...t })) },
    morality: view.morality ? { ...view.morality } : null,
    health: { ...view.health, marks: [...view.health.marks] },
    expendables: view.expendables.map((e) => ({ ...e })),
    retainers: (view.retainers ?? []).map((r) => ({ ...r, health: { ...r.health }, blood: r.blood ? { ...r.blood } : null })),
    summons: (view.summons ?? []).map((s) => ({ ...s, allies: s.allies.map((a) => ({ ...a, health: a.health ? { ...a.health } : null, blood: a.blood ? { ...a.blood } : null })) })),
    stock_members: (view.stock_members ?? []).map((m) => ({ ...m, marks: [...m.marks], blood: { ...m.blood }, willpower: m.willpower ? { ...m.willpower } : null, tracks: (m.tracks ?? []).map((t) => ({ ...t })) })),
    charges: (view.charges ?? []).map((c) => ({ ...c })),
    powers: view.powers.map((p) => ({ ...p })),
    equipment: [...view.equipment],
    equipped: [...view.equipped],
    status: view.status ? { ...view.status, carried: view.status.carried.map((c) => ({ ...c })) } : null,
    log: view.log.map((e) => ({ ...e })),
  };
}

/**
 * The server's view with the taps still waiting on top, in the order they were
 * made: what the screen shows. Undoing a waiting tap skips it; undoing one the
 * server has takes back what it changed.
 */
export function withPending(view: PlayView, pending: Tap[]): Shown {
  const shown = copy(view);
  const undone = new Set(pending.filter((t) => t.kind === "undo").map((t) => t.undoes));
  const entries: ShownEntry[] = [];
  for (const tap of pending) {
    let change: [number, number] | null = null;
    let text: string;
    if (tap.kind === "undo") {
      const target = pending.find((t) => t.id === tap.undoes);
      const saved = shown.log.find((e) => e.id === tap.undoes);
      if (saved && !saved.undone) {
        saved.undone = true;
        if (saved.kind === "change" && saved.before !== null && saved.after !== null) {
          const delta = saved.after - saved.before;
          applyChange(shown, saved.tracker, -delta, (saved.damage as Damage | null) ?? null);
        }
      }
      const was = target ? entries.find((e) => e.id === target.id)?.text : saved?.text;
      text = was ? `Undid: ${was}` : "Undid a tap";
    } else {
      // A temporary derangement added on this device, not yet on the server.
      if (tap.derangement && !shown.derangements.temporary.some((t) => t.key === tap.tracker)) {
        shown.derangements.temporary.push({ key: tap.tracker, name: tap.derangement.name, source: tap.derangement.source ?? "", held: false });
      }
      const said: string[] = [];
      if (tap.kind === "change" && !undone.has(tap.id)) {
        change = applyChange(shown, tap.tracker, tap.amount, (tap.damage as Damage | null) ?? null, said);
        // The spend Undo on the Status tab takes back.
        const status = statusEntry(shown, tap.tracker);
        if (status?.spent && tap.amount < 0) status.spent_by = tap.id;
      }
      else if (tap.kind === "change") change = applyChange(copy(shown), tap.tracker, tap.amount, (tap.damage as Damage | null) ?? null, said);
      text = describe(shown, tap, change, said);
    }
    entries.push({
      id: tap.id,
      kind: tap.kind,
      tracker: tap.tracker,
      amount: tap.amount,
      damage: tap.damage ?? null,
      before: change?.[0] ?? null,
      after: change?.[1] ?? null,
      text,
      note: tap.note,
      happened_at: tap.happened_at,
      actor_name: "You",
      by_staff: false,
      undone: undone.has(tap.id),
      undoes: tap.undoes ?? null,
      upkeep: false,
      pending: true,
    });
  }
  // Newest first, as the server sends its log; a waiting tap is newer than any sent.
  shown.log = [...entries.reverse(), ...shown.log].sort((a, b) => Date.parse(b.happened_at) - Date.parse(a.happened_at));
  return shown;
}

/** The tap Undo takes back: the newest not already undone, and not itself an undo. */
export function latestUndoable(log: ShownEntry[]): ShownEntry | undefined {
  // Retainer upkeep is the troupe's rule, taken as the night began: a correction is a tap like any other.
  const last = log.find((e) => e.kind !== "undo" && !e.undone && !e.upkeep);
  // A flaw's damage or Beast trait is named by the tap it came with, and goes with it (#1617).
  const cause = last && causeOf(last.id);
  return (cause && log.find((e) => e.id === cause && !e.undone)) || last;
}

/** Where a tracker stands, for a toast: "5/6", "1/9 marked", "1 of 2 left"; null for one with no count. */
function level(view: PlayView, tracker: string): string | null {
  if (tracker === "health") return `${view.health.marks.length}/${healthMost(view)} marked`;
  const member = memberTracker(view, tracker);
  if (member?.what === "struck") return null;
  if (member) return member.what === "health" ? `${member.member.marks.length}/${memberHealth(view)} marked` : `${member.track!.value}/${member.track!.most}`;
  if (tracker === DRANK) return view.vitae ? `${view.blood.value}/${view.blood.most}` : null;
  if (isFixed(tracker)) {
    const t = tracker === "morality" ? view.morality : view[tracker];
    const top = most(view, tracker);
    return t && top !== undefined ? `${t.value}/${top}` : null;
  }
  const kept = retainerTracker(view, tracker)?.track;
  if (kept) return `${kept.value}/${kept.most}`;
  const ally = allyTracker(view, tracker)?.track;
  if (ally) return `${ally.value}/${ally.most}`;
  const found = view.expendables.find((e) => e.key === tracker);
  return found ? `${found.left} of ${found.uses} left` : null;
}

/**
 * What the toast says a tap did, and where the tracker stands after it:
 * "Spent 1 Blood · 9/10". Worded apart from the log's line ("Blood 10 → 9"),
 * which stays the record. `view` is the screen as it was before the tap.
 */
export function tapToast(view: Shown, tap: Tap): string {
  const after = withPending(view, [tap]);
  if (tap.kind === "note") return tap.on_other ? onOtherText(tap.on_other, view) : "Note added";
  if (tap.kind === "undo") {
    const undone = view.log.find((e) => e.id === tap.undoes);
    const now = undone?.kind === "change" ? level(after, undone.tracker) : null;
    return now ? `Undone · ${trackerName(view, undone!.tracker)} ${now}` : "Undone";
  }
  const { tracker, amount } = tap;
  const n = Math.abs(amount);
  const now = level(after, tracker);
  const tail = now ? ` · ${now}` : "";
  const name = trackerName(view, tracker);
  // A flaw's damage names it (#1617): "Took 1 normal from Blood Rot · 1/9 marked".
  if (tracker === "health") return `${amount > 0 ? "Took" : "Healed"} ${n} ${tap.damage ?? "normal"}${amount > 0 && causeOf(tap.id) && tap.note ? ` from ${tap.note}` : ""}${tail}`;
  // A member of a group (#1056): "Member 2 took 1 normal · 1/2 marked", "Member 2 spent 1 Rage · 9/10", "Member 2 struck off".
  const member = memberTracker(view, tracker);
  if (member?.what === "health") return `${member.member.name} ${amount > 0 ? "took" : "healed"} ${n} ${tap.damage ?? "normal"}${tail}`;
  if (member?.what === "struck") return `${member.member.name} ${amount > 0 ? "struck off" : "back in the fight"}`;
  // "Rook: Armour −1 · 2/3" (#1691).
  if (member?.what.startsWith(TRACK)) return `${name} ${amount < 0 ? "−" : "+"}${n}${tail}`;
  if (member) return `${member.member.name} ${amount < 0 ? "spent" : "restored"} ${n} ${memberTrackName(view, member.what)}${tail}`;
  if (tracker.startsWith(TRACK)) return `${name} ${amount < 0 ? "−" : "+"}${n}${tail}`;
  if (tracker === DRANK) return `Drank ${n} vitae${tail}`;
  // A power's Use button names the power the spend was for, as its note.
  if (tracker === "blood" || tracker === "willpower") return `${amount < 0 ? "Spent" : "Restored"} ${n} ${name}${amount < 0 && tap.note ? ` on ${tap.note}` : ""}${tail}`;
  if (view.expendables.some((e) => e.key === tracker)) return `${amount < 0 ? "Used" : "Restored"} ${n} ${name}${tail}`;
  if (tracker.startsWith(ALLY) && !tracker.includes("/")) return `${name} ${amount > 0 ? "called up" : "dismissed"}`;
  // So does a Beast trait (#1620): "Beast traits +1 from Conspicuous Consumption · 2/5".
  if (isFixed(tracker) || tracker.startsWith(RETAINER) || tracker.startsWith(ALLY)) return `${name} ${amount < 0 ? "−" : "+"}${n}${tracker === "beast" && causeOf(tap.id) && tap.note ? ` from ${tap.note}` : ""}${tail}`;
  if (isStatus(tracker)) return amount < 0 ? `${name} spent${tracker.startsWith(HELD) ? " for good" : ""}` : `${name} restored`;
  if (tracker.startsWith(TEMPORARY)) return amount > 0 ? "Derangement added" : "Derangement removed";
  if (tracker.startsWith(ITEM)) {
    const item = tap.equipment?.item_name || "Item";
    return tap.equipment?.to_character_id ? `${item} given to ${tap.equipment.to_name || "another character"}` : `${item} discarded`;
  }
  if (tracker.startsWith(SWITCH)) {
    const power = view.powers.find((p) => SWITCH + p.key === tracker);
    if (power?.form) return amount > 0 ? `Now in ${power.name}` : `Left ${power.name}`;
    return `${power?.name ?? name} switched ${amount > 0 ? "on" : "off"}`;
  }
  if (tracker.startsWith(EQUIP)) return `${view.equipment.find((i) => EQUIP + i.id === tracker)?.name ?? "Item"} ${amount > 0 ? "equipped" : "put away"}`;
  // "Picked Rugged for Protean: Flesh of Marble: dropped Ballistic (2 at most)", as the log says it.
  if (tracker.startsWith(PICK)) return after.log.find((e) => e.id === tap.id)?.text ?? "Saved";
  return "Saved";
}

/**
 * What the toast says taps made together did, each after the one before:
 * "Spent 1 Blood · 9/10 · Celerity switched on". Undoing them together says
 * "Undone" once, with where each tracker stands now.
 */
export function tapsToast(view: Shown, taps: Tap[]): string {
  const said: string[] = [];
  let now = view;
  for (const tap of taps) {
    said.push(tapToast(now, tap));
    now = withPending(now, [tap]);
  }
  if (taps.length > 1 && taps.every((t) => t.kind === "undo")) {
    return ["Undone", ...said.map((s) => s.replace(/^Undone( · )?/, "")).filter(Boolean)].join(" · ");
  }
  return said.join(" · ");
}

/** Damage marked into the Incapacitated boxes: the character loses their simple action. */
export function incapacitated(view: PlayView): boolean {
  const before = healthMost({ ...view, health: { ...view.health, levels: view.health.levels.filter((l) => l.name !== "Incapacitated") } });
  return view.health.marks.length > before;
}

// --- The queue of taps not yet sent, kept on the device ------------------------

const key = (characterId: string) => `horatio.play.${characterId}`;

/** Taps waiting to be sent for a character; empty if the browser keeps nothing. */
export function loadQueue(characterId: string, storage: Storage | undefined = globalThis.localStorage): Tap[] {
  try {
    const raw = storage?.getItem(key(characterId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Tap[]).filter((t) => t && typeof t.id === "string") : [];
  } catch {
    return [];
  }
}

export function saveQueue(characterId: string, taps: Tap[], storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (taps.length) storage?.setItem(key(characterId), JSON.stringify(taps));
    else storage?.removeItem(key(characterId));
  } catch {
    // Private windows and full storage keep nothing; the taps stay in memory.
  }
}

/** The queue once a batch has been sent: what was sent is gone, newer taps stay. */
export function afterSending(queue: Tap[], sent: Tap[]): Tap[] {
  const ids = new Set(sent.map((t) => t.id));
  return queue.filter((t) => !ids.has(t.id));
}
