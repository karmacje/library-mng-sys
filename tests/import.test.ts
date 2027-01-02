import { afterEach, describe, expect, test, vi } from "vitest";

import { api } from "@/lib/api";
import {
  blockLine,
  done,
  fingerprint,
  genresToSend,
  type ImportBlock,
  importBooks,
  needsGenre,
  readFile,
  removalWords,
  removed,
  size,
  summary,
  withFixes,
} from "@/lib/import";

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
  skipped: 0,
  ...numbers,
});

describe("words", () => {
  test("the preview adds up all lists and leaves out what is zero", () => {
    const blocks = [
      block({ rows: 1201, new: 1200, repeated: 1 }),
      block({ rows: 7, new: 1, in_catalog: 1, problems: 2, skipped: 3 }),
    ];
    expect(summary({ blocks, copies: 1300 })).toEqual([
      "1,201 new books, with 1,300 copies.",
      "1 book already in the Catalog. Nothing changes there.",
      "1 row repeats a book of this file. Its copies are added up.",
      "2 rows cannot be imported.",
      "3 rows not imported, as you chose.",
    ]);
    expect(summary({ blocks: [block({ rows: 2, in_catalog: 2 })], copies: 0 })).toEqual([
      "There is no new book in this file.",
      "2 books already in the Catalog. Nothing changes there.",
    ]);
    expect(blocks.map(blockLine)).toEqual([
      "1,201 rows: 1,200 new, 1 repeated",
      "7 rows: 1 new, 1 in the Catalog, 2 cannot be imported, 3 not imported, as you chose",
    ]);
  });

  test("the result", () => {
    expect(done({ books: 1, copies: 2, in_catalog: 0 })).toBe("1 book imported, with 2 copies.");
    expect(done({ books: 0, copies: 0, in_catalog: 3 })).toBe("No book was new. 3 books already in the Catalog.");
  });

  test("a removal says what goes and what stays, and leaves out what is zero", () => {
    const item = { id: "one", created_at: "", books: 8655, copies: 9900, edited: 0, scanned: 0, later: false };
    expect(size(item)).toBe("8,655 books with 9,900 copies");
    expect(removalWords(item)).toEqual([
      "8,655 books with 9,900 copies will be removed from your Catalog.",
      "Books that were in the Catalog before stay as they are.",
      "You can import the file again afterwards.",
    ]);
    expect(removalWords({ ...item, edited: 2, scanned: 1 })).toEqual([
      "8,654 books will be removed from your Catalog.",
      "Books that were in the Catalog before stay as they are.",
      "1 book scanned since then stays as it is, with its photos and all its copies.",
      "Changes you made to 2 books since the import are lost.",
      "You can import the file again afterwards.",
    ]);
    expect(removed({ books: 2, copies: 5, kept: 0 })).toBe("2 books removed, with 5 copies.");
    expect(removed({ books: 1, copies: 1, kept: 3 })).toBe("1 book removed, with 1 copy. 3 books scanned since then stay.");
  });
});

describe("sending", () => {
  test("a list in which nothing can be imported asks for no genre, but one is sent for it", () => {
    const blocks = [block({ new: 1 }), block({ problems: 2, skipped: 1 }), block({ repeated: 1 }), block({ in_catalog: 1 })];
    expect(blocks.map(needsGenre)).toEqual([true, false, true, true]);
    expect(genresToSend(blocks, ["a", null, null, "b"], "any")).toEqual(["a", "any", null, "b"]);
    expect(genresToSend(blocks, [null, "c", "a", "b"], "any")).toEqual([null, "c", "a", "b"]);
  });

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

  test("the fixes stand in one line before the file, and count as part of its size", async () => {
    const fixes = { "0:12": { title: "Night\nFerry" }, "3:4": { title: "x", skip: true } };
    const body = withFixes(new Blob(["PK\nrest"]), fixes);
    expect(await body.text()).toBe(
      '{"fixes":[{"block":0,"row":12,"title":"Night\\nFerry"},{"block":3,"row":4,"skip":true}]}\nPK\nrest',
    );
    const large = new Blob([new Uint8Array(4 * 1024 * 1024 - 20)]);
    expect(withFixes(large, {}).size).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(() => withFixes(large, { "0:1": { skip: true } })).toThrow(/4 MB/);
  });

  test("a file is known again by its content, if the browser can do that", async () => {
    expect(await fingerprint(new Blob(["abc"]))).toMatch(/^ba7816bf8f01cfea/);
    vi.stubGlobal("crypto", {});
    expect(await fingerprint(new Blob(["abc"]))).toBeNull();
  });

  test("a file that is too large or gone is refused before it is sent", async () => {
    const large = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "a.xlsx");
    await expect(readFile(large)).rejects.toMatchObject({ code: "invalid_input", message: /4 MB/ });
    const gone = Object.assign(new File([], "a.xlsx"), { arrayBuffer: () => Promise.reject(new DOMException("gone")) });
    await expect(readFile(gone)).rejects.toMatchObject({ code: "invalid_input", message: /could not be opened/ });
  });
});
