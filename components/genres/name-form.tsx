"use client";

import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { ErrorNotice } from "@/components/ui/notice";
import { ApiError, toApiError } from "@/lib/errors";
import { useMessages } from "@/lib/messages";
import { useTaxonomyEditor } from "@/lib/taxonomy";

const LONGEST = 120;

type Props = {
  /** One field for each label. */
  labels: string[];
  /** The name as it is now, for a rename. */
  start?: string;
  /** The words of the button. */
  action: string;
  /** Gets the trimmed names. False: not sent, because another change was running. Throws an ApiError. */
  onSave: (names: string[]) => Promise<boolean>;
  onCancel: () => void;
};

/** One or two names. Enter saves, Escape cancels. What was typed stays until it is saved. */
export function NameForm({ labels, start = "", action, onSave, onCancel }: Props) {
  const { changing } = useTaxonomyEditor();
  const { showError } = useMessages();
  const [names, setNames] = useState(() => labels.map(() => start));
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    const input = form.current!.querySelector("input")!;
    input.focus();
    input.select();
    return () => void (open.current = false);
  }, []);

  // The notice pushes the buttons down, on a phone behind the menu.
  useEffect(() => {
    if (error) form.current!.scrollIntoView({ block: "nearest" });
  }, [error]);

  function refuse(found: string[]) {
    setProblems(found);
    form.current!.querySelectorAll("input")[found.findIndex(Boolean)].focus();
  }

  /** Throws what has no place beside a field. */
  async function save() {
    // NFC, as the server does before it counts.
    const wanted = names.map((name) => name.normalize("NFC").trim());
    const found = wanted.map(problem);
    if (found.some(Boolean)) return refuse(found);
    setProblems([]);
    setSaving(true);
    try {
      if (!(await onSave(wanted)) && error) throw error;
    } catch (reason) {
      const failure = toApiError(reason);
      const refused = failure.code === "invalid_input";
      // The user left this screen meanwhile, so the message has to say what it is about.
      if (!open.current) {
        const text = `“${wanted[0]}” was not saved. ${failure.message}`;
        return showError(refused ? new ApiError("invalid_input", text) : failure);
      }
      if (!refused) throw failure;
      refuse([failure.message]);
    } finally {
      setSaving(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (changing) return;
    setError(null);
    await save().catch(setError);
  }

  function keyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || saving) return;
    event.stopPropagation();
    onCancel();
  }

  return (
    <form ref={form} noValidate onSubmit={submit} onKeyDown={keyDown} className="grid w-full min-w-0 gap-3">
      <div className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr">
        {labels.map((label, n) => (
          <Field key={label} label={label} error={problems[n]}>
            {(props) => (
              <input
                {...props}
                value={names[n]}
                readOnly={saving}
                autoComplete="off"
                onChange={(event) => {
                  setNames(names.with(n, event.target.value));
                  setProblems(labels.map((_, at) => (at !== n && problems[at]) || ""));
                }}
              />
            )}
          </Field>
        ))}
      </div>
      {error && <ErrorNotice error={error} onAction={save} onClose={() => setError(null)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={changing}>
          {saving ? "Saving…" : action}
        </Button>
        <Button variant="secondary" busy={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Counted as the database does: an emoji is one character, not two. */
function problem(name: string): string {
  const { length } = [...name];
  // Something to see: not only spaces, or characters without a width.
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) return "Type a name.";
  return length > LONGEST ? `A name has at most ${LONGEST} characters. This one has ${length}.` : "";
}
