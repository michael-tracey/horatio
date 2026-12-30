import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { api, unwrap } from "../api/client";
import type { ArchiveActionOut, CycleArchiveOut } from "../api/types";
import { BackLink } from "../components/BackLink";
import { useDates } from "../dates";
import { printPage } from "../fonts";
import { usePreferences } from "../hooks";
import { PAPERS, pageRule } from "../paper";
import { useTitle } from "../title";
import { cycleStatus } from "./troupe/cycles";
import { characterNote, includesUnanswered, leftOutLine, paragraphs, summaryLine } from "./troupe/cycleArchive";

/**
 * A downtime cycle's archive to print, or to save as a PDF from the browser's print
 * dialog (#1430): black on white, each character's actions with their responses, those
 * still waiting marked. For the cycle's storytellers and assistant storytellers. The
 * page breaks keep a heading with what follows it and, if asked, start each character
 * on a new page. Opened from the cycle's Overview, with or without unanswered actions;
 * the box at the top changes that here too.
 */
export function CycleArchivePrintPage() {
  const { cycleId = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const paper = usePreferences().paper;
  // Kept here as well as in the address, so the box changes the moment it is ticked.
  const [include, setInclude] = useState(() => includesUnanswered(search));
  const [pagePerCharacter, setPagePerCharacter] = useState(false);
  const archive = useQuery({
    queryKey: ["cycle-archive", cycleId, include],
    queryFn: () =>
      unwrap(
        api.GET("/api/cycles/{cycle_id}/archive", {
          params: { path: { cycle_id: cycleId }, query: { include_unanswered: include } },
        }),
      ),
  });
  useTitle(archive.data ? `Print · ${archive.data.cycle} · ${archive.data.troupe}` : "Print");
  const width = { maxWidth: `${PAPERS[paper].width}in` };
  return (
    <div className="min-h-screen bg-neutral-200 py-6 pt-safe-6 text-black print:min-h-0 print:bg-white print:py-0">
      <style>{pageRule(paper, "0.6in")}</style>
      <div className="mx-auto mb-4 flex flex-wrap items-center justify-between gap-4 px-4 print:hidden" style={width}>
        <BackLink print label="Back" onClick={() => navigate(-1)} />
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={include}
              onChange={(e) => {
                setInclude(e.target.checked);
                setSearch(e.target.checked ? {} : { include_unanswered: "false" }, { replace: true });
              }}
            />
            Include unanswered actions
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={pagePerCharacter} onChange={(e) => setPagePerCharacter(e.target.checked)} />
            Each character on a new page
          </label>
          {/* The browser's own print dialog saves a PDF: nothing is made on the server. */}
          <button onClick={() => void printPage()} disabled={!archive.data} className="rounded bg-black px-4 py-1.5 text-sm text-white disabled:opacity-40">
            Print or save as PDF
          </button>
        </div>
      </div>
      <main className="mx-auto bg-white p-4 font-serif shadow sm:p-[0.6in] print:p-0 print:shadow-none" style={width}>
        {archive.isPending ? (
          <p>Loading…</p>
        ) : archive.error ? (
          <p role="alert">{archive.error.message}</p>
        ) : (
          <Archive archive={archive.data} pagePerCharacter={pagePerCharacter} />
        )}
      </main>
    </div>
  );
}

export function Archive({ archive, pagePerCharacter = false }: { archive: CycleArchiveOut; pagePerCharacter?: boolean }) {
  const dates = useDates();
  const days: [string, string | null | undefined][] = [
    ["Opened", archive.opened_at],
    ["Due", archive.closes_at],
    ["Accepted until", archive.grace_ends_at],
    ["Closed", archive.closed_at],
  ];
  return (
    <article className="flex flex-col gap-4 text-[11pt] leading-snug">
      <header className="flex flex-col gap-2 border-b border-black pb-3">
        <p className="text-xs tracking-wide uppercase">Downtime cycle archive · exported {dates.date(archive.exported_at)}</p>
        <h1 className="text-2xl font-bold">
          {archive.troupe}: {archive.cycle}
        </h1>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
          <dt className="font-semibold">Status</dt>
          <dd>{cycleStatus(archive.status)}</dd>
          {days.map(([what, at]) =>
            at ? (
              <div key={what} className="contents">
                <dt className="font-semibold">{what}</dt>
                <dd>{dates.date(at)}</dd>
              </div>
            ) : null,
          )}
          <dt className="font-semibold">Summary</dt>
          <dd>{summaryLine(archive)}</dd>
        </dl>
        {archive.left_out > 0 && (
          <p role="note" className="border-l-4 border-black pl-3 font-semibold">
            {leftOutLine(archive.left_out)}
          </p>
        )}
      </header>
      {archive.characters.map((c, i) => {
        const note = characterNote(c);
        return (
          <section key={`${c.name}-${i}`} aria-label={c.name} className={`flex flex-col gap-3 ${i > 0 && pagePerCharacter ? "print:break-before-page" : ""}`}>
            <h2 className="border-b border-neutral-400 pb-1 text-xl font-bold break-after-avoid">
              {c.name}
              {c.npc && <span className="text-sm font-normal"> (NPC)</span>}
            </h2>
            {c.late && <p className="text-sm italic">Submitted late.</p>}
            {note && <p className="text-sm italic">{note}</p>}
            {c.actions.map((a, n) => (
              <Action key={n} action={a} number={n + 1} />
            ))}
          </section>
        );
      })}
    </article>
  );
}

function Action({ action, number }: { action: ArchiveActionOut; number: number }) {
  const waiting = action.response == null;
  return (
    <div className="flex flex-col gap-1.5 pl-1">
      <h3 className="font-semibold break-after-avoid">
        {number}. {action.question}
        {action.label && action.label !== action.question && <span className="font-normal"> · {action.label}</span>}
      </h3>
      <p className="text-xs tracking-wide uppercase break-after-avoid">Action</p>
      <Text text={action.answer} empty="Nothing written." />
      {waiting ? (
        <p className="break-inside-avoid">
          <span className="mr-2 inline-block border border-black px-1.5 text-xs font-bold tracking-wide uppercase">Waiting</span>
          <span className="italic">Not answered yet.</span>
        </p>
      ) : (
        <>
          <p className="text-xs tracking-wide uppercase break-after-avoid">Response</p>
          <Text text={action.response ?? ""} empty="Written, with no words." />
        </>
      )}
    </div>
  );
}

/** Plain text as it was written: its paragraphs, and each line break kept. */
function Text({ text, empty }: { text: string; empty: string }) {
  const found = paragraphs(text);
  if (found.length === 0) return <p className="italic">{empty}</p>;
  return (
    <div className="flex flex-col gap-2 border-l border-neutral-400 pl-3">
      {found.map((p, i) => (
        <p key={i} className="whitespace-pre-line break-words">
          {p}
        </p>
      ))}
    </div>
  );
}
