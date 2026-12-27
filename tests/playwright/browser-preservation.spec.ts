import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { buildRestorePlan, parseBackupText, sha256, type RecoveryLibraryPrompt } from "../../src/domain/recovery";

test.use({ channel: "msedge", viewport: { width: 1440, height: 900 } });
test.setTimeout(90_000);
const storageKey = "prompt-vault:inMemoryStore:v1";
const time = "2026-10-22T00:00:00.000Z";
const versions = ["Complete original body", "Complete second body"].map((body, index) => ({
  id: "v-" + index, semanticVersion: "1." + index + ".0", body, changelog: null, createdAt: time, updatedAt: time,
}));
const local = { id: "local-1", slug: "retained", title: "Retained local prompt", tags: [], createdAt: time, updatedAt: time, isFavorite: false, rating: null, versions, latestVersion: versions[1] };

test("HTTP failure, explicit storage switch, full-history export and confirmed transfer preserve local source", async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  const writes: Array<{ path: string; body: unknown }> = [];
  const server: RecoveryLibraryPrompt = {
    ...local, id: "server-1", sourceId: "server-1", description: null, category: null,
    versions: [{ ...versions[1], body: "Different server content", bodyHash: sha256("Different server content") }],
  };
  await page.addInitScript(({ key, prompt }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ prompts: [prompt] }));
  }, { key: storageKey, prompt: local });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST") writes.push({ path: pathname, body: request.postDataJSON() });
    if (pathname.endsWith("/recovery/preview")) {
      const validation = parseBackupText(request.postDataJSON().content);
      return route.fulfill({ json: { data: { validation, plan: buildRestorePlan(validation.document!, [server]) } } });
    }
    if (pathname.endsWith("/recovery/execute")) {
      return route.fulfill({ json: { data: {
        sourceFormat: "2.0", policy: "import-as-copy", newPrompts: 0, copiedPrompts: 1, mergedVersions: 0,
        skippedPrompts: 0, skippedVersions: 0, invalidRecords: 0, warnings: [], integrityResult: "ok", foreignKeyViolationCount: 0,
      } } });
    }
    if (request.method() === "POST") return route.fulfill({ status: 500, json: { error: { code: "FAILED", message: "Synthetic write failure; verify server before retrying." } } });
    if (pathname.endsWith("/storage/status")) return route.fulfill({ json: { data: { runtime: "http", storage: "sqlite", promptCount: 1, versionCount: 1, plaintextWarning: "Synthetic HTTP library", integrityStatus: "ok" } } });
    return route.fulfill({ json: { data: { prompts: [], tags: [] } } });
  });
  await page.goto("/create");
  await expect(page).toHaveTitle(/Prompt Vault/);
  await expect(page.getByRole("heading", { name: "New prompt", exact: true })).toBeVisible();
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  const original = await page.evaluate((key) => localStorage.getItem(key), storageKey);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Failed HTTP prompt");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Never replay this write locally");
  await page.getByRole("button", { name: "Save prompt" }).click();
  await expect(page.getByText("Synthetic write failure; verify server before retrying.")).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), storageKey)).toBe(original);
  expect(writes.filter((write) => write.path.endsWith("/prompts"))).toHaveLength(1);

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Browser storage source" }).selectOption("local");
  await expect(page.locator(".offline-banner")).toContainText("HTTP library is active");
  await page.getByRole("button", { name: "Apply storage choice and reload" }).click();
  await expect(page.locator(".offline-banner")).toContainText("Browser-local library is active");
  await expect(page.getByRole("definition").filter({ hasText: "1 prompts · 2 versions" })).toBeVisible();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export verified backup 2.0" }).click();
  const backup = JSON.parse(await readFile((await (await downloadEvent).path())!, "utf8"));
  expect(backup.summary).toEqual({ promptCount: 1, versionCount: 2 });
  expect(backup.prompts[0].versions.map((version: { body: string }) => version.body)).toEqual(versions.map((version) => version.body));

  await page.getByRole("button", { name: "Preview browser-local transfer to HTTP" }).click();
  await expect(page.getByText("Same version label with different content: 1")).toBeVisible();
  const execute = page.getByRole("button", { name: "Execute transactional restore" });
  await expect(execute).toBeDisabled();
  await page.getByRole("combobox", { name: "Conflict policy" }).selectOption("import-as-copy");
  await page.getByRole("checkbox").check();
  await execute.click();
  await expect(page.getByText("Transfer verified; browser-local source retained")).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), storageKey)).toBe(original);
  const transferred = writes.find((write) => write.path.endsWith("/recovery/execute"))!.body as { content: string };
  expect(JSON.parse(transferred.content).prompts[0].versions).toHaveLength(2);
  await page.screenshot({ path: testInfo.outputPath("browser-storage-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("browser-storage-mobile.png"), fullPage: true });
  expect(pageErrors).toEqual([]);
  // The deliberately injected HTTP 500 is the only expected browser diagnostic.
  expect(consoleErrors.filter((message) => !/500|Synthetic write failure/.test(message))).toEqual([]);
});
