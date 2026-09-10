import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

test("main mobile flows have no automatically detectable WCAG A/AA violations", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const reports: unknown[] = [];
  const scan = async (screen: string) => {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    const violations = result.violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
    reports.push({ screen, violations, manualReviewItems: result.incomplete.length });
    await writeFile("docs/accessibility-verification.json", JSON.stringify(reports, null, 2));
    expect.soft(violations, screen).toEqual([]);
  };
  await page.goto("/");
  await expect(page.getByPlaceholder("輸入你的名字")).toBeVisible();
  await scan("guest entry");
  await page.getByPlaceholder("輸入你的名字").fill("無障礙驗收");
  await page.getByPlaceholder("輸入你的名字").press("Enter");
  await expect(page.getByRole("button", { name: /建立.*房/ })).toBeVisible();
  await scan("home");
  await page.getByRole("button", { name: /建立.*房/ }).click();
  await expect(page.getByText("已連線", { exact: true })).toBeVisible();
  await scan("room lobby");
  const add = page.getByRole("button", { name: /加入 AI|加入電腦|補 AI/ });
  for (let index = 0; index < 3; index++) { await add.first().click(); await expect(add).toHaveCount(2 - index); }
  await page.getByRole("button", { name: "準備入桌", exact: true }).click();
  await expect(page.locator(".handTiles .tileButton").first()).toBeVisible({ timeout: 15000 });
  await scan("table");
  await page.getByTitle("音樂音量").click();
  await expect(page.getByRole("dialog", { name: "音樂音量" })).toBeVisible();
  await scan("audio dialog");
  await page.goto("/admin");
  await expect(page.getByLabel("管理員密碼", { exact: true })).toBeVisible();
  await scan("admin login");
  await page.getByLabel("管理員密碼", { exact: true }).fill("local-preview-only");
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("heading", { name: "營運總覽", exact: true })).toBeVisible();
  await scan("admin");
  await page.locator(".adminRoomSummary").first().click();
  await scan("admin room details");
  await page.getByRole("button", { name: /關閉房間/ }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await scan("admin close dialog");
});
