import { defineConfig, devices } from "@playwright/test";

/*
 * Two projects: `api` asks the backend directly, `web` uses the built site in Chromium.
 *   CHROMIUM_PATH  a Chromium that is already on this machine, instead of Playwright's own download
 *   E2E_PORT       the backend, default 8123
 *   WEB_PORT       the site, default 3100
 *   PYTHON         the Python of backend/.venv, when it is somewhere else
 */
const windows = process.platform === "win32";
const apiPort = process.env.E2E_PORT || "8123";
const webPort = process.env.WEB_PORT || "3100";
const api = `http://127.0.0.1:${apiPort}`;
const web = `http://127.0.0.1:${webPort}`;
const python = process.env.PYTHON || (windows ? ".venv\\Scripts\\python.exe" : ".venv/bin/python");

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  workers: 1, // one backend, reset before each test
  forbidOnly: !!process.env.CI,
  reporter: "list",
  projects: [
    { name: "api", testIgnore: "web/**", use: { baseURL: api } },
    {
      name: "web",
      testDir: "web",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        baseURL: web,
        launchOptions: {
          executablePath: process.env.CHROMIUM_PATH || undefined,
          args: [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
            // Nothing leaves this machine, whatever a page tries.
            "--no-proxy-server",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          ],
        },
      },
    },
  ],
  webServer: [
    {
      name: "backend",
      command: `${python} -m tests.e2e_server`,
      cwd: "../backend",
      url: `${api}/health`,
      env: { E2E_PORT: apiPort },
      timeout: 90_000,
    },
    {
      name: "site",
      command: `pnpm exec next build && pnpm exec next start --hostname 127.0.0.1 --port ${webPort}`,
      cwd: "..",
      url: web,
      stdout: "pipe", // shows what is wrong when the build fails
      env: {
        API_URL: api,
        // The site's own address: every sign-in request is answered by `page.route`.
        NEXT_PUBLIC_SUPABASE_URL: web,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
        NEXT_TELEMETRY_DISABLED: "1",
        // `no secrets in the bundle` looks for these names and values in the browser files.
        GEMINI_API_KEY: "marker-gemini-key",
        SUPABASE_SECRET_KEY: "marker-supabase-secret",
        DEMO_IP_SALT: "marker-demo-salt",
      },
      timeout: 240_000,
    },
  ],
});
