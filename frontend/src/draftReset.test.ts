// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A form emptied or closed with a fixed value once it is saved (`setNote("")`) loses what was
// typed while the save was on its way (#1718, #1739, #1749). Give the setter a function that
// keeps it instead, with `kept`, `keepTyped` or `sinceSent` (draft.ts):
//   setNote((now) => sinceSent(now, note))
// Each one here was looked at and can't lose anything typed. A new one fails this test until
// it keeps what is typed, or has been looked at the same way and has its reason here.
const CHECKED: Record<string, string> = {
  "components/ResponseEditor.tsx setPurpose": "logged once: the form gives way to the entry",
  "pages/AccountEmail.tsx setAddress": "the form gives way to the change that waits",
  "pages/AccountEmail.tsx setPassword": "a password is never left in its box",
  "pages/blog/WritePage.tsx setPlacing": "changes thrown away, as they asked",
  "pages/character/BackstoryEditor.tsx setConfirm": "a question answered",
  "pages/character/Specializations.tsx setTeaching": "bought: the question closes",
  "pages/character/creation/ClanMerits.tsx setTapped": "a tick shown while it saves",
  "pages/character/creation/FromMerits.tsx setTapped": "a tick shown while it saves",
  "pages/character/creation/IdentitySelect.tsx setPicked": "a choice shown while it saves",
  "pages/character/creation/InClanPicker.tsx setTapped": "a tick shown while it saves",
  "pages/character/creation/InClanPicker.tsx setWanted": "a question answered",
  "pages/custodian/ChangeEmail.tsx setAddress": "the form gives way to the change that waits",
  "pages/custodian/ChangeEmail.tsx setReason": "the form gives way to the change that waits",
  "pages/custodian/tools/CryptTemplates.tsx setLast": "what the last upload did",
  "pages/letters/LetterPage.tsx setSealNote": "a seal is broken once: its box goes",
  "pages/letters/TroupeLetters.tsx setNoting": "which note is open; its words are kept",
  "pages/news/AgencyPortrait.tsx setStep": "a picture's crop, saved",
  "pages/settings/NotificationsPage.tsx setChosen": "a tick shown while it saves",
  "pages/settings/NotificationsPage.tsx setHere": "whether this device is on",
  "pages/settings/PasswordCard.tsx setCurrent": "a password is never left in its box",
  "pages/settings/PasswordCard.tsx setPassword": "a password is never left in its box",
  "pages/settings/TwoStepCard.tsx setAddingPassword": "a password is never left in its box",
  "pages/settings/TwoStepCard.tsx setAsking": "a question answered",
  "pages/settings/TwoStepCard.tsx setCode": "a code works once",
  "pages/settings/TwoStepCard.tsx setPassword": "a password is never left in its box",
  "pages/settings/TwoStepCard.tsx setSetup": "the app is on: its key goes",
  "pages/troupe/BondsTab.tsx setDoing": "which form is open; its words are kept",
  "pages/troupe/BoonReportsTold.tsx setChosen": "a tick shown while it saves",
  "pages/troupe/CyclePage.tsx setConfirming": "a question answered",
  "pages/troupe/FeedingTerritories.tsx setEditing": "taken off the list, as they asked",
  "pages/troupe/GoogleDriveCard.tsx setFolder": "the folder is made: left open, it would make another",
  "pages/troupe/OwnChecks.tsx setRemoving": "a question answered",
  "pages/troupe/QuestPage.tsx setClosing": "the quest is closed, once",
  "pages/troupe/QuestsTab.tsx setAnswering": "which answer is open; its words are kept",
  "pages/troupe/StoryBible.tsx setRemoving": "a question answered",
  "pages/troupe/TeacherRules.tsx setRemoving": "a question answered",
  "pages/troupe/WrittenRulesSection.tsx setDeleting": "a question answered",
};

const src = new URL(".", import.meta.url);
const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$/.test(f));

const isFixed = (value: ts.Expression | undefined): boolean =>
  !!value && (value.kind === ts.SyntaxKind.NullKeyword || (ts.isStringLiteralLike(value) && value.text === "") || ts.isArrayLiteralExpression(value) || ts.isObjectLiteralExpression(value));

/** Where a value read from React's state is set to a fixed one after a save: in an action, or what `mutate` or `then` does next. */
export function resets(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Set<string>();
  const saves = (n: ts.Node) => ts.isCallExpression(n) && /(^use\w*(Action|Mutation)|\.(mutate|then))$/.test(n.expression.getText(source));
  const visit = (n: ts.Node, saving: boolean) => {
    const inside = saving || saves(n);
    if (inside && ts.isCallExpression(n) && /^set[A-Z]\w*$/.test(n.expression.getText(source)) && isFixed(n.arguments[0])) found.add(`${file} ${n.expression.getText(source)}`);
    ts.forEachChild(n, (child) => visit(child, inside));
  };
  visit(source, false);
  return [...found];
}

describe("a form emptied once it is saved", () => {
  it("is found", () => {
    const text = 'const add = useAction(async () => { await send(note); setNote(""); }); go.mutate(1, { onSuccess: () => setPick(null) });';
    expect(resets("Form.tsx", text)).toEqual(["Form.tsx setNote", "Form.tsx setPick"]);
    expect(resets("Form.tsx", text.replace('""', "(now) => sinceSent(now, note)").replace("null", "(now) => kept(now, pick, null)"))).toEqual([]);
  });

  it("keeps what was typed while it saved, or can't lose any", () => {
    const found = files.filter((f) => /set[A-Z]\w*\((""|null|\[|\{)/.test(readFileSync(new URL(f, src), "utf8"))).flatMap((f) => resets(f, readFileSync(new URL(f, src), "utf8")));
    expect(found.sort()).toEqual(Object.keys(CHECKED).sort());
  });
});
