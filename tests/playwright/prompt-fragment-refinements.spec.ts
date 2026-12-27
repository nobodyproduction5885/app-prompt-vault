import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../src/domain/promptFragmentCorpus";

test.use({ baseURL: "http://127.0.0.1:1420", viewport: { width: 1280, height: 900 } });
const base = PROMPT_FRAGMENT_STARTER_CORPUS.find((fragment) => fragment.id === "local/read-only-review")!;
const key = "prompt-vault:autocomplete:v1";

async function fixture(page: Page): Promise<{ writes: Record<string, unknown>[]; errors: string[] }> {
  const writes: Record<string, unknown>[] = [], errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
  const prompt = { id: "fixture", title: "Synthetic fixture", slug: "fixture", tags: [], createdAt: "2026-01-01", updatedAt: "2026-01-01", latestVersion: { id: "v1", semanticVersion: "1.0.0", body: "Existing body", updatedAt: "2026-01-01" } };
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "POST") {
      const input = route.request().postDataJSON() as Record<string, unknown>;
      writes.push(input);
      await route.fulfill({ json: { data: { prompt: { ...prompt, latestVersion: { ...prompt.latestVersion, body: input.body, id: "v2" } }, version: { ...prompt.latestVersion, id: "v2" } } } });
    } else await route.fulfill({ json: { data: { prompts: [prompt], versions: [prompt.latestVersion], tags: [] } } });
  });
  return { writes, errors };
}

async function createFragment(page: Page, body: string, slots = "", applicability = ""): Promise<void> {
  await page.getByText(/Manage fragments \(/).click();
  await page.getByRole("button", { name: "Create local fragment" }).click();
  for (const [field, value] of Object.entries({ id: "local/fixture", title: "Synthetic template", body, triggers: "fixture expansion", slots, applicability })) {
    await page.getByRole("textbox", { name: `Fragment ${field}`, exact: true }).fill(value);
    if (field === "id") await page.getByRole("textbox", { name: "Fragment id", exact: true }).press("Enter");
  }
  await page.getByRole("button", { name: "Save fragment version" }).click();
  await expect(page.getByText(/Saved an immutable local version/)).toBeVisible();
}

test("local authoring preserves historical bytes, exposes identity, and toggles exact versions", async ({ page }, info) => {
  const observed = await fixture(page);
  await page.goto("/create");
  await expect(page).toHaveTitle("Prompt Vault Desktop");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Synthetic fixture");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Ordinary draft.");
  await createFragment(page, "First immutable body.");
  await page.getByText("Synthetic template · local/fixture · v1.0.0").click();
  const original = await page.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey)!).records[0], key);
  await expect(page.getByText(original.digest, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New version of local/fixture v1.0.0" }).click();
  await page.getByRole("textbox", { name: "Fragment version" }).fill("1.0.1");
  await page.getByRole("textbox", { name: "Fragment body" }).fill("Second immutable body.");
  await page.getByRole("button", { name: "Save fragment version" }).click();
  await page.getByRole("checkbox", { name: "Enable local/fixture v1.0.0", exact: true }).uncheck();
  const stored = await page.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey)!), key);
  expect(stored.records[0]).toEqual(original);
  expect(stored.records).toHaveLength(2);
  expect(stored.disabledVersions).toEqual(["local/fixture@1.0.0"]);
  await page.getByRole("checkbox", { name: "Local fragment autocomplete" }).check();
  const input = page.getByRole("textbox", { name: "Prompt", exact: true });
  await input.fill("fixture exp");
  await input.press("Tab");
  await expect(input).toHaveValue("Second immutable body.");
  expect(observed.writes).toHaveLength(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText(/Manage fragments \(/).scrollIntoViewIfNeeded();
  expect(await page.locator(".prompt-autocomplete").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("library-narrow.png"), fullPage: true });
  await page.reload();
  await page.getByText(/Manage fragments \(/).click();
  await page.getByText("Synthetic template · local/fixture · v1.0.0").click();
  await expect(page.getByRole("checkbox", { name: "Enable local/fixture v1.0.0", exact: true })).not.toBeChecked();
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  expect(observed.errors).toEqual([]);
});

for (const mode of ["create", "edit"] as const) {
  test(`${mode}: partial acceptance and resolved slots remain explicit, reversible and plain text`, async ({ page, context }, info) => {
    const observed = await fixture(page);
    await page.goto(mode === "create" ? "/create" : "/edit/fixture");
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Synthetic fixture");
    await page.getByRole("checkbox", { name: "Local fragment autocomplete" }).check();
    const input = page.getByRole("textbox", { name: "Prompt", exact: true });
    await input.fill("Keep prefix.\nread o");
    await context.setOffline(true);
    await page.getByRole("button", { name: "Accept next word" }).click();
    await expect(input).toHaveValue("Keep prefix.\nInspect ");
    await page.getByRole("button", { name: "Accept next word" }).click();
    await expect(input).toHaveValue("Keep prefix.\nInspect the ");
    await input.press("Control+z");
    await expect(input).toHaveValue("Keep prefix.\nInspect ");
    await input.press("Control+Shift+z");
    await page.getByRole("button", { name: "Accept remaining text" }).click();
    await expect(input).toHaveValue(`Keep prefix.\n${base.body}`);
    const partials = await page.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey)!).receipts, key);
    expect(partials.map((receipt: { acceptance: { kind: string } }) => receipt.acceptance.kind)).toEqual(["partial", "partial", "partial"]);
    await createFragment(page, "Review {{repo}}. {{notes}}", "repo\nnotes?");
    await input.fill("fixture exp");
    await input.press("Tab");
    await expect(page.getByRole("button", { name: "Accept resolved fragment" })).toBeDisabled();
    await page.getByRole("textbox", { name: "Slot repo (required)" }).fill("<b>fixture</b> $&");
    await page.getByRole("button", { name: "Leave notes empty" }).click();
    await page.getByText("Resolved preview", { exact: true }).click();
    await expect(page.getByText("Review <b>fixture</b> $&.", { exact: true })).toBeVisible();
    await expect(page.locator(".prompt-autocomplete__slots b")).toHaveCount(0);
    await page.getByRole("button", { name: "Accept resolved fragment" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`${mode}-slots-desktop.png`), fullPage: true });
    await page.getByRole("button", { name: "Accept resolved fragment" }).click();
    await expect(input).toHaveValue("Review <b>fixture</b> $&. ");
    await input.press("Control+z"); await expect(input).toHaveValue("fixture exp");
    await input.press("Control+Shift+z"); await expect(input).toHaveValue("Review <b>fixture</b> $&. ");
    // Ordinary Prompt Vault template variables are not autocomplete slot state.
    await input.fill("Review {{repo}} with {{name}}.");
    await expect(page.getByRole("button", { name: "Edit slot repo" })).toHaveCount(0);
    await context.setOffline(false);
    await page.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }).click();
    await expect(page).toHaveURL("http://127.0.0.1:1420/");
    expect(observed.writes).toHaveLength(1);
    expect(observed.writes[0].body).toBe("Review {{repo}} with {{name}}.");
    expect(observed.writes[0]).not.toHaveProperty("fragmentSessionId");
    expect(observed.errors).toEqual([]);
  });
}

test("context narrows an authored version without inserting hidden context", async ({ page }) => {
  const observed = await fixture(page);
  await page.goto("/create");
  await createFragment(page, "Only this visible body.", "", "repository/fixture/a\nworkflow/review\ntool/cli\ntask/fix\nmode/create");
  await page.getByRole("checkbox", { name: "Local fragment autocomplete" }).check();
  const input = page.getByRole("textbox", { name: "Prompt", exact: true });
  await input.fill("fixture exp");
  await expect(page.getByRole("button", { name: "Accept fragment" })).toBeVisible();
  await page.getByText("Suggestion context", { exact: true }).click();
  await page.getByRole("textbox", { name: "Context repository" }).fill("fixture/b");
  await page.getByRole("textbox", { name: "Context repository" }).press("Enter");
  await input.focus();
  await expect(page.getByRole("button", { name: "Accept fragment" })).toHaveCount(0);
  await expect(input).toHaveValue("fixture exp");
  for (const [field, value] of Object.entries({ repository: "fixture/a", workflow: "review", tool: "cli", task: "fix" })) {
    await page.getByRole("textbox", { name: `Context ${field}` }).fill(value);
  }
  await input.focus(); await input.press("Tab");
  await expect(input).toHaveValue("Only this visible body.");
  expect(observed.writes).toHaveLength(0);
  expect(observed.errors).toEqual([]);
});

test("one editor per origin refuses contention, explicitly recovers stale state, and isolates profiles", async ({ page, context, browser }) => {
  await fixture(page);
  await page.goto("/create");
  await page.getByRole("checkbox", { name: "Local fragment autocomplete" }).check();
  const second = await context.newPage();
  await fixture(second);
  await second.goto("http://127.0.0.1:1420/create");
  await expect(second.getByText(/Another editor owns fragments/)).toBeVisible();
  await second.getByRole("textbox", { name: "Prompt", exact: true }).fill("Ordinary second-window text");
  await expect(second.getByRole("checkbox", { name: "Local fragment autocomplete" })).toBeDisabled();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("read o");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).press("Tab");
  await expect(second.getByText(/Fragment state changed in this profile/)).toBeVisible();
  await page.close();
  await second.getByRole("button", { name: "Retry fragment access" }).click();
  await second.getByRole("button", { name: "Reload autocomplete" }).click();
  await expect(second.getByRole("checkbox", { name: "Local fragment autocomplete" })).toBeEnabled();
  const stored = await second.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey)!), key);
  expect(stored.receipts).toHaveLength(1);
  const isolated = await browser.newContext();
  try {
    const other = await isolated.newPage();
    await fixture(other);
    await other.goto("http://127.0.0.1:1420/create");
    await expect(other.getByRole("checkbox", { name: "Local fragment autocomplete" })).toBeEnabled();
    await expect(other.getByRole("checkbox", { name: "Local fragment autocomplete" })).not.toBeChecked();
    expect(await other.evaluate((storageKey) => localStorage.getItem(storageKey), key)).toBeNull();
  } finally { await isolated.close(); }
});
