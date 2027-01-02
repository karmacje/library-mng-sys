import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { keepImport, readImport } from "@/lib/drafts";
import {
  allFixes,
  authorsOf,
  becomes,
  before,
  callFine,
  type Case,
  change,
  decision,
  fieldsOf,
  fileWords,
  isOpen,
  type Issue,
  type IssueRow,
  keepRow,
  leaveOut,
  look,
  NO_WORK,
  readEdit,
  readSeries,
  restWords,
  settle,
  suggest,
  suggestionFor,
  toCases,
  toList,
  undo,
  undoRow,
  was,
  type Work,
} from "@/lib/import-check";

const row = (number: number, more: Partial<IssueRow> = {}): IssueRow => ({
  block: 0,
  row: number,
  title: "Paper Lantern",
  author: "Ann Reed",
  publisher: "",
  copies: 1,
  ...more,
});
const one = (issue: Issue): Case => toCases([issue], [])[0];
const isDone = (item: Case, work: Work) => look([item], work).done.has(item.id);

const capitals = one({ kind: "capitals", rows: [row(3, { title: "NIGHT FERRY", fix: { title: "Night Ferry" } })] });
const author = one({ kind: "author", rows: [row(3, { title: "NIGHT FERRY", author: "" })] });
const pair = one({ kind: "repeated", rows: [row(3), row(8)] });

describe("one fix for each row", () => {
  test("what several cases say about a row is merged, and each can be taken back alone", () => {
    let work = suggest(NO_WORK, [capitals], new Set());
    work = change(work, author, null, { "0:3": { author: "Bo Lind" } });
    expect(toList(allFixes(work))).toEqual([{ block: 0, row: 3, title: "Night Ferry", author: "Bo Lind" }]);
    expect(allFixes(undo(work, capitals, null))).toEqual({ "0:3": { author: "Bo Lind" } });
    expect(allFixes(undo(undo(work, capitals, null), author, null))).toEqual({});
  });

  test("a later check keeps the older fixes, and adds to them", () => {
    const work: Work = { ...NO_WORK, fixes: { "0:3": { title: "Night Ferry" }, "0:9": { skip: true } } };
    expect(allFixes(change(work, author, null, { "0:3": { author: "Bo Lind" } }))).toEqual({
      "0:3": { title: "Night Ferry", author: "Bo Lind" },
      "0:9": { skip: true },
    });
    expect(work.fixes["0:3"]).toEqual({ title: "Night Ferry" });
  });

  test("a second edit of the same row replaces the first one", () => {
    const first = change(NO_WORK, author, null, { "0:3": { author: "Bo", title: "X" } });
    expect(before(author.rows[0], author, null, first)).toMatchObject({ title: "NIGHT FERRY", author: "" });
    expect(allFixes(change(first, author, null, { "0:3": { author: "Bo Lind" } }))).toEqual({ "0:3": { author: "Bo Lind" } });
  });

  test("a row that is left out needs no second look in its other cases, and can be brought back from there", () => {
    const work = change(suggest(NO_WORK, [capitals], new Set()), author, null, leaveOut(author.rows));
    expect(isDone(capitals, work)).toBe(true);
    const back = undo(change(NO_WORK, author, null, leaveOut(author.rows)), capitals, null);
    expect(allFixes(back)).toEqual({});
    expect(isDone(author, back)).toBe(false);
  });

  test("leaving out wins over the texts", () => {
    expect(toList({ "2:5": { title: "x", skip: true } })).toEqual([{ block: 2, row: 5, skip: true }]);
  });
});

describe("what the owner typed", () => {
  const typed = { "0:3": { title: "The Night Ferry", author: "Bo Lind" } };
  const edited = change(NO_WORK, author, null, typed, fieldsOf(typed, author.rows[0]));
  const seen = (work: Work) => look([capitals], work).typed;

  test("no suggestion for many rows replaces it, also after a check", () => {
    for (const work of [edited, settle(edited)]) {
      expect(isDone(capitals, work)).toBe(true);
      expect(allFixes(suggest(work, [capitals], seen(work)))).toEqual(typed);
    }
  });

  test("the other fields of the suggestion are still used", () => {
    const both = one({ kind: "alike", rows: [row(3, { fix: { title: "Night Ferry", publisher: "North" } }), row(4)] });
    expect(suggestionFor(both.rows[0], seen(edited))).toEqual({ publisher: "North" });
    expect(isDone(both, edited)).toBe(false);
    expect(allFixes(suggest(edited, [both], seen(edited)))["0:3"]).toEqual({ ...typed["0:3"], publisher: "North" });
  });

  test("the suggestion for this one row does, until it is taken back", () => {
    const used = suggest(edited, [capitals], new Set());
    expect(allFixes(used)["0:3"].title).toBe("Night Ferry");
    expect(settle(used).typed).toEqual(["0:3 author"]);
    expect(seen(undo(used, capitals, null))).toContain("0:3 title");
  });

  test("a row that is as in the file again has nothing typed", () => {
    expect(seen(undoRow(settle(edited), "0:3")).size).toBe(0);
  });

  test("only what is different was typed", () => {
    expect(fieldsOf({ "0:3": { title: "NIGHT FERRY", author: "Bo" } }, author.rows[0])).toEqual(["0:3 author"]);
  });
});

describe("taking back a change that was checked already", () => {
  const checked: Work = { ...NO_WORK, fixes: { "0:3": { author: "Bo" }, "0:8": { author: "Bo" } } };

  test("only that row loses its fix, and a check is needed before the import", () => {
    expect(isOpen(checked)).toBe(false);
    const back = undoRow(checked, "0:3");
    expect(isOpen(back)).toBe(true);
    expect(allFixes(back)).toEqual({ "0:8": { author: "Bo" } });
    // What is imported is still what was checked, until the next check.
    expect(back.fixes).toBe(checked.fixes);
    expect(keepRow(back, "0:3")).toEqual(checked);
  });

  test("it also takes what was done to the row since, and nothing else", () => {
    const work = undoRow(change(checked, pair, null, leaveOut(pair.rows)), "0:3");
    expect(allFixes(work)).toEqual({ "0:8": { author: "Bo", skip: true } });
    expect(undoRow(change(checked, author, null, leaveOut(author.rows)), "0:3").steps).toEqual([]);
  });

  test("its cases wait for the next check, because they show the old texts", () => {
    const { done, stale } = look([pair, author, capitals], undoRow(checked, "0:8"));
    expect([...stale]).toEqual([pair.id]);
    expect([...done]).toEqual([pair.id]);
  });

  test("the words for what was in the file", () => {
    expect(fileWords({ ...row(3), fix: {} }, { author: "Bo" })).toBe("Author was “Ann Reed”.");
    const unread = { ...row(3, { author: "", copies: null }), fix: {}, text: "Copies is “V. 2”." };
    expect(fileWords(unread, { title: "Lamp V. 2", author: "Bo", copies: 1 })).toBe(
      "In the file: Copies is “V. 2”. Title was “Paper Lantern”.",
    );
  });
});

describe("what is still open", () => {
  test("a case of one row", () => {
    expect(isDone(author, NO_WORK)).toBe(false);
    expect(isDone(author, callFine(NO_WORK, [author]))).toBe(true);
    expect(isDone(author, change(NO_WORK, author, null, { "0:3": { author: "Bo" } }))).toBe(true);
    // Another case of the same row.
    expect(isDone(author, suggest(NO_WORK, [capitals], new Set()))).toBe(false);
  });

  test("the same book in two rows needs one answer, a series one for every row", () => {
    const first = (item: Case) => change(NO_WORK, item, "0:3", leaveOut([item.rows[0]]));
    expect(isDone(pair, first(pair))).toBe(true);
    const series = one({ kind: "series", rows: [row(3), row(8)] });
    expect(isDone(series, first(series))).toBe(false);
    const whole = change(NO_WORK, series, null, readSeries(series.rows, " Ann  Reed ", "")!);
    expect(isDone(series, whole)).toBe(true);
    expect(allFixes(whole)).toEqual({ "0:3": { author: "Ann Reed" }, "0:8": { author: "Ann Reed" } });
    expect(decision(series, whole)).toBe("changed");
    // One row of it is typed in another way. Undo of the whole keeps that.
    const both = change(whole, series, "0:8", { "0:8": { author: "Bo" } });
    expect(allFixes(both)["0:8"]).toEqual({ author: "Bo" });
    expect(allFixes(undo(both, series, null))).toEqual({ "0:8": { author: "Bo" } });
  });

  test("fine cases do not come back, also with fewer rows", () => {
    const { fine } = callFine(NO_WORK, [pair, author]);
    const issues: Issue[] = [
      { kind: "repeated", rows: [row(3)] },
      { kind: "repeated", rows: [row(3), row(8), row(9)] },
      { kind: "marks", rows: [row(3)] },
      { kind: "author", rows: [row(3)] },
      { kind: "author", rows: [row(3, { block: 1 })] },
    ];
    expect(toCases(issues, fine).map(({ id }) => id)).toEqual(["repeated 0:3 0:8 0:9", "marks 0:3", "author 1:3"]);
  });

  test("thousands of rows are fast", () => {
    const many = toCases(Array.from({ length: 3000 }, (_, i) => ({ kind: "author", rows: [row(i)] })), []);
    const start = performance.now();
    const work = callFine(NO_WORK, many);
    look(many, work);
    toCases(many, work.fine);
    expect(performance.now() - start).toBeLessThan(500);
  });

  test("the words beside the button", () => {
    const title = one({ kind: "title", rows: [row(5, { title: "" })] });
    expect(restWords([title, author, pair], new Set(), 1)).toEqual([
      "Not looked at yet: 2 cases. They are imported as in the file.",
      "1 row cannot be imported. You can still import the rest.",
    ]);
    expect(restWords([author], new Set([author.id]), 0)).toEqual([]);
  });
});

describe("editing", () => {
  const old = { title: "Paper Lantern", author: "Ann Reed", publisher: "", copies: 2 };
  const typed = { title: "Paper Lantern", author: "Ann Reed", publisher: "", copies: "2" };

  test("only what is different is a fix", () => {
    expect(readEdit("author", old, typed)).toEqual({ problems: {}, fix: {} });
    expect(readEdit("author", old, { ...typed, title: "  Paper\tKite ", author: "", copies: "3" }).fix).toEqual({
      title: "Paper Kite",
      author: "",
      copies: 3,
    });
  });

  test("what cannot be imported is refused", () => {
    expect(readEdit("author", old, { ...typed, title: " " }).problems.title).toMatch(/Type a title/);
    expect(readEdit("author", old, { ...typed, author: "x".repeat(1001) }).problems.author).toMatch(/too long/);
    for (const copies of ["", "0", "1.5", "-1", "two", "1000001"]) {
      expect(readEdit("author", old, { ...typed, copies }).problems.copies, copies).toMatch(/whole number/);
    }
  });

  test("a row that could not be read", () => {
    const unread = { ...old, author: "", copies: null };
    const empty = { ...typed, author: "", copies: "" };
    // Its copies are as in the file, unless they are what is wrong.
    expect(readEdit("title", unread, empty)).toEqual({ problems: {}, fix: {} });
    expect(readEdit("copies", unread, empty).problems.copies).toMatch(/whole number/);
    // The author that is an Excel error shows as empty. Empty is then what the owner wants.
    expect(readEdit("text", unread, empty).fix).toEqual({ title: "Paper Lantern", author: "", publisher: "" });
  });

  test("the words of a change", () => {
    const [shouted] = capitals.rows;
    expect(becomes(shouted, { title: "Night Ferry", copies: 1200 })).toBe(
      "Title becomes “Night Ferry”. Copies become 1,200.",
    );
    expect(was(author.rows[0], { author: "Bo" })).toBe("Author was empty.");
  });

  test("the authors of a series, the most frequent first", () => {
    const rows = ["Bo", "", "Ann", "Ann"].map((name, i) => row(i, { author: name }));
    expect(authorsOf(rows)).toEqual([
      { author: "Ann", rows: 2 },
      { author: "Bo", rows: 1 },
    ]);
    expect(readSeries(rows, " ", "")).toBeNull();
  });
});

describe("kept in the browser", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const draft = { file: "aa", fixes: { "0:3": { skip: true } }, fine: [], homes: {} };

  test("for one file and one owner", () => {
    keepImport("owner:1", draft);
    expect(readImport("owner:1", "aa")).toEqual(draft);
    expect(readImport("owner:1", "bb")).toBeNull();
    expect(readImport("owner:2", "aa")).toBeNull();
    // Looking at another file loses nothing. Undoing the last change does.
    keepImport("owner:1", { file: "bb", fixes: {}, fine: [], homes: {} });
    expect(readImport("owner:1", "aa")).toEqual(draft);
    keepImport("owner:1", { ...draft, fixes: {} });
    expect(stored.size).toBe(0);
  });

  test("storage that is damaged, full or blocked breaks nothing", () => {
    stored.set("lkks-import:owner:1", "{");
    expect(readImport("owner:1", "aa")).toBeNull();
    const refuse = () => {
      throw new DOMException("no", "QuotaExceededError");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    expect(() => keepImport("owner:1", draft)).not.toThrow();
    expect(readImport("owner:1", "aa")).toBeNull();
  });
});
