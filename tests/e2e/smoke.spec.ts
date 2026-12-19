import { expect, test } from "@playwright/test";

test.describe("degraded browser smoke", () => {
  test("renders a black-on-white A4 sheet with a print @page rule", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#status")).toContainText("Local backend unavailable");
    await expect(page.locator("#setlist-sheet")).toBeVisible();

    await page.locator("#add-break").click();
    await expect(page.locator("#setlist-sheet .break-row")).toHaveCount(1);

    const styles = await page.evaluate(() => {
      const sheet = document.querySelector<HTMLElement>("#setlist-sheet");
      if (!sheet) throw new Error("missing sheet");
      const computed = getComputedStyle(sheet);
      let pageRule = false;
      for (const styleSheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = styleSheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of Array.from(rules)) {
          if (rule.cssText.includes("@page") && /size:\s*A4/i.test(rule.cssText)) {
            pageRule = true;
          }
        }
      }
      return {
        background: computed.backgroundColor,
        color: computed.color,
        pageRule,
      };
    });

    expect(styles.background).toBe("rgb(255, 255, 255)");
    expect(styles.color).toBe("rgb(0, 0, 0)");
    expect(styles.pageRule).toBe(true);
  });

  test("edits, reorders, removes breaks and updates the fit indicator", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator("#setlist-sheet")).toBeVisible();

    await page.locator("#add-break").click();
    await page.locator("#add-break").click();
    const rows = page.locator("#item-list > .item-row");
    await expect(rows).toHaveCount(2);
    const openDetails = async (row: (typeof rows)) => {
      const details = row.locator("details");
      if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open))) {
        await row.locator("summary").click();
      }
    };

    await openDetails(rows.nth(0));
    const firstLabel = rows.nth(0).locator(".item-details input").nth(0);
    await firstLabel.fill("Intermission");
    await expect(page.locator("#setlist-sheet .break-label")).toHaveText([
      "Intermission",
      "Break",
    ]);
    const firstDuration = rows.nth(0).locator('input[data-field="break-duration"]');
    await firstDuration.fill("0:11");
    await firstDuration.blur();
    await expect(rows.nth(0).locator(".item-sub")).toContainText("11 sec");
    await expect(page.locator("#setlist-sheet .break-duration").first()).toHaveText(
      "11 sec",
    );

    await openDetails(rows.nth(1));
    await rows.nth(1).locator(".item-details input").nth(0).fill("Encore");

    // Move the first break below the second one, then back up.
    await rows.nth(0).locator('button[data-action="down"]').click();
    await expect(rows.locator(".item-title")).toHaveText(["Encore", "Intermission"]);
    await rows.nth(1).locator('button[data-action="up"]').click();
    await expect(rows.locator(".item-title")).toHaveText(["Intermission", "Encore"]);

    await rows.nth(0).locator('button[data-action="remove"]').click();
    await expect(rows).toHaveCount(1);
    await expect(page.locator("#setlist-sheet .break-row")).toHaveCount(1);

    // Enough rows to force auto-fit below 100%.
    for (let i = 0; i < 24; i += 1) {
      await page.locator("#add-break").click();
    }
    await expect(page.locator("#setlist-sheet .break-row")).toHaveCount(25);
    await expect(page.locator("#preview-meta")).toContainText(/auto-fit \d+%/);
    const fitText = await page.locator("#preview-meta").textContent();
    const match = /auto-fit (\d+)%/.exec(fitText ?? "");
    expect(match, fitText ?? "").not.toBeNull();
    expect(fitText).not.toContain("overfull");

    const fitState = await page.evaluate(() => {
      const sheet = document.querySelector<HTMLElement>("#setlist-sheet");
      const table = sheet?.querySelector<HTMLElement>(".sheet-table");
      if (!sheet || !table) throw new Error("missing sheet");
      const styles = getComputedStyle(sheet);
      const tableStyles = getComputedStyle(table);
      return {
        fit: Number.parseFloat(styles.getPropertyValue("--sheet-fit")),
        tableZoom: Number.parseFloat(tableStyles.getPropertyValue("zoom")),
        sheetHeight: sheet.getBoundingClientRect().height,
        tableHeight: table.getBoundingClientRect().height,
      };
    });

    expect(fitState.fit).toBeGreaterThanOrEqual(0.5);
    expect(fitState.fit).toBeLessThan(0.999);
    expect(fitState.tableZoom).toBeCloseTo(fitState.fit, 2);
    expect(Number(match?.[1])).toBe(Math.round(fitState.fit * 100));
    expect(fitState.tableHeight).toBeLessThanOrEqual(fitState.sheetHeight + 2);
  });
});
