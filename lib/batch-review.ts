import type { Action, State } from "@/lib/batch";

/** What the review table does to the batch. Add each action here, with a name that starts with `review/`. */
export type ReviewAction = never;

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function review(state: State, action: Action): State {
  return state;
}
