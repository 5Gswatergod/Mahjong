import { expect, test } from "@playwright/test";

test("lost action acknowledgement resynchronizes without repeating the discard", async ({ page }) => {
  let droppedId: string | undefined;
  let discards = 0, resyncs = 0;
  await page.routeWebSocket("**/socket.io/**", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const text = String(message);
      if (text.includes('"game.discard"')) { discards++; droppedId = /^42(\d+)\[/.exec(text)?.[1]; }
      if (text.includes('"game.resync"')) resyncs++;
      server.send(message);
    });
    server.onMessage((message) => {
      if (droppedId !== undefined && String(message).startsWith(`43${droppedId}[`)) return;
      socket.send(message);
    });
  });
  await page.goto("http://127.0.0.1:4174/");
  await page.getByPlaceholder("輸入你的名字").fill("驗收:自摸");
  await page.getByRole("button", { name: "進入遊戲", exact: true }).click();
  await page.getByRole("button", { name: /建立.*房/ }).click();
  const add = page.getByRole("button", { name: /加入 AI|補 AI/ });
  for (let index = 0; index < 3; index++) { await add.first().click(); await expect(add).toHaveCount(2 - index); }
  await page.getByRole("button", { name: "準備入桌", exact: true }).click();
  const tile = page.locator(".handTiles button:not(:disabled)").first();
  await expect(tile).toBeVisible({ timeout: 15_000 });
  await tile.click();
  await page.getByRole("button", { name: "出牌", exact: true }).click();
  await expect(page.getByText("操作處理中…", { exact: true })).toBeVisible();
  await expect(page.getByText("操作回應逾時，正在重新同步；不會重送出牌。", { exact: true })).toBeVisible();
  await expect(page.getByText("操作處理中…", { exact: true })).toBeHidden();
  expect(discards).toBe(1);
  expect(resyncs).toBeGreaterThan(0);
});

test("storage disabled still allows entry and room creation", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => { Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } }); });
  await page.goto("/");
  await page.getByRole("button", { name: "進入遊戲", exact: true }).click();
  await page.getByRole("button", { name: /建立.*房/ }).click();
  await expect(page.getByText("已連線", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("failed tile assets offer a retry and do not prevent entry", async ({ page }) => {
  await page.route("**/tiles/**", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByText("部分素材載入失敗，已先進入遊戲", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "進入遊戲", exact: true })).toBeVisible();
  await page.unroute("**/tiles/**");
  await page.getByRole("button", { name: "重試素材", exact: true }).click();
  await expect(page.getByText("部分素材載入失敗，已先進入遊戲", { exact: true })).toBeHidden();
});

test("homepage remains indexable while private URLs have server-side noindex", async ({ page, request }) => {
  const home = await request.get("/");
  expect(home.headers()["x-robots-tag"]).toBeUndefined();
  const privatePage = await request.get("/room/ABCD12", { headers: { accept: "text/html" } });
  expect(privatePage.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  for (const path of ["/robots.txt", "/sitemap.xml", "/llms.txt"]) expect((await request.get(path)).ok()).toBe(true);
  await page.goto("/room/ABCD12");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await page.goto("/");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /index, follow/);
});
