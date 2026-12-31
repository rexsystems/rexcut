import { useEffect, useRef } from "react";
import { useStore } from "../store";
import { DialogTitleBar } from "./TitleBar";

export interface Question {
  title: string;
  body: string;
  /** Names the action itself, such as "Delete project". */
  confirm: string;
  cancel: string;
  /** Nothing is lost by saying yes, so the button is not red. */
  safe?: boolean;
}

/** Asks before something that cannot be undone. Resolves to false when it is dismissed. */
export function confirmAction(q: Question): Promise<boolean> {
  return new Promise((resolve) => useStore.getState().set({ question: { ...q, resolve } }));
}

export function ConfirmDialog() {
  const q = useStore((s) => s.question);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!q) return;
    ref.current?.showModal();
    // The safe answer has the focus, so a stray Enter deletes nothing.
    ref.current?.querySelector<HTMLButtonElement>(".btn.ghost")?.focus();
  }, [q]);
  if (!q) return null;
  const answer = (yes: boolean) => {
    useStore.getState().set({ question: null });
    q.resolve(yes);
  };
  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog"
      role="alertdialog"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-body"
      onCancel={(e) => {
        e.preventDefault();
        answer(false);
      }}
    >
      <h2 id="confirm-title">{q.title}</h2>
      <p id="confirm-body" className="muted">
        {q.body}
      </p>
      <footer className="dialog-foot">
        <button className="btn ghost" onClick={() => answer(false)}>
          {q.cancel}
        </button>
        <button className={q.safe ? "btn primary" : "btn danger-solid"} onClick={() => answer(true)}>
          {q.confirm}
        </button>
      </footer>
      <DialogTitleBar />
    </dialog>
  );
}
