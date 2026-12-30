import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { EquipmentItemOut, EquipmentOut, EquipmentHolderOut } from "../../api/types";
import { ActionMenu, MenuGroup, MenuItem } from "../../components/ActionMenu";
import { DataTable, type Column } from "../../components/DataTable";
import { DateInput } from "../../components/DateInput";
import { Dialog } from "../../components/Dialog";
import { EmptyState, showFilters } from "../../components/EmptyState";
import { InfoButton } from "../../components/InfoButton";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Notice, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { DiscardForm, GiveForm } from "../character/ItemActions";
import { useLoaded } from "../../loaded";
import { BloodHeld } from "./BloodHeld";
import { cyclePath } from "./cycles";
import { EquipmentEditor, useEquipmentRules, useTroupeTemplates } from "./EquipmentEditor";
import { factsText, givenText, kindText, qualityText, type Kind } from "./equipment";
import { everyoneLink } from "./roster";
import { itemsCsv, readSearch, searchQuery, STATUS_NAMES, writeSearch, type ItemChange, type ItemSearch, type Sort, type Status } from "./equipmentSearch";
import { charactersFilter, encode } from "./filters";

const KINDS: { key: Kind; name: string }[] = [
  { key: "melee", name: "Melee weapons" },
  { key: "ranged", name: "Ranged weapons" },
  { key: "protective", name: "Protective gear" },
  { key: "miscellaneous", name: "Miscellaneous gear" },
  { key: "text", name: "Vampiric texts" },
];
const GRADES = [
  { key: "cheap", name: "Cheap" },
  { key: "standard", name: "Standard" },
  { key: "special", name: "Special" },
];
const SORT_NAMES: Record<Sort, string> = { holder: "Holder", name: "Name", date: "Date given, newest first" };

/**
 * Every item the troupe's home characters hold, for its storytellers and
 * assistants: give one, change it, move it to another home character, discard it
 * or take it back. A search finds items by words in them, holder, kind, quality,
 * grade, who gave them and when, held or discarded (kept in the URL); each opens
 * with its history, the list exports as a CSV, and Find these characters opens
 * the Characters list on their holders. Items go with a character whose home
 * troupe changes.
 */
export function EquipmentTab({ troupeId, troupeName }: { troupeId: string; troupeName: string }) {
  const dates = useDates();
  const [params, setParams] = useSearchParamsUpdate();
  const search = readSearch(params);
  // Built on the address as it now is: the search box's wait can end just after a
  // filter is chosen, before the page has caught up, and would undo it (#1030).
  const update = (change: ItemChange) =>
    setParams(
      (params) => {
        const now = readSearch(params);
        return writeSearch({ ...now, ...(typeof change === "function" ? change(now) : change) });
      },
      { replace: true },
    );
  const [giving, setGiving] = useState(false);
  const [given, setGiven] = useState("");
  const query = searchQuery(search, (day) => dates.fromInput(`${day}T00:00`));
  const list = useQuery({
    queryKey: ["troupe-equipment", troupeId, query],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/equipment", { params: { path: { troupe_id: troupeId }, query } })),
    placeholderData: (previous) => previous,
  });
  const rules = useEquipmentRules("vampire");
  const loaded = useLoaded(list);
  if (loaded.instead) return loaded.instead;
  const { items, characters, givers, not_shown } = loaded.data;
  // Nothing ever given here (held, taken back, discarded or a retired character's), and no search set: nothing to find yet.
  const ever = items.length + givers.length + Object.values(not_shown).reduce((sum, n) => sum + n, 0);
  const none = !showFilters(ever, writeSearch(search).toString() !== "");

  return (
    <div className="flex flex-col gap-4">
      <Card
        title="Equipment"
        info={
          <InfoButton label="About equipment">
            Only a character's home troupe gives it equipment or changes what it holds, and an item goes with its character wherever its home is. Weapons,
            protective gear and other gear, with the book's qualities (MET: VTM pp. 515–524), and Vampiric Texts.
          </InfoButton>
        }
        actions={
          !giving && (
            <Button
              variant="secondary"
              onClick={() => {
                setGiving(true);
                setGiven("");
              }}
            >
              Give equipment
            </Button>
          )
        }
      >
        {none && !giving ? (
          <EmptyState title="No equipment yet.">What {troupeName}'s home characters hold, PCs and NPCs, shows here. Start with Give equipment, above.</EmptyState>
        ) : (
          <p className="mb-3 text-sm text-mist">What {troupeName}'s home characters hold, PCs and NPCs.</p>
        )}
        {giving && (
          <EquipmentEditor
            troupeId={troupeId}
            troupeName={troupeName}
            holders={characters}
            onDone={(name) => {
              setGiving(false);
              setGiven(name);
            }}
          />
        )}
        {given && <Notice>Given {given}.</Notice>}
      </Card>
      {!none && <SearchForm search={search} update={update} rules={rules.data} holders={holderChoices(characters, items)} givers={givers} />}
      {!none && <Results troupeId={troupeId} troupeName={troupeName} search={search} update={update} items={items} notShown={not_shown} rules={rules.data} holders={characters} />}
      <BloodHeld troupeId={troupeId} />
      <TroupeTemplates troupeId={troupeId} troupeName={troupeName} rules={rules.data} />
    </div>
  );
}

/** The characters to search by: the troupe's home characters, and any other holder found (a retired one). */
function holderChoices(characters: EquipmentHolderOut[], items: EquipmentItemOut[]): { id: string; name: string }[] {
  const found = new Map(characters.map((c) => [c.id, c.name]));
  for (const i of items) if (!found.has(i.character_id)) found.set(i.character_id, i.character_name);
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

function SearchForm({
  search,
  update,
  rules,
  holders,
  givers,
}: {
  search: ItemSearch;
  update: (change: ItemChange) => void;
  rules: EquipmentOut | undefined;
  holders: { id: string; name: string }[];
  givers: { id: string; name: string }[];
}) {
  // Typing waits a moment before it searches.
  const [words, setWords] = useState(search.q);
  useEffect(() => {
    if (words === search.q) return;
    const wait = setTimeout(() => update({ q: words }), 300);
    return () => clearTimeout(wait);
  });
  const qualities = [...new Set((rules?.qualities ?? []).filter((q) => !search.kind || q.kind === search.kind).map((q) => q.name))].sort((a, b) => a.localeCompare(b));
  const nameOf = (id: string) => holders.find((h) => h.id === id)?.name ?? "another character";
  const toggle = (status: Status) =>
    update((now) => {
      const statuses = now.statuses.includes(status) ? now.statuses.filter((s) => s !== status) : [...now.statuses, status];
      return { statuses: statuses.length ? statuses : ["held"] };
    });
  const narrow = "min-w-40 flex-1 sm:max-w-56 sm:flex-none";
  return (
    <Card title="Find items">
      <div className="flex flex-col gap-3">
        <Input
          type="search"
          aria-label="Search equipment"
          placeholder="Name, quality, special effect, description or staff note…"
          value={words}
          onChange={(e) => setWords(e.target.value)}
        />
        <div className="flex flex-wrap gap-3">
          <div className={narrow}>
            <Field label="Held by">
              <Select value="" onChange={(e) => {
                  const id = e.target.value;
                  if (id) update((now) => ({ holders: [...now.holders.filter((h) => h !== id), id] }));
                }}>
                <option value="">{search.holders.length ? "And…" : "Every character"}</option>
                {holders
                  .filter((h) => !search.holders.includes(h.id))
                  .map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Kind">
              <Select
                value={search.kind}
                onChange={(e) => {
                  const kind = e.target.value;
                  const keeps = (quality: string) => !kind || (rules?.qualities ?? []).some((q) => q.kind === kind && q.name === quality);
                  update((now) => ({ kind, ...(keeps(now.quality) ? {} : { quality: "" }) }));
                }}
              >
                <option value="">Every kind</option>
                {KINDS.map((k) => (
                  <option key={k.key} value={k.key}>
                    {k.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Quality">
              <Select value={search.quality} onChange={(e) => update({ quality: e.target.value })}>
                <option value="">Any quality</option>
                {qualities.map((q) => (
                  <option key={q}>{q}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Grade">
              <Select value={search.grade} onChange={(e) => update({ grade: e.target.value })}>
                <option value="">Any grade</option>
                {GRADES.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Given by">
              <Select value={search.givenBy} onChange={(e) => update({ givenBy: e.target.value })}>
                <option value="">Anyone</option>
                {givers.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Given from">
              <DateInput value={search.from} onChange={(e) => update({ from: e.target.value })} />
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Given until">
              <DateInput value={search.to} onChange={(e) => update({ to: e.target.value })} />
            </Field>
          </div>
          <div className={narrow}>
            <Field label="Sort by">
              <Select value={search.sort} onChange={(e) => update({ sort: e.target.value as Sort })}>
                {Object.entries(SORT_NAMES).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>
        {search.holders.length > 0 && (
          <ul aria-label="Holders searched" className="flex flex-wrap gap-2">
            {search.holders.map((id) => (
              <li key={id} className="inline-flex h-8 items-center gap-1 rounded-full border border-gold/50 px-2 text-xs text-gold">
                {nameOf(id)}
                <button type="button" aria-label={`Remove ${nameOf(id)}`} className="text-mist hover:text-parchment" onClick={() => update((now) => ({ holders: now.holders.filter((h) => h !== id) }))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <legend className="sr-only">Which items</legend>
          {(Object.keys(STATUS_NAMES) as Status[]).map((status) => (
            <label key={status} className="flex items-center gap-1.5">
              <input type="checkbox" checked={search.statuses.includes(status)} onChange={() => toggle(status)} />
              {STATUS_NAMES[status]}
            </label>
          ))}
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={search.retired} onChange={() => update((now) => ({ retired: !now.retired }))} />
            Held by retired characters
          </label>
        </fieldset>
      </div>
    </Card>
  );
}

/** What is found: a table on a wide screen, blocks on a phone or a narrow window. */
function Results({
  troupeId,
  troupeName,
  search,
  update,
  items,
  notShown,
  rules,
  holders,
}: {
  troupeId: string;
  troupeName: string;
  search: ItemSearch;
  update: (change: ItemChange) => void;
  items: EquipmentItemOut[];
  notShown: Record<string, number>;
  rules: EquipmentOut | undefined;
  holders: EquipmentHolderOut[];
}) {
  const dates = useDates();
  const searching = writeSearch(search).toString() !== "";
  const hidden = (Object.keys(notShown) as Status[]).filter((s) => notShown[s]);
  const owners = [...new Set(items.map((i) => i.character_id))];
  const exportCsv = () => {
    const csv = itemsCsv(items, (at) => dates.toInput(at).slice(0, 10));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = `${troupeName} equipment.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  // On a phone or a narrow window each row folds into a block under the item's name (DataTable).
  const columns: Column<EquipmentItemOut>[] = [
    { key: "item", header: "Item", phone: "title", cell: (item) => <ItemName item={item} rules={rules} /> },
    { key: "held-by", header: "Held by", phone: "shown", cell: (item) => <HeldBy item={item} troupeId={troupeId} /> },
    { key: "kind", header: "Kind", phone: "shown", cell: (item) => item.kind_name },
    {
      key: "qualities",
      header: "Qualities",
      phone: "shown",
      cell: (item) => (item.qualities.length ? item.qualities.map(qualityText).join(", ") : <span className="text-mist">No qualities</span>),
      folded: (item) => (item.qualities.length ? item.qualities.map(qualityText).join(", ") : null),
    },
    { key: "grade", header: "Grade", phone: "shown", cell: (item) => item.grade.charAt(0).toUpperCase() + item.grade.slice(1) },
    { key: "given", header: "Given", phone: "shown", className: "text-xs text-mist", cell: (item) => <Given item={item} troupeName={troupeName} /> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      label: "Actions",
      phone: "always",
      className: "text-right",
      cell: (item) => <ItemActions item={item} troupeId={troupeId} troupeName={troupeName} holders={holders} />,
    },
  ];
  return (
    <section aria-label="Equipment found" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="text-mist">{items.length === 1 ? "1 item" : `${items.length} items`}</span>
        {items.length > 0 && (
          <>
            <Button variant="secondary" className="min-h-8" onClick={exportCsv}>
              Export CSV
            </Button>
            <Link to={everyoneLink(troupeId, { filter: encode(charactersFilter(owners)) })} className="text-gold underline hover:text-parchment">
              Find these characters
            </Link>
          </>
        )}
        {hidden.length > 0 && (
          <span className="text-mist">
            · {hidden.map((s) => `${notShown[s]} ${STATUS_NAMES[s].toLowerCase()}`).join(" and ")} not shown{" "}
            <button type="button" className="underline hover:text-parchment" onClick={() => update((now) => ({ statuses: [...new Set([...now.statuses, ...hidden])] }))}>
              Show {hidden.length === 1 && notShown[hidden[0]!] === 1 ? "it" : "them"}
            </button>
          </span>
        )}
      </div>
      {items.length === 0 ? (
        <Empty>{searching ? "No equipment matches." : "No equipment yet."}</Empty>
      ) : (
        <div className="rounded-md border border-ash bg-dusk px-3">
          <DataTable label="Equipment" columns={columns} rows={items} rowKey={(item) => item.id} rowLabel={rowLabel} stackBelow="lg" />
        </div>
      )}
    </section>
  );
}

/** A row's name, for screen readers and tests: the item and who holds it. */
const rowLabel = (item: EquipmentItemOut) => `${item.name}, held by ${item.character_name}`;

/** An item's name, which opens what it does in a dialog, and what marks it out. */
function ItemName({ item, rules }: { item: EquipmentItemOut; rules: EquipmentOut | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <button type="button" aria-haspopup="dialog" className="text-left font-medium text-gold hover:underline" onClick={() => setOpen(true)}>
          {item.name}
        </button>
        {item.status !== "held" && <Badge tone="blood">{STATUS_NAMES[item.status]}</Badge>}
        {item.special && <Badge tone="gold">Special, by {item.special_troupe_name}</Badge>}
      </span>
      <Dialog title={item.name} open={open} onClose={() => setOpen(false)}>
        <ItemDetails item={item} rules={rules} />
      </Dialog>
    </>
  );
}

/** Who holds an item, or last held it, and whose they are; a Stock NPC's name opens its own page (#1043). */
function HeldBy({ item, troupeId }: { item: EquipmentItemOut; troupeId: string }) {
  const to = item.character_npc_form === "stock" ? `/troupes/${troupeId}/npcs/${item.character_id}` : `/characters/${item.character_id}`;
  return (
    <>
      <Link to={to} className="hover:text-gold">
        {item.character_name}
      </Link>
      <span className="text-xs whitespace-nowrap text-mist">{item.character_kind === "npc" ? " (NPC)" : item.player_name ? ` (${item.player_name})` : ""}</span>
    </>
  );
}

/** When an item was given, and by whom: the sheet, or someone of this troupe or another. */
function Given({ item, troupeName }: { item: EquipmentItemOut; troupeName: string }) {
  const dates = useDates();
  return (
    <>
      {dates.date(item.given_at)}
      {item.from_sheet ? ", from the sheet" : `, by ${item.given_by_name ?? "someone"}`}
      {!item.from_sheet && item.troupe_name !== troupeName && ` of ${item.troupe_name}`}
    </>
  );
}

type Doing = "history" | "change" | "move" | "discard" | "take";

/** An item's ⋯: its history and what staff can do with it, each in a dialog, as its status allows. */
function ItemActions({ item, troupeId, troupeName, holders }: { item: EquipmentItemOut; troupeId: string; troupeName: string; holders: EquipmentHolderOut[] }) {
  const [open, setOpen] = useState<Doing | null>(null);
  const close = () => setOpen(null);
  const path = { character_id: item.character_id, item_id: item.id };
  const first = [["troupe-equipment", troupeId]];
  const give = useAction(
    ({ to, note }: { to: string; note: string }) =>
      unwrap(api.POST("/api/characters/{character_id}/equipment/{item_id}/give", { params: { path }, body: { to_character_id: to, note } })),
    first,
    { done: close },
  );
  const discard = useAction(
    (note: string) => unwrap(api.POST("/api/characters/{character_id}/equipment/{item_id}/discard", { params: { path }, body: { note } })),
    first,
    { done: close },
  );
  const restore = useAction(() =>
    unwrap(api.POST("/api/troupes/{troupe_id}/equipment/{item_id}/restore", { params: { path: { troupe_id: troupeId, item_id: item.id } } })),
  );
  return (
    <>
      <ActionMenu label={`Actions for ${rowLabel(item)}`} variant="ghost" menuClassName="w-56">
        <MenuGroup label="Look back">
          <MenuItem onSelect={() => setOpen("history")}>History</MenuItem>
        </MenuGroup>
        <MenuGroup label="Change it">
          {item.can_change && (
            <>
              <MenuItem onSelect={() => setOpen("change")}>Edit…</MenuItem>
              <MenuItem onSelect={() => setOpen("move")}>Move…</MenuItem>
              <MenuItem onSelect={() => setOpen("discard")}>Discard…</MenuItem>
              <MenuItem onSelect={() => setOpen("take")}>Take back…</MenuItem>
            </>
          )}
          {item.status === "discarded" && (
            <MenuItem disabled={restore.isPending} onSelect={() => restore.mutate(undefined)}>
              Restore to {item.character_name}
            </MenuItem>
          )}
        </MenuGroup>
      </ActionMenu>
      <ErrorText error={restore.error} />
      {/* The dialogs sit here, as nothing but cells may sit in a row (Dialog sets its own text-left). */}
      <Dialog title={`History of ${item.name}`} open={open === "history"} onClose={close}>
        <History troupeId={troupeId} item={item} />
      </Dialog>
      <Dialog title={`Edit ${item.name}`} open={open === "change"} onClose={close} wide phoneFull>
        <EquipmentEditor troupeId={troupeId} troupeName={troupeName} holders={holders} item={item} onDone={close} />
      </Dialog>
      <Dialog title={`Move ${item.name}`} open={open === "move"} onClose={close}>
        <GiveForm
          item={item}
          receivers={holders.filter((h) => h.id !== item.character_id).map((h) => ({ ...h, title: "" }))}
          give={(to, note) => give.mutateAsync({ to: to.id, note })}
          onDone={close}
        />
      </Dialog>
      <Dialog title={`Discard ${item.name}`} open={open === "discard"} onClose={close}>
        <DiscardForm item={item} discard={(note) => discard.mutateAsync(note)} onDone={close} />
      </Dialog>
      <Dialog title={`Take back ${item.name}`} open={open === "take"} onClose={close}>
        <TakeBack troupeId={troupeId} item={item} onDone={close} />
      </Dialog>
    </>
  );
}

/** What an item does, where it came from, and whether it was discarded: for reading. */
function ItemDetails({ item, rules }: { item: EquipmentItemOut; rules: EquipmentOut | undefined }) {
  const dates = useDates();
  const facts = factsText(item.facts);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>
        {kindText(rules, item)}
        {item.qualities.length > 0 && `: ${item.qualities.map(qualityText).join(", ")}`}
      </p>
      {facts && <p className="text-xs text-mist">{facts}</p>}
      {item.facts.aggravated_against.length > 0 && <p className="text-xs text-mist">Aggravated damage to {item.facts.aggravated_against.join("; ")}.</p>}
      {item.effects.length > 0 && (
        <ul aria-label={`${item.name}'s special effects`} className="flex flex-col gap-0.5">
          {item.effects.map((e) => (
            <li key={e.name}>
              <span className="text-gold">
                ★ {e.name}
              </span>
              : {e.effect}
            </li>
          ))}
        </ul>
      )}
      {item.description && <p className="whitespace-pre-line">{item.description}</p>}
      {item.staff_note && <p className="whitespace-pre-line text-xs text-mist">Staff note: {item.staff_note}</p>}
      <p className="text-xs text-mist">
        {givenText(item)}, {dates.date(item.given_at)}
      </p>
      {item.discarded && (
        <p>
          Discarded by {item.discarded.by_name ?? "someone"}, {dates.date(item.discarded.at)}
          {item.discarded.note ? `: ${item.discarded.note}` : "."}
        </p>
      )}
    </div>
  );
}

function TakeBack({ troupeId, item, onDone }: { troupeId: string; item: EquipmentItemOut; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const take = useAction(async () => {
    await unwrap(
      api.POST("/api/troupes/{troupe_id}/equipment/{item_id}/take-back", {
        params: { path: { troupe_id: troupeId, item_id: item.id } },
        body: { reason },
      }),
    );
  }, [["troupe-equipment", troupeId]], { done: onDone });
  return (
    <form
      aria-label={`Take back ${item.name}`}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        take.mutate(undefined);
      }}
    >
      <Field label="Why it is taken back" hint={`${item.character_name}'s player is told, and it goes in the character's log.`}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorText error={take.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={take.isPending || !reason.trim()}>
          Take back {item.name}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function History({ troupeId, item }: { troupeId: string; item: EquipmentItemOut }) {
  const dates = useDates();
  const detail = useQuery({
    queryKey: ["equipment-item", item.id],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/equipment/{item_id}", { params: { path: { troupe_id: troupeId, item_id: item.id } } })),
  });
  const loaded = useLoaded(detail);
  if (loaded.instead) return loaded.instead;
  return (
    <ol aria-label={`${item.name}'s history`} className="flex flex-col gap-1 border-l border-ash pl-3 text-xs">
      {loaded.data.history.map((e) => (
        <li key={e.id}>
          <span className="text-mist">
            {dates.dateTime(e.at)}
            {e.actor_name && `, ${e.actor_name}`}:
          </span>{" "}
          {e.summary}
          {e.downtime ? (
            <>
              {" ("}
              <Link to={`${cyclePath(troupeId, e.downtime.cycle_id, "responses")}#response-${e.downtime.response_id}`} className="text-gold hover:text-parchment">
                {e.reason}
              </Link>
              )
            </>
          ) : (
            e.reason && ` (${e.reason})`
          )}
        </li>
      ))}
    </ol>
  );
}

/** The troupe's own templates, to start items from; saved from the editor. */
function TroupeTemplates({ troupeId, troupeName, rules }: { troupeId: string; troupeName: string; rules: EquipmentOut | undefined }) {
  const templates = useTroupeTemplates(troupeId);
  const remove = useAction((templateId: string) =>
    unwrap(api.DELETE("/api/troupes/{troupe_id}/equipment/templates/{template_id}", { params: { path: { troupe_id: troupeId, template_id: templateId } } })),
  );
  if (!templates.data?.length) return null;
  return (
    <Card title={`${troupeName}'s templates`}>
      <p className="mb-2 text-sm text-mist">Items to start from when giving equipment, beside the book's. Save one from the editor with Save as a template.</p>
      <ErrorText error={remove.error} />
      <ul className="flex flex-col gap-1 text-sm">
        {templates.data.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t.name} <span className="text-mist">· {kindText(rules, t)}{t.qualities.length > 0 && `: ${t.qualities.map(qualityText).join(", ")}`}</span>
            </span>
            <Button variant="ghost" aria-label={`Delete the template ${t.name}`} disabled={remove.isPending} onClick={() => remove.mutate(t.id)}>
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
