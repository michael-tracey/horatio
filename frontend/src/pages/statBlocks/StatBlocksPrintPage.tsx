import { useQuery } from "@tanstack/react-query";
import type { CSSProperties, ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import { useClanName } from "../../components/ClanNames";
import { usePreferences } from "../../hooks";
import { useLoaded } from "../../loaded";
import { PAPERS } from "../../paper";
import { useTitle } from "../../title";
import { PrintShell } from "../PrintPage";
import { blockOf, encounterOf, kindOf, shownLines, type Block, type Encounter } from "./blocks";
import { useEncounterSheet } from "./EncounterSheetPage";
import { LineWords } from "./Words";

/** The paper, black on white, two blocks across and as many down as fit. */
function Paper({ children }: { children: ReactNode }) {
  const paper = usePreferences().paper;
  return (
    <article
      className="mx-auto flex w-(--paper) flex-col gap-3 bg-white p-[0.45in] text-[10px] leading-[1.45] shadow print:w-auto print:px-px print:py-0 print:shadow-none"
      style={{ "--paper": `${PAPERS[paper].width}in` } as CSSProperties}
    >
      {children}
    </article>
  );
}

/** The loader, or why the sheet didn't load, on the site's own ground. */
function Instead({ children }: { children: ReactNode }) {
  return <main className="min-h-screen bg-night p-8 text-parchment">{children}</main>;
}

function PrintedBlocks({ blocks, notes }: { blocks: Block[]; notes: boolean }) {
  return (
    <div className="columns-2 gap-3">
      {blocks.map((b) => (
        <section key={b.id} aria-label={b.name} className="mb-3 break-inside-avoid border border-black p-2">
          <h2 className="mb-0.5 font-serif text-[13px] font-bold">
            {b.name} {kindOf(b) && <span className="text-[10px] font-normal">({kindOf(b)})</span>}
          </h2>
          {shownLines(b, notes).map((l) => (
            <p key={l.key} className="break-words">
              <LineWords line={l} print />
            </p>
          ))}
        </section>
      ))}
    </div>
  );
}

const TH = "border border-black px-1.5 py-0.5 text-left font-bold";
const TD = "border border-black px-1.5 py-0.5 align-top";

function PrintedTurns({ turns }: { turns: Encounter["turns"] }) {
  return (
    <table className="w-full border-collapse" aria-label="Turn order">
      <thead>
        <tr>
          <th className={TH}>Turn order</th>
          <th className={TH}>Initiative</th>
          <th className={TH}>With Celerity</th>
          <th className={TH}>Best attack and Dodge</th>
        </tr>
      </thead>
      <tbody>
        {turns.map((t, i) => (
          <tr key={t.id} className="break-inside-avoid">
            <td className={TD}>
              {i + 1}. <b>{t.name}</b>
            </td>
            <td className={TD}>{t.initiative}</td>
            <td className={TD}>{t.celerity && `${t.celerity.initiative}, ${t.celerity.rounds} Celerity round${t.celerity.rounds === 1 ? "" : "s"}`}</td>
            <td className={TD}>{t.line.text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A scene's encounter sheet, printed (#1692); staff's notes on the NPCs with `?notes=1`. */
export function EncounterSheetPrintPage() {
  const { troupeId = "", sceneId = "" } = useParams();
  const [params] = useSearchParams();
  const named = useClanName();
  const loaded = useLoaded(useEncounterSheet(troupeId, sceneId));
  useTitle(loaded.data ? `Print · ${loaded.data.scene_name}` : "Print");
  if (loaded.instead) return <Instead>{loaded.instead}</Instead>;
  const shown = encounterOf(loaded.data, named);
  return (
    <PrintShell back={{ label: "Encounter sheet", to: `/play/troupes/${troupeId}/scenes/${sceneId}/encounter-sheet` }}>
      <Paper>
        <h1 className="border-b-2 border-black font-serif text-xl font-bold">{shown.name}</h1>
        {shown.tactics && (
          <p className="whitespace-pre-wrap">
            <b>Tactics:</b> {shown.tactics}
          </p>
        )}
        {shown.turns.length > 0 && <PrintedTurns turns={shown.turns} />}
        <PrintedBlocks blocks={shown.blocks} notes={params.has("notes")} />
      </Paper>
    </PrintShell>
  );
}

/** The stat blocks of the troupe's NPCs in `?characters=`, in that order, printed from the Roster or an NPC's page. */
export function StatBlocksPrintPage() {
  const { troupeId = "" } = useParams();
  const [params] = useSearchParams();
  const named = useClanName();
  const ids = params.get("characters")?.split(",").filter(Boolean) ?? [];
  const blocks = useQuery({
    queryKey: ["stat-blocks", troupeId, ids.join(",")],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/stat-blocks", { params: { path: { troupe_id: troupeId }, query: { characters: ids } } })),
  });
  const loaded = useLoaded(blocks);
  useTitle("Print · Stat blocks");
  if (loaded.instead) return <Instead>{loaded.instead}</Instead>;
  return (
    <PrintShell back={{ label: "Characters", to: `/troupes/${troupeId}/roster` }}>
      <Paper>
        <PrintedBlocks blocks={loaded.data.map((b) => blockOf(b, named))} notes={params.has("notes")} />
      </Paper>
    </PrintShell>
  );
}
