/**
 * What each of the troupe's letters options does, for its (i) under Settings › Between
 * characters (#1493): what turning it on or off changes, who sees it, and its default.
 *
 * Keyed by the troupe's letters settings (`LetterSettingsOut`), so a new option has to
 * add its line here: the typecheck fails until it does, and `letterInfo.test.ts` checks
 * the keys against `openapi.json`. Its (i) goes beside its control in `LettersCard`
 * (BetweenCharacters.tsx), as `info={<LetterInfo option="..." label="..." />}`, and on its
 * line of the read-only list there; `BetweenCharacters.test.tsx` checks that every option
 * here has one, editable and read-only. End each with its default.
 *
 * A new in-world touch (`LETTER_TOUCHES`) or letter award (`LETTER_AWARDS`, such as
 * hidden letters) needs only its line here: its checkbox and its read-only line take the
 * (i) from those lists' `.map`s already. Keep the words out of those lists.
 */
import type { LetterSettingsOut } from "../../api/types";

/** The numbers set with a choice (how many, how long), told in that choice's (i). */
export const LETTER_FIGURES = ["allowance_count", "delay_hours", "days_before"] as const;

/** An option staff turn on or off, or choose, each with its (i). */
export type LetterOption = Exclude<keyof LetterSettingsOut, (typeof LETTER_FIGURES)[number]>;

export const LETTER_INFO: Record<LetterOption, string> = {
  mode: "Whether players write letters as their characters, from the character page and the Play View. With approval, each waits under Game night › Letters for a storyteller to approve or refuse it. Staff read every letter, and write for any character, whatever this says. Off by default.",
  most_recipients: "The most characters one letter can go to, for players and staff alike. A letter counts once against the allowance, however many it's to. 8 by default.",
  allowance: "How many letters a player sends as each of their characters: no limit, so many each downtime cycle, or so many each week. Letters from an NPC, or written by staff on a character's behalf, never count. Staff see what each character has left under Game night › Letters, and give extra there. No limit by default.",
  delivery: "When a letter sent reaches its recipients: at once, after a delay, all together before downtimes are due, or when a storyteller delivers it. Until then it waits under Game night › Letters, where staff can hold it, stop it or send it now. At once by default.",
  languages: "On, the writer can write a letter in one of their character's languages. A recipient whose character doesn't know it sees who sent it, but not its words. Staff read it whatever the language. Off by default.",
  aliases: "On, the writer can sign a letter as one of their character's Alternate Identities, or leave it unsigned. Its recipients never learn who wrote it; staff always see the real sender. Off by default.",
  seals: "On, the writer can seal a letter and describe the seal, which its recipients see. Before it's delivered, staff can break the seal as a story event, and its recipients see it was broken. Off by default.",
  couriers: "On, the writer can send a letter by one of their character's Retainers. Before it's delivered, staff can waylay the courier, and the letter is lost or late. Off by default.",
  hidden: "On, a storyteller can award a character “May hide a letter” from its downtime response, for one letter until the next cycle opens. The character hides it away, to be delivered on a date or when staff say, and says how it's hidden. Its recipients learn nothing of it until then; staff see it under Game night › Letters. Off by default.",
  secret_writing: "On, a storyteller can award a character “May use secret writing” from its downtime response, for one letter until the next cycle opens. The letter carries a part in cipher or invisible ink beneath what anyone can read; the writer says how it's hidden and whom they gave the key to. Only those the storytellers say read it, from the letter's page: the key holders once confirmed, and anyone who found or broke it. Everyone else sees the plain letter alone. Off by default.",
  forgery: "On, a storyteller can award a character “May forge a letter” from its downtime response, for one letter until the next cycle opens. The character writes as another character of the troupe, under that character's seal, and says how it's forged. Every forgery waits for a storyteller's approval, whatever the troupe's setting, and staff always see who really wrote it. The forged character never sees it. While it's on, a character can spend a downtime action to have a letter it holds examined, and staff say what was found. Off by default.",
  burning: "With it on, a character a letter came to can burn it from the letter's page. It is gone for that character, from its letters and notifications; its sender and other recipients keep theirs and aren't told. Staff still read it, marked burned, with when and by whom. The player can't undo it. Off by default.",
  packages: "On, a character can send a letter with something enclosed: an item it holds, or a letter it was sent. It goes to one character, and what it encloses moves to them when the letter is delivered, never before. Refused or stopped, nothing moves. A letter passed on is gone from the character who sent it. Off by default.",
  package_downtime: "On, the downtime form offers “Send a package”: the player writes the letter and chooses what to enclose, and it uses one of the character's actions. Staff accept or refuse it from its response; accepted, it goes out as letters do. Off, the write-letter page offers “Enclose something” instead, and the package waits for approval as letters do. On by default.",
};
