"use client";

import { type ReactNode, useId } from "react";

import { Icon } from "@/components/ui/icons";

/** Put these on the `<input>`, `<select>` or `<textarea>`. */
type ControlProps = {
  id: string;
  className: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
};

type Props = {
  label: string;
  /** Keeps the label for screen readers only. */
  hideLabel?: boolean;
  hint?: string;
  /** Doubtful, in words, such as "Check the title". */
  check?: string;
  error?: string;
  className?: string;
  children: (props: ControlProps) => ReactNode;
};

/** `<Field label="Title">{(props) => <input {...props} value={…} onChange={…} />}</Field>` */
export function Field({ label, hideLabel, hint, check, error, className = "", children }: Props) {
  const id = useId();
  const notes = [
    hint && { key: "hint", text: hint, look: "text-muted" },
    check && { key: "check", text: check, look: "font-medium text-warn", icon: true },
    error && { key: "error", text: error, look: "font-medium text-danger", icon: true, role: "alert" },
  ].filter((note) => !!note);
  const border = error ? "border-danger bg-danger-bg" : check ? "border-warn bg-warn-bg" : "border-muted bg-paper";

  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "mb-1 block text-sm font-medium"}>
        {label}
      </label>
      {children({
        id,
        className: `block min-h-11 w-full min-w-0 rounded-xl border px-3 py-2 text-base ${border}`,
        "aria-describedby": notes.map((note) => `${id}-${note.key}`).join(" ") || undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {notes.map(({ key, text, look, icon, role }) => (
        <p key={key} id={`${id}-${key}`} role={role} className={`mt-1 flex items-center gap-1 text-sm ${look}`}>
          {icon && <Icon name="warning" className="size-4" />}
          <span className="min-w-0 wrap-anywhere">{text}</span>
        </p>
      ))}
    </div>
  );
}
