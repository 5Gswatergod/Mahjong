import { expect, test } from "@playwright/test";

test("700ms simulated socket round trip keeps a discard single and pending controls locked", async ({ page }) => {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let discards = 0;
  const later = (send: () => void) => {
    const timer = setTimeout(() => { timers.delete(timer); send(); }, 350);
    timers.add(timer);
  };
  await page.routeWebSocket("**/socket.io/**", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (String(message).includes('"game.discard"')) discards++;
      later(() => server.send(message));
    });
    server.onMessage((message) => later(() => socket.send(message)));
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("http://127.0.0.1:4174/");
    await page.getByPlaceholder("輸入你的名字").fill("驗收:自摸");
    await page.getByRole("button", { name: "進入遊戲", exact: true }).click();
    await page.getByRole("button", { name: /建立.*房/ }).click();
    const add = page.getByRole("button", { name: /加入 AI|補 AI/ });
    for (let index = 0; index < 3; index++) {
      await add.first().click();
      await expect(add).toHaveCount(2 - index);
    }
    await page.getByRole("button", { name: "準備入桌", exact: true }).click();
    const tile = page.locator(".handTiles button:not(:disabled)").first();
    await expect(tile).toBeVisible({ timeout: 15_000 });
    await tile.click();
    await page.getByRole("button", { name: "出牌", exact: true }).click();
    await expect(page.getByText("操作處理中…", { exact: true })).toBeVisible();
    await expect(page.locator(".handTiles button:not(:disabled)")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "出牌", exact: true })).toBeDisabled();
    await page.keyboard.press("Enter");
    await expect(page.getByText("操作處理中…", { exact: true })).toBeHidden();
    expect(discards).toBe(1);
    await expect(page.getByText("已連線", { exact: true })).toBeVisible();
  } finally {
    for (const timer of timers) clearTimeout(timer);
  }
});
