import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import { BackLink } from "../../components/BackLink";
import { useDates } from "../../dates";
import { printPage } from "../../fonts";
import { usePreferences } from "../../hooks";
import { PAPERS, pageRule } from "../../paper";
import { useTitle } from "../../title";
import { closingWhy } from "./conversations";
import { keptLine } from "./history";
import { HistoryMessages } from "./HistoryMessages";

/**
 * A closed conversation's history to print, or to save as a PDF from the browser's
 * print dialog (#1466), as the cycle archive's print view is: black on white, each
 * time it closed in turn, with its threads under the messages they started from. For
 * its members, those who left too, and the troupe's staff. Its parts are read one
 * after another; the button waits until every one is in.
 */
export function ConversationPrintPage() {
  const { conversationId = "" } = useParams();
  const navigate = useNavigate();
  const dates = useDates();
  const paper = usePreferences().paper;
  const path = { params: { path: { conversation_id: conversationId } } };
  const conversation = useQuery({
    queryKey: ["conversations", "one", conversationId],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}", path)),
  });
  const found = useQuery({
    queryKey: ["conversations", "history", conversationId],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}/history", path)),
  });
  const histories = found.data?.histories ?? [];
  const wanted = histories.flatMap((h) => Array.from({ length: h.parts }, (_, n) => ({ history: h.id, part: n + 1 })));
  const parts = useQueries({
    queries: wanted.map((w) => ({
      queryKey: ["conversations", "history", conversationId, w.history, w.part],
      queryFn: () =>
        unwrap(
          api.GET("/api/conversations/{conversation_id}/history/{history_id}/parts/{part}", {
            params: { path: { conversation_id: conversationId, history_id: w.history, part: w.part } },
          }),
        ),
    })),
  });
  const title = conversation.data?.title ?? "Conversation";
  useTitle(`Print · ${title}`);
  const ready = found.data !== undefined && parts.every((p) => p.data);
  const failed = found.error ?? conversation.error ?? parts.find((p) => p.error)?.error;
  const width = { maxWidth: `${PAPERS[paper].width}in` };
  return (
    <div className="min-h-screen bg-neutral-200 py-6 pt-safe-6 text-black print:min-h-0 print:bg-white print:py-0">
      <style>{pageRule(paper, "0.6in")}</style>
      <div className="mx-auto mb-4 flex flex-wrap items-center justify-between gap-4 px-4 print:hidden" style={width}>
        <BackLink print label="Back" onClick={() => navigate(-1)} />
        <button onClick={() => void printPage()} disabled={!ready} className="rounded bg-black px-4 py-1.5 text-sm text-white disabled:opacity-40">
          Print or save as PDF
        </button>
      </div>
      <main className="mx-auto bg-white p-4 font-serif shadow sm:p-[0.6in] print:p-0 print:shadow-none" style={width}>
        {failed ? (
          <p role="alert">{failed.message}</p>
        ) : !ready ? (
          <p>
            Loading{wanted.length > 1 ? ` part ${parts.filter((p) => p.data).length + 1} of ${wanted.length}` : ""}…
          </p>
        ) : (
          <article className="flex flex-col gap-4 text-[11pt] leading-snug">
            <header className="flex flex-col gap-1 border-b border-black pb-3">
              <p className="text-xs tracking-wide uppercase">
                Private conversation · {conversation.data?.troupe_name}
              </p>
              <h1 className="text-2xl font-bold">{title}</h1>
              <p className="text-sm">{conversation.data?.members.map((m) => m.name).join(", ")}</p>
            </header>
            {histories.length === 0 && <p>It has no history yet.</p>}
            {histories.map((h, i) => (
              <section key={h.id} aria-label={`Closed on ${dates.date(h.closed_at)}`} className={`flex flex-col gap-3 ${i > 0 ? "print:break-before-page" : ""}`}>
                <h2 className="border-b border-neutral-400 pb-1 text-lg font-bold break-after-avoid">
                  #{h.channel_name}, closed on {dates.date(h.closed_at)}
                </h2>
                <p className="text-sm">
                  {h.first_at && h.last_at ? `From ${dates.date(h.first_at)} to ${dates.date(h.last_at)}. ` : ""}
                  {keptLine(h)}
                  {h.reason ? `. Closed because ${closingWhy(h.reason)}.` : "."}
                </p>
                {h.summary && (
                  <p className="text-sm whitespace-pre-line">
                    {h.ended_by ?? "A member"} ended it, and summed it up: {h.summary}
                  </p>
                )}
                {parts
                  .filter((_, n) => wanted[n]?.history === h.id)
                  .map((p, n) => (
                    <HistoryMessages key={n} messages={p.data!.messages} print />
                  ))}
              </section>
            ))}
          </article>
        )}
      </main>
    </div>
  );
}
