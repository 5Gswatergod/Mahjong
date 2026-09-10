import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:4173",
    browserName: process.env.PLAYWRIGHT_BROWSER === "webkit" ? "webkit" : "chromium",
    ...(process.platform === "win32" && process.env.PLAYWRIGHT_BROWSER !== "webkit" ? { channel: "msedge" } : {}),
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  webServer: [
    { command: "node scripts/preview.mjs", url: "http://127.0.0.1:4173/health", reuseExistingServer: !process.env.CI },
    { command: "node scripts/fixture-server.mjs", url: "http://127.0.0.1:4174/health", reuseExistingServer: !process.env.CI }
  ]
});
