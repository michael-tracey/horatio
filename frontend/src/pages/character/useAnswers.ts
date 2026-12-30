import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, sentFor, unwrap } from "../../api/client";
import type { AnsweredQuestionOut, CharacterQuestionsOut } from "../../api/types";
import { useLeaveWarning, useOpener } from "../../hooks";
import { useOnline } from "../../offline/connection";

/** How long typing has to stop for before the answers are saved, as in the backstory editor. */
const AUTOSAVE_MS = 2000;

/** An answer typed here. Its edits are numbered, as the editor's are (backstoryDraft.ts). */
type Typed = {
  text: string;
  /** The number of the latest edit, and of the latest the server has taken. */
  edit: number;
  saved: number;
  /** The last edit that couldn't be saved, and why, until one is. */
  failed?: { edit: number; error: Error };
};
/** An answer as sent to the server: whose it is, the question, and the edit it goes up to. */
type Sent = { characterId: string; id: string; text: string; edit: number };

const unsaved = (t: Typed) => t.edit > t.saved;

/**
 * The player's answers to the troupe's questions, saved as the backstory editor saves its
 * draft (BackstoryEditor.tsx): when typing stops, when they switch away and as the page
 * goes, and also as they leave each box (#1669). The words typed here show over what the
 * server has, which tidies the answers it keeps.
 */
export function useAnswers(characterId: string) {
  const client = useQueryClient();
  const online = useOnline();
  const who = useOpener();
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  // The same, up to date at once: an answer picked is saved before the next render, and leaving after the last.
  const latest = useRef(typed);
  const change = (id: string, next: (t: Typed) => Typed) => {
    latest.current = { ...latest.current, [id]: next(latest.current[id] ?? { text: "", edit: 0, saved: 0 }) };
    setTyped(latest.current);
  };

  const save = useMutation({
    // One at a time, in the order typed: an older answer never lands on a newer one.
    scope: { id: `backstory-answers-${characterId}` },
    mutationFn: (s: Sent) =>
      unwrap(
        api.PUT("/api/characters/{character_id}/backstory/answers/{question_id}", {
          params: { path: { character_id: s.characterId, question_id: s.id } },
          body: { answer: s.text },
          ...sentFor(who),
        }),
      ),
    onSuccess: (kept, s) => {
      change(s.id, (t) => ({ ...t, saved: Math.max(t.saved, s.edit), failed: undefined }));
      // For when the questions are opened again.
      const queryKey = ["backstory-questions", s.characterId];
      const answered = (q: AnsweredQuestionOut) => (q.id === s.id ? { ...q, answer: kept.answer } : q);
      client.setQueryData<CharacterQuestionsOut>(queryKey, (old) => old && { ...old, sets: old.sets.map((set) => ({ ...set, questions: set.questions.map(answered) })) });
      // Questions asked for before this was saved may come without it.
      if (client.isFetching({ queryKey })) void client.invalidateQueries({ queryKey });
    },
    onError: (error, s) => change(s.id, (t) => ({ ...t, failed: { edit: s.edit, error } })),
  });

  /** The latest save of each answer: which edit, and whether the server took it. */
  const sending = useRef(new Map<string, { edit: number; taken: Promise<boolean> }>());
  /** Save an answer now, unless there is nothing new in it or it is on its way. */
  const saveNow = (id: string) => {
    const t = latest.current[id];
    if (!t || !unsaved(t) || sending.current.get(id)?.edit === t.edit) return;
    const taken = save.mutateAsync({ characterId, id, text: t.text, edit: t.edit }).then(
      () => true,
      () => {
        // It can be tried again.
        if (sending.current.get(id)?.edit === t.edit) sending.current.delete(id);
        return false;
      },
    );
    sending.current.set(id, { edit: t.edit, taken });
  };
  /** Save whatever isn't yet: whether the server now has every answer. */
  const saveAll = async () => {
    const ids = Object.keys(latest.current);
    ids.forEach(saveNow);
    return (await Promise.all(ids.map((id) => sending.current.get(id)?.taken))).every((taken) => taken !== false);
  };

  /** Save all of it to leave, with anything typed meanwhile: whether it can be left. */
  const savedToLeave = async () => {
    while (Object.values(latest.current).some(unsaved)) if (!(await saveAll())) return false;
    return true;
  };

  const all = Object.values(typed);
  const dirty = all.some(unsaved);
  const saving = save.isPending;
  // Autosave once typing stops. One that failed isn't tried again until the next edit.
  const due = Object.keys(typed).filter((id) => unsaved(typed[id]!) && typed[id]!.failed?.edit !== typed[id]!.edit);
  useEffect(() => {
    if (!due.length || saving) return;
    const timer = setTimeout(() => due.forEach(saveNow), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [typed, saving]);
  // Save at once when the player switches away (a phone's other app) or leaves the page.
  useEffect(() => {
    const away = () => document.visibilityState === "hidden" && void saveAll();
    document.addEventListener("visibilitychange", away);
    return () => {
      document.removeEventListener("visibilitychange", away);
      void saveAll();
    };
  }, []);
  // Leaving saves first, and asks when that can't be done: at once where that's known, and
  // else once the save has failed, as a lost signal may not have been noticed yet (#1740).
  const failed = all.find((t) => unsaved(t) && t.failed)?.failed;
  const stuck = dirty && (!!failed || !online);
  const beforeLeaving = async () => !stuck && (await savedToLeave());
  useLeaveWarning(dirty || saving, { inApp: true, saved: beforeLeaving });

  return {
    /** The answer as typed here, else as the server has it. */
    text: (q: AnsweredQuestionOut) => typed[q.id]?.text ?? q.answer,
    type: (id: string, text: string) => change(id, (t) => ({ ...t, text, edit: t.edit + 1 })),
    saveNow,
    saveAll,
    beforeLeaving,
    dirty,
    saving,
    error: failed?.error ?? null,
  };
}
