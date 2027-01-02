/** Gives the focus to the first of these page IDs that exists, unless the user is busy somewhere else by now. */
export function focusIfLost(...ids: string[]) {
  if (document.activeElement && document.activeElement !== document.body) return;
  ids
    .map((id) => document.getElementById(id))
    .find((element) => element)
    ?.focus();
}
