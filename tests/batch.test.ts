import { describe, expect, test } from "vitest";

import { newBatch, newRow, newState, reduce, type State } from "@/lib/batch";
import type { Book } from "@/lib/types";

const state = (current: Partial<State["current"]>, next: State["next"] = null): State => ({
  current: { ...newBatch(), ...current },
  next,
});

test("an unknown action gives the same state", () => {
  const before = newState();
  expect(reduce(before, { type: "nothing" } as never)).toBe(before);
});

test("next batch", () => {
  const [a, b, c] = [newRow(), newRow(), newRow()];
  const open = reduce(newState(), { type: "add", rows: [a] });
  expect(open.current.rows).toEqual([a]);
  for (const phase of ["scanning", "review", "saving"] as const) {
    const closed: State = { ...open, current: { ...open.current, phase } };
    const both = [b, c].reduce((now, row) => reduce(now, { type: "add", rows: [row] }), closed);
    expect(both.current).toBe(closed.current);
    expect(both.next).toMatchObject({ phase: "collecting", rows: [b, c] });
    expect(reduce(both, { type: "clear" })).toEqual({ current: both.next, next: null });
  }
});

describe("deleted genres", () => {
  const match = { id: "book", subgenre_id: "gone" } as Book;

  test("rows lose the genre and are highlighted, in both batches", () => {
    const kept = newRow({ subgenreId: "here", sorted: true });
    const lost = newRow({ subgenreId: "gone", sorted: true, check: ["title"], match, action: "add_copy" });
    const before = state({ phase: "review", rows: [kept, lost] }, { ...newBatch(), rows: [lost] });
    const after = reduce(before, { type: "genres", subgenreIds: ["here"] });
    expect(after.current.rows[0]).toBe(kept);
    const cleared = { ...lost, subgenreId: null, check: ["title", "genre"], match: null, action: null };
    expect(after.current.rows[1]).toEqual(cleared);
    expect(after.next?.rows).toEqual([cleared]);
  });

  test("nothing changes when every genre exists, or during a save", () => {
    const row = newRow({ subgenreId: "gone" });
    for (const before of [state({ rows: [newRow()] }), state({ phase: "saving", rows: [row] })]) {
      expect(reduce(before, { type: "genres", subgenreIds: ["here"] })).toBe(before);
    }
  });
});
