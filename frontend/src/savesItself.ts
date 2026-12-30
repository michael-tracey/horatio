import { useState } from "react";

type Sent<K> = { edit: K; done: boolean; taken: Promise<boolean> };

/** The last save of a form that saves itself: which edit it was, and whether the server took it. */
class Saves<K> {
  private last: Sent<K> | null = null;

  /** Note that `edit` is on its way: `answer` is the server's, and fails if it wasn't taken. */
  sending(edit: K, answer: Promise<unknown>): void {
    const mine: Sent<K> = { edit, done: false, taken: Promise.resolve(false) };
    mine.taken = answer.then(
      () => (mine.done = true),
      () => {
        // It can be tried again.
        if (this.last === mine) this.last = null;
        return false;
      },
    );
    this.last = mine;
  }

  /** Whether `edit` is on its way now. */
  onItsWay(edit: K): boolean {
    return this.last?.edit === edit && !this.last.done;
  }

  /** Whether `edit` is on its way, or the server has it: for edits numbered as they are made, as words can be typed again. */
  has(edit: K): boolean {
    return this.last?.edit === edit;
  }

  /**
   * Save what isn't yet, with anything typed meanwhile: whether the form can be left.
   * `unsaved` is the edit still to save, or null; `save` sends it, unless it is on its way.
   */
  async toLeave(unsaved: () => K | null, save: () => void): Promise<boolean> {
    for (;;) {
      const edit = unsaved();
      if (edit === null) return true;
      save();
      if (!this.last || this.last.edit !== edit || !(await this.last.taken)) return false;
      if (unsaved() === edit) return true;
    }
  }
}

/**
 * For a form that saves itself as it is written in: what it has sent, so that leaving waits
 * for it, and asks if it can't be saved (#1748). Give what `toLeave` answers to
 * `useLeaveWarning` as `saved`. A form's saving only as it goes loses the last words with no signal.
 */
export function useSaves<K extends string | number>(): Saves<K> {
  return useState(() => new Saves<K>())[0];
}
