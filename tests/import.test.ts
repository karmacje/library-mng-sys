import { afterEach, describe, expect, test, vi } from "vitest";

import { api } from "@/lib/api";
import { blockLine, done, type ImportBlock, importBooks, readFile, summary } from "@/lib/import";

vi.mock("@/lib/session", () => ({ getMode: () => "owner", getToken: async () => "token", refreshToken: vi.fn() }));
afterEach(() => void vi.unstubAllGlobals());

const block = (numbers: Partial<ImportBlock>): ImportBlock => ({
  tab: "A",
  heading: "Manga",
  subgenre_id: null,
  rows: 0,
  new: 0,
  in_catalog: 0,
  repeated: 0,
  problems: 0,
  ...numbers,
});

describe("words", () => {
  test("the preview adds up all lists and leaves out what is zero", () => {
    const blocks = [block({ rows: 1201, new: 1200, repeated: 1 }), block({ rows: 4, new: 1, in_catalog: 1, problems: 2 })];
    expect(summary({ blocks, copies: 1300, problems: [] })).toEqual([
      "1,201 new books, with 1,300 copies.",
      "1 book already in the Catalog. Nothing changes there.",
      "1 row repeats a book of this file. Its copies are added up.",
      "2 rows cannot be imported.",
    ]);
    expect(summary({ blocks: [block({ rows: 2, in_catalog: 2 })], copies: 0, problems: [] })).toEqual([
      "There is no new book in this file.",
      "2 books already in the Catalog. Nothing changes there.",
    ]);
    expect(blocks.map(blockLine)).toEqual([
      "1,201 rows: 1,200 new, 1 repeated",
      "4 rows: 1 new, 1 in the Catalog, 2 cannot be imported",
    ]);
  });

  test("the result", () => {
    expect(done({ books: 1, copies: 2, in_catalog: 0 })).toBe("1 book imported, with 2 copies.");
    expect(done({ books: 0, copies: 0, in_catalog: 3 })).toBe("No book was new. 3 books already in the Catalog.");
  });
});

describe("sending", () => {
  test("the file goes as it is, and the address holds only IDs", async () => {
    const fetch = vi.fn(async (...args: Parameters<typeof globalThis.fetch>) => (void args, Response.json({ books: 1 })));
    vi.stubGlobal("fetch", fetch);
    const file = await readFile(new File(["PK"], "Secret name.xlsx"));
    await importBooks(file, "one", ["a", "b"]);
    await api("/api/taxonomy", { body: { x: 1 } });
    const [[path, sent], [, json]] = fetch.mock.calls;
    expect(path).toBe("/api/import?import_id=one&subgenre_id=a&subgenre_id=b");
    expect([sent!.method, sent!.body]).toEqual(["POST", file]);
    expect(new Headers(sent!.headers).get("Content-Type")).toBe("application/octet-stream");
    expect(json!.body).toBe('{"x":1}');
    expect(new Headers(json!.headers).get("Content-Type")).toBe("application/json");
  });

  test("a file that is too large or gone is refused before it is sent", async () => {
    const large = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "a.xlsx");
    await expect(readFile(large)).rejects.toMatchObject({ code: "invalid_input", message: /4 MB/ });
    const gone = Object.assign(new File([], "a.xlsx"), { arrayBuffer: () => Promise.reject(new DOMException("gone")) });
    await expect(readFile(gone)).rejects.toMatchObject({ code: "invalid_input", message: /could not be opened/ });
  });
});
