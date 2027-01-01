import { APIRequestContext, APIResponse, expect, test } from "@playwright/test";

const OWNER = { Authorization: "Bearer owner-token" };
const STRANGER = { Authorization: "Bearer stranger-token" };
const DEMO_ROUTES = ["POST /api/extract", "POST /api/classify", "GET /api/taxonomy"];
const BAD_HEADERS = [
  "",
  "Basic x",
  "Bearer",
  "Bearer ",
  "Bearer garbage",
  "owner-token",
  "Bearerowner-token",
  "Bearer  ",
  "Bearer owner-token extra",
  "Bearer OWNER-TOKEN",
  "Bearer owner-token, Bearer owner-token",
];

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

async function apiRoutes(request: APIRequestContext): Promise<string[]> {
  const { paths } = await (await request.get("/openapi.json")).json();
  const routes = Object.entries(paths)
    .filter(([path]) => path.startsWith("/api"))
    .flatMap(([path, methods]) =>
      Object.keys(methods as object).map((method) => `${method.toUpperCase()} ${path}`),
    );
  expect(routes.filter((route) => !DEMO_ROUTES.includes(route)).length).toBeGreaterThan(0);
  return routes;
}

function send(request: APIRequestContext, route: string, headers: Record<string, string> = {}) {
  const [method, path] = route.split(" ");
  const url = path.replace(/{[^}]+}/g, "00000000-0000-4000-8000-000000000001");
  const data = method === "GET" || method === "DELETE" ? undefined : {};
  return request.fetch(url, { method, headers, data });
}

async function expectRefused(response: APIResponse, status: number, context: string) {
  expect(response.status(), context).toBe(status);
  const body = await response.json();
  expect(body.error, context).toMatchObject({ code: "unauthenticated", action: "sign_in" });
  expect(body.request_id, context).toMatch(/^[0-9a-f-]{36}$/);
}

test("demo is refused on every owner-only route", async ({ request }) => {
  for (const route of await apiRoutes(request)) {
    if (DEMO_ROUTES.includes(route)) continue;
    await expectRefused(await send(request, route), 401, route);
  }
});

test("a bad header is refused on every route and never treated as demo", async ({ request }) => {
  for (const route of await apiRoutes(request)) {
    for (const header of BAD_HEADERS) {
      const response = await send(request, route, { Authorization: header });
      await expectRefused(response, 401, `${route} ${JSON.stringify(header)}`);
    }
  }
});

test("an account that is not the owner gets 403 on every route", async ({ request }) => {
  for (const route of await apiRoutes(request)) {
    await expectRefused(await send(request, route, STRANGER), 403, route);
  }
});

test("the owner passes sign-in on every route", async ({ request }) => {
  for (const route of await apiRoutes(request)) {
    const response = await send(request, route, OWNER);
    expect([401, 403], route).not.toContain(response.status());
    expect(response.status(), route).toBeLessThan(500);
  }
});

test("a request id that was sent comes back with the refusal", async ({ request }) => {
  const request_id = "11111111-1111-4111-8111-111111111111";
  const response = await request.post("/api/books/save", { data: { request_id, items: [] } });
  await expectRefused(response, 401, "save");
  expect((await response.json()).request_id).toBe(request_id);
});

test("a token outside the Authorization header gives no access", async ({ request }) => {
  const response = await request.post("/api/books/save?access_token=owner-token", {
    headers: { Cookie: "Authorization=Bearer owner-token; access_token=owner-token" },
    data: { access_token: "owner-token", Authorization: "Bearer owner-token" },
  });
  await expectRefused(response, 401, "save");
});

test("callers at the same time never share access", async ({ request }) => {
  const callers = [
    { headers: {}, status: 401 },
    { headers: STRANGER, status: 403 },
    { headers: { Authorization: "Bearer garbage" }, status: 401 },
    { headers: OWNER, status: 422 },
  ];
  const calls = Array.from({ length: 80 }, (_, i) => callers[i % callers.length]);
  const replies = await Promise.all(
    calls.map(({ headers }) => send(request, "POST /api/books/save", headers)),
  );
  expect(replies.map((reply) => reply.status())).toEqual(calls.map((call) => call.status));
});
