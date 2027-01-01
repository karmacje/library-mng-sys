import type { Action, State } from "@/lib/batch";

/** What a scan does to the batch. Add each action here, with a name that starts with `scan/`. */
export type ScanAction = never;

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function scan(state: State, action: Action): State {
  return state;
}
