import { test, expect, type Page } from "@playwright/test";

async function enter(page: Page, name: string) {
  await page.goto("/");
  await page.getByPlaceholder("輸入你的名字").fill(name);
  await page.getByPlaceholder("輸入你的名字").press("Enter");
  await expect(page.getByRole("button", { name: /建立.*房/ })).toBeVisible();
}

for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  test(`home, room, table and keyboard at ${viewport.width}×${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await enter(page, "驗收牌友");
    await expect(page.locator(".advancedSettings")).not.toHaveAttribute("open", "");
    expect(await page.locator(".modeOption").evaluateAll((buttons) => buttons.every((button) => button.getBoundingClientRect().height >= 44))).toBe(true);
    await page.screenshot({ path: `docs/ui-after-lobby-${viewport.width}.png`, fullPage: true });
    await page.getByRole("button", { name: /建立.*房/ }).click();
    await expect(page.getByText("已連線", { exact: true })).toBeVisible();
    const addButtons = page.getByRole("button", { name: /加入 AI|加入電腦|補 AI/ });
    for (let index = 0; index < 3; index++) { await addButtons.first().click(); await expect(addButtons).toHaveCount(2 - index); }
    await page.getByRole("button", { name: "準備入桌", exact: true }).click();
    await expect(page.locator(".handTiles .tileButton").first()).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: `docs/ui-after-table-${viewport.width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const tile = page.locator(".handTiles button:not(:disabled)").first();
    // Random seating can offer a claim before the first turn. Respond through the UI.
    await expect.poll(async () => {
      if (await tile.count()) return true;
      const pass = page.getByRole("button", { name: "過", exact: true });
      if (await pass.isVisible() && await pass.isEnabled()) await pass.click();
      return false;
    }, { timeout: 30_000 }).toBe(true);
    await tile.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".discardConfirmation")).toContainText("已選");
    await page.getByRole("button", { name: "出牌", exact: true }).click();
    await expect(page.locator(".discardConfirmation")).not.toContainText("已選");
    await page.getByTitle("音樂音量").click();
    await expect(page.getByRole("dialog", { name: "音樂音量" })).toBeVisible();
    for (let index = 0; index < 12; index++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "音樂音量" })).toBeHidden();
    await expect(page.getByTitle("音樂音量")).toBeFocused();
    await page.getByTitle("牌型目錄", { exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByTitle("牌型目錄", { exact: true })).toBeFocused();
    expect(errors).toEqual([]);
    await testInfo.attach("viewport", { body: JSON.stringify(viewport), contentType: "application/json" });
  });
}

test("riichi, spectator privacy, connection replacement, reconnect and admin close", async ({ page, browser }) => {
  await enter(page, "連線驗收");
  await page.getByRole("button", { name: "日式立直", exact: true }).click();
  await page.getByRole("button", { name: /建立.*房/ }).click();
  await expect(page.locator(".gameTitle p strong")).toBeVisible();
  const code = (await page.locator(".gameTitle p strong").textContent())!;
  const otherContext = await browser.newContext();
  const spectator = await otherContext.newPage();
  await spectator.goto(`/spectate/${code}`);
  await spectator.getByRole("button", { name: "進入遊戲", exact: true }).click();
  await expect(spectator.getByText("公開資訊觀戰", { exact: true })).toBeVisible();
  const replacement = await page.context().newPage();
  await replacement.goto(`/room/${code}`);
  await expect(page.getByText("連線已移至另一個分頁", { exact: true })).toBeVisible();
  await expect(replacement.getByText("已連線", { exact: true })).toBeVisible();
  await page.context().setOffline(true);
  await expect(replacement.getByText("連線中斷，正在重新連線…", { exact: true })).toBeVisible({ timeout: 35_000 });
  await page.context().setOffline(false);
  await expect(replacement.getByText("已連線", { exact: true })).toBeVisible({ timeout: 20_000 });
  const admin = await otherContext.newPage();
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto("/admin");
  await admin.getByLabel("管理員密碼", { exact: true }).fill("local-preview-only");
  await admin.locator('button[type="submit"]').click();
  await expect(admin.getByRole("heading", { name: "營運總覽", exact: true })).toBeVisible();
  await admin.getByPlaceholder("輸入房號或暱稱").fill(code);
  await expect(admin.locator(".adminRoomList")).toContainText(code);
  expect(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await admin.screenshot({ path: "docs/ui-after-admin-390.png", fullPage: true });
  await admin.locator(".adminRoomSummary").click();
  await admin.getByRole("button", { name: /關閉房間/ }).first().click();
  await expect(admin.getByRole("dialog")).toBeVisible();
  await admin.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await expect(admin.getByRole("dialog")).toBeHidden();
  await expect(admin.getByRole("button", { name: /關閉房間/ }).first()).toBeFocused();
  await admin.getByRole("button", { name: /關閉房間/ }).first().click();
  await admin.getByRole("dialog").locator('button[type="submit"]').click();
  await expect(replacement.getByText("房間已關閉", { exact: true })).toBeVisible();
  await otherContext.close();
});
