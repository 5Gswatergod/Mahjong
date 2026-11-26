import { expect, test } from "@playwright/test";

test.use({ baseURL: "http://127.0.0.1:4174" });
for (const mode of ["台灣 16 張", "日式立直"]) {
  for (const scenario of ["吃", "碰", "槓", "胡", "自摸"]) {
    test(`${mode}: browser ${scenario} using deterministic engine fixture`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");
      await page.getByPlaceholder("輸入你的名字").fill(`驗收:${scenario}`);
      await page.getByRole("button", { name: "進入遊戲", exact: true }).click();
      await page.getByRole("button", { name: mode, exact: true }).click();
      await page.getByRole("button", { name: /建立.*房/ }).click();
      const bots = page.getByRole("button", { name: "補 AI", exact: true });
      for (let index = 0; index < 3; index++) { await bots.first().click(); await expect(bots).toHaveCount(2 - index); }
      await page.getByRole("button", { name: "準備入桌", exact: true }).click();
      const label = scenario === "自摸" ? /自摸|胡/ : new RegExp(scenario);
      const action = page.locator(".actionDock button").filter({ hasText: label }).first();
      await expect(action).toBeVisible({ timeout: 15_000 });
      if (scenario === "吃") {
        const waitingTile = page.locator(".handTiles .tileButton:not(.actionHint)").first();
        await expect(waitingTile).toBeDisabled();
        await expect(waitingTile).toHaveCSS("opacity", "1");
        await expect(page.locator(".discardConfirmation span")).toBeEmpty();
      }
      await action.click();
      if (scenario === "胡" || scenario === "自摸") {
        await expect(page.getByRole("dialog", { name: "結算", exact: true })).toBeVisible();
        await page.screenshot({ path: `docs/ui-settlement-${mode === "台灣 16 張" ? "taiwan" : "riichi"}-${scenario}.png`, fullPage: true });
      } else {
        await expect(page.locator(".meldRail .miniTile, .meldRail .tileBacks").first()).toBeVisible();
      }
      await expect(page.locator(".notice.error")).toHaveCount(0);
    });
  }
}
