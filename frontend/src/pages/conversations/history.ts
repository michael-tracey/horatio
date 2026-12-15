/**
 * A closed conversation's history (#1466): what its page, its print view and the staff's
 * list say of it. Messages come in reading order, each thread's straight after the
 * message it started from; these put them in blocks, a thread's under its name.
 */
import type { HistoryMessageOut, HistoryOut } from "../../api/types";

/** A run of messages: the channel's own, or one thread's, with its name. */
export type Block = { thread: string | null; name: string | null; messages: HistoryMessageOut[] };

/** Messages in blocks, a new one wherever a thread starts or ends. */
export function blocks(messages: HistoryMessageOut[]): Block[] {
  const found: Block[] = [];
  for (const m of messages) {
    const last = found.at(-1);
    if (last && last.thread === m.thread) last.messages.push(m);
    else found.push({ thread: m.thread, name: m.thread_name, messages: [m] });
  }
  return found;
}

/** Who wrote a message: the character where Horatio knows it, and their name on Discord. */
export function writer(m: Pick<HistoryMessageOut, "author">): { name: string; also: string | null } {
  const { character, name } = m.author;
  if (character && character !== name) return { name: character, also: name };
  return { name: character ?? name, also: null };
}

/** A count with its noun: "1 message", "1,205 messages". */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
}

/** A history in a line: how many messages, threads and pictures it kept. */
export function keptLine(h: Pick<HistoryOut, "messages" | "threads" | "pictures">): string {
  const parts = [counted(h.messages, "message")];
  if (h.threads) parts.push(counted(h.threads, "thread"));
  if (h.pictures) parts.push(counted(h.pictures, "picture"));
  return parts.join(", ");
}

/** A size in bytes, as people read it. */
export function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** How full a server is, in words: "412 of 500 channels". */
export function fullness(s: { channels: number; limit: number }): string {
  return `${s.channels.toLocaleString("en-GB")} of ${s.limit.toLocaleString("en-GB")} channels`;
}

/** Whether a server is near its limit: nine tenths full or more. */
export function nearlyFull(s: { channels: number; limit: number }): boolean {
  return s.channels >= s.limit * 0.9;
}
