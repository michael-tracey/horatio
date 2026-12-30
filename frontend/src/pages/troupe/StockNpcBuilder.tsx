import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { api, sentFor, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { Dialog } from "../../components/Dialog";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Loading, PageTitle, Select, Textarea } from "../../components/ui";
import { Breadcrumb } from "../../components/Breadcrumb";
import { useDraft } from "../../draft";
import { useAction, useLeaveWarning, useOpener } from "../../hooks";
import { useLoaded } from "../../loaded";
import { useSaves } from "../../savesItself";
import { EquipmentTab, useCharacterEquipment } from "../character/EquipmentTab";
import { GiveEquipment } from "../character/GiveEquipment";
import { CharacterPicture } from "../character/Picture";
import { TitlesCard } from "../character/StatusTitlesTab";
import { ConditionsCard } from "../../components/Conditions";
import { type NpcKind, amountText, groupedKinds, kindPages, resourceText } from "./npcKinds";
import { NpcAssignmentsCard } from "./NpcAssignments";
import { npcCrumbs } from "./roster";
import { NpcNumbersCard } from "./NpcNumbers";
import { besideBook, hasOwn } from "./npcNumbers";
import { useStaffing } from "./StaffActions";
import { allowedPowers, attacksText, ELDER, expandPower, GROUP_MAX, INFERNAL_INVESTMENT, SIZES } from "./stockNpcs";
import { useCatalogue } from "../../catalogue";

type StockNpc = components["schemas"]["StockNpcOut"];
type Specialization = components["schemas"]["Specialization"];

/**
 * A Stock NPC's builder (MET: VTM pp. 489–490): name, kind, rating, specializations,
 * notes and picture, with the book's stat block as the server works it out. Every
 * change is saved as it is made, so the stat block is always the saved NPC's. It
 * can stand for a group of identical ones (#1056), played on one card. It sits under the
 * NPCs, and its trail leads back there (#1342, #1516).
 */
export function StockNpcBuilder({ troupeId, troupeName }: { troupeId: string; troupeName: string }) {
  const { characterId = "" } = useParams();
  const queryClient = useQueryClient();
  const path = { params: { path: { character_id: characterId } } };
  const character = useQuery({ queryKey: ["character", characterId], queryFn: () => unwrap(api.GET("/api/characters/{character_id}", path)) });
  const stock = useQuery({ queryKey: ["stock-npc", characterId], queryFn: () => unwrap(api.GET("/api/characters/{character_id}/npc/stock", path)) });
  // As the troupe plays them: Volume 2's hunters, and Epic ratings (#1382).
  const kinds = useQuery({
    queryKey: ["npc-kinds", troupeId],
    queryFn: () => unwrap(api.GET("/api/npc-kinds", { params: { query: { troupe_id: troupeId } } })),
    staleTime: Infinity,
  });
  const catalogue = useCatalogue("vampire", troupeId);
  const back = <Breadcrumb crumbs={npcCrumbs(troupeId, troupeName)} />;
  const c = useLoaded(character);
  const s = useLoaded(stock);
  const k = useLoaded(kinds);
  const book = useLoaded(catalogue);
  if (character.isPending || stock.isPending || kinds.isPending || catalogue.isPending) return <Loading />;
  if (c.instead || s.instead || k.instead || book.instead) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        {c.instead ?? s.instead ?? k.instead ?? book.instead}
      </div>
    );
  }
  const names = (category: string) => book.data.traits.filter((t) => t.category === category).map((t) => t.name);
  const refresh = async () => {
    await Promise.all(["stock-npc", "character", "npcs"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  };
  return (
    <div className="flex flex-col gap-4">
      {back}
      <StockAssignments troupeId={troupeId} npcId={c.data.id} npcName={c.data.name} active={c.data.status === "active"} />
      <Builder
        key={s.data.character_id}
        stock={s.data}
        character={c.data}
        kinds={k.data}
        skills={names("skills")}
        disciplines={names("disciplines")}
        sects={names("sect")}
        path={path}
        refresh={refresh}
      />
    </div>
  );
}

/** Who the Stock NPC is assigned to, and Assign… (#1341). */
function StockAssignments({ troupeId, npcId, npcName, active }: { troupeId: string; npcId: string; npcName: string; active: boolean }) {
  const staffing = useStaffing(troupeId);
  return <NpcAssignmentsCard troupeId={troupeId} npcId={npcId} npcName={npcName} canAssign={active && staffing.running && !staffing.archived} />;
}

function Builder({
  stock,
  character,
  kinds,
  skills,
  disciplines,
  sects,
  path,
  refresh,
}: {
  stock: StockNpc;
  character: components["schemas"]["CharacterOut"];
  kinds: NpcKind[];
  skills: string[];
  disciplines: string[];
  sects: string[];
  path: { params: { path: { character_id: string } } };
  refresh: () => Promise<void>;
}) {
  const kind = stock.kind;
  const [name, setName] = useState(character.name);
  const [notes, setNotes, settleNotes, heldNotes] = useDraft(stock.notes);
  const [pick, setPick] = useState("");
  const who = useOpener();

  // Each change goes to the server with the rest as it is saved.
  const put = (changes: Partial<{ npc_kind: string; rating: number; count: number; specializations: Specialization[]; notes: string; size: StockSize }>) =>
    unwrap(
      api.PUT("/api/characters/{character_id}/npc/stock", {
        ...path,
        body: {
          npc_kind: stock.npc_kind,
          custom_kind: stock.custom_kind,
          rating: stock.rating,
          specializations: stock.specializations,
          notes: stock.notes,
          ...changes,
        },
        ...sentFor(who),
      }),
    );
  const save = useAction(async (changes: Parameters<typeof put>[0] | Promise<unknown>) => {
    await (changes instanceof Promise ? changes : put(changes));
    await refresh();
  });
  // Its sect, the one trait it holds, as a sheeted NPC's is chosen: its titles need it (#1243).
  const sect = useAction(async (name: string) => {
    await unwrap(api.PUT("/api/characters/{character_id}/npc/ratings", { ...path, body: { category: "sect", name, detail: "", rating: null } }));
    await refresh();
  });
  const rename = useAction(async () => {
    await unwrap(api.PATCH("/api/characters/{character_id}", { ...path, body: { name } }));
    await refresh();
  });
  // Saved as the box is left. What was sent counts as held from then, so that notes put back meanwhile save too.
  const saves = useSaves<string>();
  const saveNotes = () => {
    if (notes === heldNotes) return;
    settleNotes(notes);
    const answer = put({ notes });
    saves.sending(notes, answer);
    answer.catch(() => settleNotes(stock.notes));
    save.mutate(answer);
  };
  // Leaving with the cursor still in the box saves them first, and asks when that can't be done (#1748).
  const latest = useRef({ notes, held: stock.notes, saveNotes });
  useEffect(() => {
    latest.current = { notes, held: stock.notes, saveNotes };
  });
  const beforeLeaving = () => saves.toLeave(() => (latest.current.notes === latest.current.held ? null : latest.current.notes), () => latest.current.saveNotes());
  useLeaveWarning(notes !== stock.notes, { inApp: true, saved: beforeLeaving });
  const allowed = allowedPowers(kind, disciplines);
  const others = disciplines.filter((d) => !allowed.includes(d));
  const add = () => {
    if (!pick) return;
    const [type, ...rest] = pick.split(":");
    save.mutate({ specializations: [...stock.specializations, { type: type as Specialization["type"], name: rest.join(":") }] });
    setPick("");
  };
  const choosable = kinds.filter((k) => !k.custom || stock.npc_kind === k.key);

  return (
    <>
      <PageTitle subtitle={`Stock NPC · ${kind.name} · ${kindPages(kind)}`}>{character.name}</PageTitle>
      <div className="grid gap-6 md:grid-cols-[3fr_2fr]">
        <div className="flex flex-col gap-6">
          <Card title="Stock NPC">
            <div className="flex flex-col gap-3">
              <div className="flex items-start gap-4">
                <CharacterPicture character={character} />
                <form
                  className="flex flex-1 items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename.mutate(undefined);
                  }}
                >
                  <div className="flex-1">
                    <Field label="Name">
                      <Input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
                    </Field>
                  </div>
                  <Button type="submit" variant="secondary" disabled={rename.isPending || !name.trim() || name.trim() === character.name}>
                    Rename
                  </Button>
                </form>
              </div>
              <ErrorText error={rename.error} />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Field label="Kind">
                  <Select value={stock.npc_kind} disabled={save.isPending} onChange={(e) => save.mutate({ npc_kind: e.target.value })}>
                    {groupedKinds(choosable).map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.kinds.map((k) => (
                          <option key={k.key} value={k.key}>
                            {k.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </Select>
                </Field>
                <Field label="Rating" hint={kind.rating_min === kind.rating_max ? `Always ${kind.rating_max}` : `1 to ${kind.rating_max}`}>
                  <Select value={stock.rating} disabled={save.isPending} onChange={(e) => save.mutate({ rating: Number(e.target.value) })}>
                    {ratings(kind, stock.rating).map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="How many" hint="More than 1: a group on one card, a health track each.">
                  <Select value={stock.count} disabled={save.isPending} onChange={(e) => save.mutate({ count: Number(e.target.value) })}>
                    {Array.from({ length: GROUP_MAX }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Size" hint="A giant monster takes more Physical attacks a round (Issue 1 p. 113).">
                  <Select value={stock.stats.size?.key ?? ""} disabled={save.isPending} onChange={(e) => save.mutate({ size: e.target.value as StockSize })}>
                    <option value="">Human-sized (2 attacks a round)</option>
                    {SIZES.map((z) => (
                      <option key={z.key} value={z.key}>
                        {z.name}: {z.like} ({z.attacks === null ? "any number" : z.attacks})
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Sect" hint="A sect's titles go only to its own.">
                  <Select value={stock.sect ?? ""} disabled={sect.isPending} onChange={(e) => sect.mutate(e.target.value)}>
                    <option value="" disabled>
                      No sect
                    </option>
                    {sects.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <ErrorText error={save.error ?? sect.error} />
            </div>
          </Card>
          <Card title={`Specialisations (${stock.specializations.length} of ${stock.rating})`}>
            <div className="flex flex-col gap-3">
              {stock.specializations.length ? (
                <ul className="divide-y divide-ash">
                  {stock.specializations.map((s) => (
                    <li key={`${s.type}:${s.name}`} aria-label={s.name} className="flex items-center gap-3 py-1.5">
                      <span className="flex-1">{s.name}</span>
                      <Badge>{s.type === "skill" ? "Skill" : "Power"}</Badge>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Remove ${s.name}`}
                        disabled={save.isPending}
                        onClick={() => save.mutate({ specializations: stock.specializations.filter((x) => x !== s) })}
                      >
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>None yet. It can have as many as its rating.</Empty>
              )}
              <form
                className="flex items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  add();
                }}
              >
                <div className="flex-1">
                  <Field
                    label="Add a specialisation"
                    hint={
                      (kind.specialization_label ? `${kind.specialization_label}: a skill, or one of the kind's list.` : "A skill, or a power from the kind's list.") +
                      (kind.paths_max ? ` ${kind.paths_max} from the list at most.` : "")
                    }
                  >
                    <Select value={pick} onChange={(e) => setPick(e.target.value)}>
                      <option value="">Choose…</option>
                      <optgroup label="Skills">
                        {skills.map((n) => (
                          <option key={n} value={`skill:${n}`}>
                            {n}
                          </option>
                        ))}
                      </optgroup>
                      {allowed.length > 0 && (
                        <optgroup label={`${kind.name} list`}>
                          {allowed.map((n) => (
                            <option key={n} value={`power:${n}`}>
                              {n}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {kind.elder && (
                        <optgroup label="Epic (Issue 1 p. 113)">
                          <option value={`power:${ELDER}`}>{ELDER}: 3 to 5 more rating, and its disciplines' elder powers</option>
                        </optgroup>
                      )}
                      <optgroup label="Infernal (V20 LARP SRD)">
                        <option value={`power:${INFERNAL_INVESTMENT}`}>{INFERNAL_INVESTMENT}: every Dark Thaumaturgy ritual</option>
                      </optgroup>
                      <optgroup label="Other disciplines (not on the list)">
                        {others.map((n) => (
                          <option key={n} value={`power:${n}`}>
                            {n}
                          </option>
                        ))}
                      </optgroup>
                    </Select>
                  </Field>
                </div>
                <Button type="submit" disabled={!pick || save.isPending}>
                  Add
                </Button>
              </form>
            </div>
          </Card>
          <NpcNumbersCard characterId={character.id} source="book" members={stock.count} />
          <StockEquipment character={character} stock={stock} refresh={refresh} />
          <Card title="Notes">
            <Textarea aria-label="Notes" rows={4} maxLength={10000} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} />
          </Card>
        </div>
        <div className="flex flex-col gap-6">
          <StatBlock stock={stock} />
          <TitlesCard character={character} />
          <ConditionsCard characterId={character.id} name={character.name} />
          <RulesCard kind={kind} />
          {stock.count > 1 ? (
            <Card title="Full sheet">
              <p className="text-sm text-mist">A group can't become one sheet. Set How many to 1 first to give it a full Vampire-rules sheet.</p>
            </Card>
          ) : (
            <MakeSheeted stock={stock} character={character} path={path} refresh={refresh} />
          )}
        </div>
      </div>
    </>
  );
}

/**
 * What it carries (#1043): given, passed to another character and discarded as any
 * character's items are, from the character page's Equipment tab; changed and taken
 * back from the troupe's. The book has no rule for a Stock NPC's items: its sample
 * Stock NPCs list their equipment beside a test pool that is still rating × 2
 * (Vol. 2 pp. 319–325), so items leave the stat block alone and each says what it does.
 * A group's items are the group's, or one member's, as staff choose (#1056).
 */
function StockEquipment({ character, stock, refresh }: { character: components["schemas"]["CharacterOut"]; stock: StockNpc; refresh: () => Promise<void> }) {
  return (
    <Card title="Equipment" actions={character.status === "active" && <GiveEquipment character={character} />}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-mist">Items don't change its test pool: each says what it does, to add when it's used.</p>
        {stock.count > 1 && <WhoCarries stock={stock} refresh={refresh} />}
        <EquipmentTab character={character} inCard />
      </div>
    </Card>
  );
}

/** Which member of a group carries each item, or the whole group (#1056), chosen and saved item by item. */
function WhoCarries({ stock, refresh }: { stock: StockNpc; refresh: () => Promise<void> }) {
  const held = useCharacterEquipment(stock.character_id);
  const carry = useAction(async ({ item, member }: { item: string; member: number | null }) => {
    await unwrap(
      api.PUT("/api/characters/{character_id}/npc/stock/items/{item_id}", {
        params: { path: { character_id: stock.character_id, item_id: item } },
        body: { member },
      }),
    );
    await refresh();
  });
  const items = held.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section aria-label="Who carries what" className="flex flex-col gap-2 rounded-md border border-ash p-3">
      <h3 className="text-sm text-gold">Who carries what</h3>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">{item.name}</span>
            <Select
              aria-label={`Who carries ${item.name}`}
              className="w-auto"
              value={stock.item_members[item.id] ?? ""}
              disabled={carry.isPending}
              onChange={(e) => carry.mutate({ item: item.id, member: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">The whole group</option>
              {Array.from({ length: stock.count }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {stock.numbers.members[n] ?? `Member ${n}`}
                </option>
              ))}
            </Select>
          </li>
        ))}
      </ul>
      <ErrorText error={carry.error ?? held.error} />
    </section>
  );
}

/**
 * "Make this a full sheet…", with its confirmation. The rule it follows is written
 * out here, and in the PR, because it cannot be undone.
 */
function MakeSheeted({
  stock,
  character,
  path,
  refresh,
}: {
  stock: StockNpc;
  character: components["schemas"]["CharacterOut"];
  path: { params: { path: { character_id: string } } };
  refresh: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const convert = useAction(async () => {
    await unwrap(api.POST("/api/characters/{character_id}/npc/sheeted", path));
    await refresh();
    // This page stays until the sheet's has loaded: not with the question still up.
    setOpen(false);
    navigate(`/characters/${character.id}`);
  });
  const s = stock.stats;
  const attribute = Math.min(s.pool, 10);
  const fate = stock.kind.panels.morality ? "" : ` It has no Humanity, Beast traits or Generation, as a ${stock.kind.name.toLowerCase()} has none.`;
  return (
    <Card title="Full sheet">
      <p className="mb-3 text-sm text-mist">Give this NPC a full Vampire-rules sheet, to play like any other NPC. It cannot be turned back.</p>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Make this a full sheet…
      </Button>
      <Dialog title={`Make ${character.name} a full sheet?`} open={open} onClose={() => setOpen(false)}>
        <div className="flex flex-col gap-3 p-4 text-sm">
          <p>
            {character.name} keeps its name, kind, picture and notes (the notes go in the log). Its sheet starts from the Stock data like this:
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              Physical, Social and Mental are each its test pool, rating × 2: {attribute}
              {s.pool > 10 && " (the most an attribute can be)"}.
            </li>
            <li>Each skill specialization becomes that skill at its rating, {Math.min(s.rating, 5)} (5 at most).</li>
            <li>Each discipline specialization becomes that discipline at its rating (5 at most).</li>
            {hasOwn(stock.numbers) && <li>The numbers you set on it stay, its health levels shared out over Healthy, Injured and Incapacitated.</li>}
            <li>Powers the Vampire rules have no trait for stay on the {stock.kind.name} rules card.</li>
          </ul>
          <p className="text-mist">It becomes a sheeted NPC with the {stock.kind.name} rules card, and uses {stock.kind.resource.name} in place of Blood.{fate}</p>
          <ErrorText error={convert.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={convert.isPending} onClick={() => convert.mutate(undefined)}>
              Make a full sheet
            </Button>
          </div>
        </div>
      </Dialog>
    </Card>
  );
}

/** The block the book prints (pp. 490–505), as the server works it out. */
export function StatBlock({ stock }: { stock: StockNpc }) {
  const s = stock.stats;
  // None on a Play View kept on a phone from before staff could set them (#1691).
  const own: StockNpc["numbers"] | undefined = stock.numbers;
  return (
    <Card title="Stat block">
      <ul className="flex flex-col gap-1.5 text-sm" aria-label="Stat block">
        <li>
          Test pool {s.pool} in most challenges
        </li>
        {s.skill_pools.map((p) => (
          <li key={p.name}>
            {p.name} {p.pool}
          </li>
        ))}
        {s.powers.map((p) => (
          <li key={p.name}>{expandPower(p.name, p.dots)}</li>
        ))}
        {s.built_in.map((p) => (
          <li key={p.name}>
            {p.name}
            {p.dots !== null && ` ${p.dots === "rating" ? s.rating : p.dots}`}
            {p.note && <span className="text-mist"> ({p.note})</span>}
          </li>
        ))}
        <li>
          {resourceText(s.resource)}
          {own && (besideBook(own.resource_size) || besideBook(own.resource_per_turn)) ? ` (${resourceText({ ...s.resource, size: own.resource_size.book, per_turn: own.resource_per_turn.book })} by the book)` : ""}
        </li>
        {s.pools.map((p) => (
          <li key={p.key}>
            {p.name} {p.most}
            {p.regains && `, back ${p.regains}`}
          </li>
        ))}
        <li>
          {s.health} health{besideBook(own?.health[0])}
        </li>
        {(own?.tracks ?? []).map((t) => (
          <li key={t.id}>
            {t.name} {t.boxes}
          </li>
        ))}
        {own?.heals && <li>Heals: {own.heals}</li>}
        {own?.resists && <li>Resists: {own.resists}</li>}
        {s.willpower > 0 ? (
          <li>
            Willpower {s.willpower}
            {besideBook(own?.willpower)}, to retest with{(own?.willpower.book ?? 1) > 0 && " (Epic, Vol. 2 p. 315)"}
          </li>
        ) : <li className="text-mist">No Willpower: no retests unless it overbids</li>}
        <li className={s.size ? "" : "text-mist"}>
          {s.size && `${s.size.name}, the size of ${s.size.like}: `}
          {attacksText(s.attacks)}
        </li>
      </ul>
    </Card>
  );
}

type StockSize = "" | "alpha" | "beta" | "delta" | "omega";

/** The ratings its kind has here, and the one it has now if that is past them (a troupe that stopped playing Epic Stock NPCs). */
function ratings(kind: NpcKind, now: number): number[] {
  const from = kind.rating_min ?? 1;
  const found = Array.from({ length: kind.rating_max - from + 1 }, (_, i) => i + from);
  return found.includes(now) ? found : [...found, now].sort((a, b) => a - b);
}

/** The kind's rules, short, with where the book has them. */
export function RulesCard({ kind }: { kind: NpcKind }) {
  return (
    <Card title={`${kind.name} rules card`}>
      <p className="mb-2 text-xs text-mist">{kindPages(kind)} · Stock NPCs, pp. 489–490</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {kind.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
        {kind.numina.map((n) => (
          <li key={n.name}>
            {n.name} (p. {n.page}): {n.levels.join("; ")}
          </li>
        ))}
        {kind.powers.map((p) => (
          <li key={p.name}>
            {p.name}
            {p.note && `: ${p.note}`}
          </li>
        ))}
        {(kind.pools ?? []).map((p) => (
          <li key={p.name}>
            {p.name}: {amountText(p.most)}
            {p.from_rating ? ` from rating ${p.from_rating}` : ""}
            {p.needs.length > 0 && `, with ${p.needs.length === 1 ? p.needs[0] : "one of its list"}`}
            {p.note && `. ${p.note}`}
            {p.page && ` (p. ${p.page})`}
          </li>
        ))}
      </ul>
    </Card>
  );
}
