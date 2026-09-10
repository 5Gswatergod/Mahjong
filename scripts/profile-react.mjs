// The baseline is a local git archive under .performance/baseline, never a checkout mutation.
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { chromium } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createMahjongServer } from "../apps/server/dist/server.js";
import { MemoryEventStore } from "../apps/server/dist/event-store.js";
import { createGame } from "../packages/game-core/dist/index.js";

const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
const results = [];
try {
  for (const variant of ["before", "after"]) {
    const origin = "http://127.0.0.1:4175";
    const backend = await createMahjongServer({ logger: false, adminPassword: "", eventStore: new MemoryEventStore(), webOrigin: origin,
      gameFactory: (seats, options) => createGame(seats, { ...options, dealerSeat: seats.find((seat) => !seat.isBot).seatIndex }) });
    const api = await backend.fastify.listen({ host: "127.0.0.1", port: 0 });
    const root = path.resolve(variant === "before" ? ".performance/baseline/apps/web" : "apps/web");
    const vite = await createServer({ configFile: false, root, publicDir: path.resolve("assets"),
      define: { __PUBLIC_ASSET_VERSIONS__: "{}" },
      plugins: [{ name: "local-render-counter", enforce: "pre", transform(code, id) {
        if (id.replaceAll("\\", "/").endsWith("/src/App.tsx")) return code.replace("export function App() {", "export function App() { window.__appRenderCount = (window.__appRenderCount || 0) + 1;");
      } }, react()],
      server: { host: "127.0.0.1", port: 4175, strictPort: true, proxy: { "/api": api, "/socket.io": { target: api, ws: true } } }
    });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await vite.listen();
      const page = await context.newPage();
      await page.goto(origin);
      await page.getByPlaceholder("輸入你的名字").fill("效能驗收");
      await page.getByRole("button", { name: "進入遊戲", exact: true }).click();
      await page.getByRole("button", { name: /建立.*房/ }).waitFor();
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        await page.screenshot({ path: `docs/ui-${variant}-profile-lobby-${viewport.width}.png`, fullPage: true });
      }
      await page.waitForTimeout(1000);
      const beforeLobby = await page.evaluate(() => window.__appRenderCount);
      await page.waitForTimeout(5000);
      const lobbyRenders = await page.evaluate(() => window.__appRenderCount) - beforeLobby;
      await page.getByRole("button", { name: /建立.*房/ }).click();
      const bots = page.getByRole("button", { name: "補 AI", exact: true });
      for (let i = 0; i < 3; i++) { await bots.first().click(); await page.waitForTimeout(250); }
      await page.getByRole("button", { name: "準備入桌", exact: true }).click();
      await page.locator(".handTiles .tileButton").first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(500);
      const beforeTable = await page.evaluate(() => window.__appRenderCount);
      await page.waitForTimeout(5000);
      const tableRenders = await page.evaluate(() => window.__appRenderCount) - beforeTable;
      results.push({ variant, intervalMs: 5000, lobbyAppRenders: lobbyRenders, waitingTurnAppRenders: tableRenders });
      console.log(results.at(-1));
    } finally { await context.close(); await vite.close(); await backend.close(); }
  }
} finally { await browser.close(); }
await writeFile("docs/react-render-comparison.json", JSON.stringify({ timestamp: new Date().toISOString(), method: "Same browser and React development StrictMode; temporary Vite transform counts App function executions. One 5-second idle sample in lobby and one waiting on the player's turn. Includes incidental server-time sync; not a production CPU-time benchmark.", results }, null, 2));
