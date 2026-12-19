import type { HistoryMessageOut } from "../../api/types";
import { Markdown } from "../../components/Markdown";
import { useDates } from "../../dates";
import { blocks, writer } from "./history";

/**
 * A history's messages as they were written (#1466): who (as their character, where
 * Horatio knows it), when, whether pinned or edited, the words, pictures and other
 * files, and reactions as counts; each thread's under its name, after the message it
 * started from. One written in Horatio (#1510) is Markdown, and one the troupe's staff hid
 * says so. `print` draws it black on white for the print view.
 */
export function HistoryMessages({ messages, print = false, marked }: { messages: HistoryMessageOut[]; print?: boolean; marked?: string | null }) {
  return (
    <div className="flex flex-col gap-3">
      {blocks(messages).map((b) =>
        b.thread ? (
          <section key={`${b.thread}-${b.messages[0]?.id}`} aria-label={`Thread: ${b.name ?? "thread"}`} className={`ml-3 flex flex-col gap-3 border-l-2 pl-3 ${print ? "border-neutral-400" : "border-ash"}`}>
            <h4 className={`text-xs tracking-wide uppercase ${print ? "" : "text-mist"}`}>Thread: {b.name}</h4>
            {b.messages.map((m) => (
              <Message key={m.id} message={m} print={print} marked={marked === m.id} />
            ))}
          </section>
        ) : (
          b.messages.map((m) => <Message key={m.id} message={m} print={print} marked={marked === m.id} />)
        ),
      )}
    </div>
  );
}

function Message({ message: m, print, marked }: { message: HistoryMessageOut; print: boolean; marked: boolean }) {
  const dates = useDates();
  const who = writer(m);
  const quiet = print ? "text-neutral-600" : "text-mist";
  return (
    <article id={`message-${m.id}`} aria-label={`${who.name}, ${dates.dateTime(m.at)}`} className={`flex flex-col gap-1 break-inside-avoid ${marked ? "rounded-md bg-gold/10 p-2" : ""}`}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className={`font-semibold ${print ? "" : "text-parchment"}`}>{who.name}</span>
        {who.also && <span className={`text-xs ${quiet}`}>{who.also}</span>}
        <span className={`text-xs ${quiet}`}>{dates.dateTime(m.at)}</span>
        {m.pinned && <span className="rounded border px-1 text-xs">Pinned</span>}
        {m.edited && <span className={`text-xs ${quiet}`}>(edited)</span>}
        {m.hidden && <span className="rounded border px-1 text-xs">Hidden</span>}
      </p>
      {m.hidden && !m.text && m.files.length === 0 && <p className={`text-sm italic ${quiet}`}>The troupe's staff hid this message.</p>}
      {m.text && (m.markdown ? <Markdown text={m.text} /> : <p className="text-sm break-words whitespace-pre-wrap">{m.text}</p>)}
      {m.files.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {m.files.map((f, n) =>
            f.picture ? (
              <li key={n}>
                <img src={f.picture} alt={f.name} loading="lazy" width={f.width ?? undefined} height={f.height ?? undefined} className="h-auto max-h-96 max-w-full rounded" />
              </li>
            ) : (
              <li key={n} className={quiet}>
                File: {f.name}
              </li>
            ),
          )}
        </ul>
      )}
      {m.reactions.length > 0 && (
        <p className={`flex flex-wrap gap-2 text-xs ${quiet}`} aria-label="Reactions">
          {m.reactions.map((r, n) => (
            <span key={n} className="rounded border px-1">
              {r.emoji} {r.count}
            </span>
          ))}
        </p>
      )}
    </article>
  );
}
