import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, test } from "@playwright/test";

const FANTASY = "00000000-0000-4000-8000-000000000021";
const MANGA = "00000000-0000-4000-8000-000000000024";
const OWNER = "owner-token";

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

function row(title = "Dune", changes: Record<string, unknown> = {}) {
  return {
    receipt: randomUUID(),
    title,
    author: "Frank Herbert",
    publisher: "",
    subgenre_id: FANTASY,
    copies: 1,
    duplicate_action: null,
    ...changes,
  };
}

async function save(request: APIRequestContext, items: unknown[], token: string | null = OWNER) {
  const reply = await request.post("/api/books/save", {
    headers: token === null ? {} : { Authorization: `Bearer ${token}` },
    data: { request_id: randomUUID(), items },
  });
  return { status: reply.status(), body: await reply.json() };
}

const outcomes = (reply: { body: any }) => reply.body.items.map((item: any) => item.result);

// There is no need for a Catalog screen: an undecided row is refused with the stored Book.
async function copiesOf(request: APIRequestContext, title = "Dune") {
  const reply = await save(request, [row(title)]);
  expect(reply.status).toBe(409);
  return reply.body.error.items[0].book.copies;
}

test("a batch is saved, and sending it again adds nothing", async ({ request }) => {
  const batch = [row("Dune", { copies: 2 }), row("Akira", { subgenre_id: MANGA, copies: 3 })];
  const first = await save(request, batch);
  expect(first.status).toBe(200);
  expect(outcomes(first)).toEqual(["created", "created"]);
  expect(first.body.items.map((item: any) => item.receipt)).toEqual(batch.map((b) => b.receipt));

  const again = await save(request, batch);
  expect(outcomes(again)).toEqual(["already_saved", "already_saved"]);
  expect(again.body.items.map((item: any) => item.book_id)).toEqual(
    first.body.items.map((item: any) => item.book_id),
  );
  expect(await copiesOf(request, "Dune")).toBe(2);
  expect(await copiesOf(request, "Akira")).toBe(3);
});

test("a duplicate is listed, nothing is saved, then the user adds a copy", async ({ request }) => {
  await save(request, [row()]);
  const batch = [row("  dUNE ", { copies: 4 }), row("Emma"), row("EMMA")];

  const refused = await save(request, batch);
  expect(refused.status).toBe(409);
  expect(refused.body.error).toMatchObject({ code: "duplicate", action: "choose_duplicate_action" });
  expect(refused.body.error.items.map((item: any) => item.receipt)).toEqual([
    batch[0].receipt,
    batch[2].receipt,
  ]);
  expect(await copiesOf(request)).toBe(1);

  const decided = batch.map((b, n) => (n === 1 ? b : { ...b, duplicate_action: "add_copy" }));
  const saved = await save(request, decided);
  expect(outcomes(saved)).toEqual(["copies_added", "created", "copies_added"]);
  expect(await copiesOf(request)).toBe(5);
  expect(await copiesOf(request, "Emma")).toBe(2);
});

test("one bad row saves nothing", async ({ request }) => {
  const cases: [Record<string, unknown>, number, string][] = [
    [{ title: " \u3000 " }, 422, "invalid_input"],
    [{ copies: 0 }, 422, "invalid_input"],
    [{ copies: "2" }, 422, "invalid_input"],
    [{ duplicate_action: "skip" }, 422, "invalid_input"],
    [{ subgenre_id: randomUUID() }, 404, "not_found"],
  ];
  for (const [changes, status, code] of cases) {
    const reply = await save(request, [row("Dune"), row("Emma", changes)]);
    expect([reply.status, reply.body.error.code]).toEqual([status, code]);
  }
  const many = await save(request, Array.from({ length: 31 }, (_, n) => row(`Book ${n}`)));
  expect([many.status, many.body.error.code]).toEqual([422, "batch_full"]);

  expect(outcomes(await save(request, [row("Dune")]))).toEqual(["created"]);
});

test("simultaneous saves lose and double nothing", async ({ request }) => {
  const same = row("Dune", { copies: 2 });
  const repeats = await Promise.all(Array.from({ length: 10 }, () => save(request, [same])));
  expect(repeats.flatMap(outcomes).sort()).toEqual([...Array(9).fill("already_saved"), "created"]);

  const added = await Promise.all(
    Array.from({ length: 10 }, (_, n) => {
      const batch = [
        row("Dune", { copies: 3, duplicate_action: "add_copy" }),
        row("Emma", { duplicate_action: "add_copy" }),
      ];
      return save(request, n % 2 ? batch.reverse() : batch);
    }),
  );
  expect(added.map((reply) => reply.status)).toEqual(Array(10).fill(200));
  expect(await copiesOf(request, "Dune")).toBe(32);
  expect(await copiesOf(request, "Emma")).toBe(10);
});

test("only the owner can save", async ({ request }) => {
  const cases: [string | null, number][] = [
    [null, 401],
    ["not-a-token", 401],
    ["stranger-token", 403],
  ];
  for (const [token, status] of cases) {
    const reply = await save(request, [row()], token);
    expect([reply.status, reply.body.error.code]).toEqual([status, "unauthenticated"]);
  }
  expect(outcomes(await save(request, [row()]))).toEqual(["created"]);
});
