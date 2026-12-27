import { expect, test } from "@playwright/test";

test.use({ channel: "msedge", baseURL: "http://127.0.0.1:1420" });

test("search opens the sole template with Enter and preserves reviewed bindings across a rename", async ({ page }, info) => {
  const errors: string[] = [], api: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => sessionStorage.setItem("prompt-vault:browser-storage:v1", "local"));
  await page.route("**/api/**", (route) => { api.push(route.request().method()); return route.abort(); });
  await page.goto("/create");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Compare repositories");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Review {{subject}} with {{tool}}");
  await page.getByRole("button", { name: "Save prompt" }).click();
  await expect(page).toHaveURL(/\/$/);
  const search = page.getByRole("searchbox", { name: "Search prompts" });
  await search.fill("Compare repositories");
  const timings: { route: string; actions: number; milliseconds: number }[] = [];
  const open = page.getByRole("button", { name: "Use template Compare repositories" });
  const region = page.getByRole("region", { name: "Quick Fill Compare repositories" });
  for (let trial = 0; trial < 3; trial++) {
    for (const route of ["tab", "shortcut"]) {
      await search.focus();
      let actions = 0;
      const start = performance.now();
      if (route === "tab") {
        while (!await open.evaluate((el) => el === document.activeElement) && actions < 40) {
          await page.keyboard.press("Tab");
          actions++;
        }
        await expect(open).toBeFocused();
      }
      await page.keyboard.press("Enter");
      actions++;
      await expect(region.getByRole("textbox", { name: "subject", exact: true })).toBeFocused();
      timings.push({ route, actions, milliseconds: Math.round(performance.now() - start) });
      await region.getByRole("button", { name: "Close Quick Fill" }).click();
      await expect(route === "tab" ? open : search).toBeFocused();
    }
  }
  await info.attach("keyboard-measurements", { body: JSON.stringify(timings), contentType: "application/json" });
  await search.press("Enter");
  await region.getByText("Import repository names", { exact: true }).click();
  const importer = region.getByRole("textbox", { name: "Repository names to import" });
  const commit = "a".repeat(40);
  const pin = (name: string) => `42 https://github.com/Fixture/${name}/commit/${commit}`;
  const preview = region.getByRole("button", { name: "Preview import" });
  const apply = region.getByRole("button", { name: "Add reviewed repositories" });
  await importer.fill(pin("original"));
  await preview.click();
  await apply.click();
  await region.getByRole("button", { name: "Use saved Fixture/original for subject" }).click();
  await importer.fill(pin("renamed"));
  await preview.click();
  const diff = region.getByRole("textbox", { name: "Repository reference changes" });
  await expect(diff).toHaveValue(`#42  Fixture/original@${commit} → Fixture/renamed@${commit}`);
  await diff.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("reviewed-rename.png") });
  await apply.click();
  await expect(region.getByRole("textbox", { name: "subject", exact: true })).toHaveValue("Fixture/original");
  await expect(region.getByRole("textbox", { name: "tool", exact: true })).toHaveValue("");
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});
