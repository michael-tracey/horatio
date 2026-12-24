import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { api, unwrap } from "../../api/client";
import type { ClaimantOut } from "../../api/types";
import { useCatalogue } from "../../catalogue";
import { CharacterPicker, type CharacterChoice } from "../../components/CharacterPicker";
import { Segmented } from "../../components/Segmented";
import { Button, Field, Input, Select } from "../../components/ui";

/*
 * Who claims a domain, and whether it is public (#1522): of the claim as it is now
 * (MapTools), and of an older border of it (#1640, PastBorders).
 */

const small = "min-h-11";

type Claimant = ClaimantOut["kind"];

export type ClaimantDraft = {
  claimant: Claimant;
  claimant_id: string | null;
  claimant_name: string;
  claimant_title: string;
  /** The sect a character's claim, or one by someone named, is for (#1628). */
  claimant_sect: string;
  public: boolean;
};

/** A claim's claimant as the fields hold it. */
export function claimantDraft({ claimant: c, public: open }: { claimant: ClaimantOut | null; public: boolean }): ClaimantDraft {
  return {
    claimant: c?.kind ?? "sect",
    claimant_id: c?.character_id ?? null,
    claimant_name: c && c.kind !== "character" && c.kind !== "unclaimed" ? c.name : "",
    claimant_title: c?.title ?? "",
    claimant_sect: c && c.kind !== "sect" ? (c.sect ?? "") : "",
    public: open,
  };
}

/** And as the API takes it: only what its kind of claimant has. */
export function claimantBody(d: ClaimantDraft): ClaimantDraft {
  return {
    claimant: d.claimant,
    claimant_id: d.claimant === "character" ? d.claimant_id : null,
    claimant_name: d.claimant === "sect" || d.claimant === "named" ? d.claimant_name : "",
    claimant_title: d.claimant === "character" ? d.claimant_title : "",
    claimant_sect: d.claimant === "character" || d.claimant === "named" ? d.claimant_sect : "",
    public: d.public,
  };
}

/** Who claims it, and whether it is proclaimed. */
export function ClaimantFields({ troupeId, draft, set }: { troupeId: string; draft: ClaimantDraft; set: (change: Partial<ClaimantDraft>) => void }) {
  return (
    <>
      <Field label="Claimed by">
        <Select className={small} value={draft.claimant} onChange={(e) => set({ claimant: e.target.value as Claimant })}>
          <option value="sect">A sect</option>
          <option value="character">A character</option>
          <option value="named">Someone named, such as an NPC group</option>
          <option value="unclaimed">No one: it's declared unclaimed</option>
        </Select>
      </Field>
      {draft.claimant === "sect" && <SectChoice troupeId={troupeId} value={draft.claimant_name} onChange={(claimant_name) => set({ claimant_name })} />}
      {draft.claimant === "named" && (
        <Field label="Who">
          <Input required maxLength={120} placeholder="The Nosferatu of the warrens" value={draft.claimant_name} onChange={(e) => set({ claimant_name: e.target.value })} />
        </Field>
      )}
      {draft.claimant === "named" && <SectChoice troupeId={troupeId} optional value={draft.claimant_sect} onChange={(claimant_sect) => set({ claimant_sect })} />}
      {draft.claimant === "character" && <ClaimantChoice troupeId={troupeId} draft={draft} set={set} />}
      <Segmented
        label="Proclaimed"
        value={draft.public}
        options={[
          { value: true, label: "Public" },
          { value: false, label: "Secret" },
        ]}
        onChange={(v) => set({ public: v })}
        className="[&>button]:min-h-11 [&>button]:px-4"
      />
    </>
  );
}

/** The sect that claims it, or (`optional`) the one a character's or someone named's claim is for, or none (#1628). */
function SectChoice({ troupeId, value, onChange, optional = false }: { troupeId: string; value: string; onChange: (sect: string) => void; optional?: boolean }) {
  const catalogue = useCatalogue("vampire", troupeId, { category: "sect" });
  const sects = (catalogue.data?.traits ?? []).filter((t) => t.category === "sect").map((t) => t.name);
  if (value && !sects.includes(value)) sects.unshift(value);
  return (
    <Field label="Sect" hint={optional ? "The map shows the claim in its colour. Whoever sees the claim sees its sect." : undefined}>
      <Select required={!optional} className={small} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{catalogue.isPending ? "Loading…" : optional ? "None said: shown in grey" : "Choose a sect"}</option>
        {sects.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function ClaimantChoice({ troupeId, draft, set }: { troupeId: string; draft: ClaimantDraft; set: (change: Partial<ClaimantDraft>) => void }) {
  const roster = useQuery({
    queryKey: ["roster", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", { params: { path: { troupe_id: troupeId } } })),
  });
  const choices: CharacterChoice[] = (roster.data ?? []).map((r) => ({ id: r.character_id, name: r.character_name, kind: r.kind, title: r.active_title ?? r.titles[0] ?? "" }));
  const titleId = useId();
  // The sheet's sect is only offered, and only to staff: it may be a secret from the players, who see the claim's (#1628).
  const sheet = roster.data?.find((r) => r.character_id === draft.claimant_id)?.sect;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <CharacterPicker
        // Anew once the roster is in, as it names who is picked only as it starts.
        key={roster.isPending ? "loading" : "loaded"}
        label="Character"
        listLabel="Characters"
        choices={choices}
        picked={draft.claimant_id}
        loading={roster.isPending}
        onPick={(c) => set({ claimant_id: c?.id ?? null, claimant_title: c?.title || draft.claimant_title, ...(c?.id === draft.claimant_id ? {} : { claimant_sect: "" }) })}
      />
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={titleId} className="text-mist">
          Claimed as
        </label>
        <Input id={titleId} maxLength={80} placeholder="Baron" value={draft.claimant_title} onChange={(e) => set({ claimant_title: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <SectChoice troupeId={troupeId} optional value={draft.claimant_sect} onChange={(claimant_sect) => set({ claimant_sect })} />
      </div>
      {sheet && sheet !== draft.claimant_sect && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-2">
          <p className="min-w-48 flex-1 text-xs text-mist">The character's sheet says {sheet}. If the players don't know that, choose the sect they're known by.</p>
          <Button type="button" variant="secondary" className={small} onClick={() => set({ claimant_sect: sheet })}>
            Use {sheet}
          </Button>
        </div>
      )}
    </div>
  );
}
