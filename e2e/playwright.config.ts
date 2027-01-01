import { defineConfig } from "@playwright/test";

const port = process.env.E2E_PORT ?? "8123";
const python =
  process.env.PYTHON ?? (process.platform === "win32" ? ".venv\\Scripts\\python.exe" : ".venv/bin/python");

export default defineConfig({
  testDir: ".",
  workers: 1, // one server, reset before each test
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: `${python} -m tests.e2e_server`,
    cwd: "../backend",
    url: `http://127.0.0.1:${port}/health`,
    env: { E2E_PORT: port },
    timeout: 90_000,
  },
});
