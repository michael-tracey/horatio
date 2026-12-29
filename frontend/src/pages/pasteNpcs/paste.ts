import { blocksIn, NPCS_MAX, PASTE_MAX, readBlock, tidyLines, type Book, type Reading } from "./reader";
import { readSheet, Traits } from "./sheetReader";

/** Everything in what was pasted (#1693): each stat block, read as a Stock or a sheeted NPC, and what is part of none. */
export function readPaste(text: string, book: Book): Reading {
  if (text.length > PASTE_MAX) return { npcs: [], leftOut: [], refused: `That's ${text.length.toLocaleString("en-GB")} letters: paste ${PASTE_MAX.toLocaleString("en-GB")} at most at once.` };
  const { blocks, leftOut } = blocksIn(tidyLines(text), book);
  if (blocks.length > NPCS_MAX) return { npcs: [], leftOut: [], refused: `That's ${blocks.length} stat blocks: paste ${NPCS_MAX} at most at once.` };
  const traits = new Traits(book);
  const npcs = blocks.map((b, i) => {
    const npc = readBlock(b, i + 1, book);
    return npc.sheeted ? readSheet(npc, b, traits) : npc;
  });
  return { npcs, leftOut, refused: null };
}
