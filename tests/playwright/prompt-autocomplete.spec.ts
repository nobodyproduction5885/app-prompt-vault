import { expect, test } from "@playwright/test";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../src/domain/promptFragmentCorpus";
import { promptFragmentDigest } from "../../src/domain/promptFragments";

test.use({ baseURL: "http://127.0.0.1:1420", viewport: { width: 1280, height: 900 } });
const readOnly = PROMPT_FRAGMENT_STARTER_CORPUS.find((entry) => entry.id === "local/read-only-review")!;
const localHandoff = PROMPT_FRAGMENT_STARTER_CORPUS.find((entry) => entry.id === "local/local-handoff")!;

for (const mode of ["create", "edit"] as const) {
  test(`${mode}: ghost preview, explicit acceptance, undo, offline editing and durable provenance`, async ({ page, context }, testInfo) => {
    const failures: string[] = [];
    const writes: unknown[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    page.on("console", (message) => { if (["error", "warning"].includes(message.type())) failures.push(message.text()); });
    let prompt = {
      id: "autocomplete-fixture", slug: "autocomplete-fixture", title: "Autocomplete fixture", tags: [],
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      latestVersion: { id: "version-1", semanticVersion: "1.0.0", body: "Existing editable text.", updatedAt: "2026-01-01T00:00:00.000Z" },
    };
    // Synthetic HTTP adapter: never touch an owner database or an installed app.
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const isVersion = new URL(request.url()).pathname.endsWith("/versions");
      if (request.method() === "POST") {
        const input = request.postDataJSON() as { body: string; title?: string };
        writes.push(input);
        prompt = { ...prompt, title: input.title ?? prompt.title, latestVersion: { ...prompt.latestVersion, id: "version-2", body: input.body } };
        await route.fulfill({ json: { data: isVersion ? { version: prompt.latestVersion } : { prompt } } });
      } else {
        await route.fulfill({ json: { data: isVersion ? { versions: [prompt.latestVersion] } : { prompts: [prompt], tags: [] } } });
      }
    });
    await page.goto(mode === "create" ? "/create" : "/edit/autocomplete-fixture");
    await expect(page).toHaveTitle(/Prompt Vault/);
    await expect(page.getByRole("heading", { name: mode === "create" ? "New prompt" : "Edit prompt", exact: true })).toBeVisible();
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Autocomplete fixture");
    const input = page.getByRole("textbox", { name: "Prompt", exact: true });
    await page.getByRole("checkbox", { name: "Local fragment autocomplete" }).check();
    await input.fill("");
    await input.pressSequentially("Keep this line.\nread o");
    await expect(page.getByRole("button", { name: "Accept fragment" })).toBeVisible();
    await expect(input).toHaveValue("Keep this line.\nread o");
    await expect(page.locator(".prompt-autocomplete__ghost")).toContainText(readOnly.body);
    await page.screenshot({ path: testInfo.outputPath(`${mode}-ghost-desktop.png`), fullPage: true });
    await input.press("Escape");
    await expect(page.getByRole("button", { name: "Accept fragment" })).toHaveCount(0);
    await input.pressSequentially("n");
    await expect(page.getByRole("button", { name: "Accept fragment" })).toBeVisible();
    await context.setOffline(true);
    if (mode === "create") await input.press("Tab");
    else await page.getByRole("button", { name: "Accept fragment" }).click();
    await expect(input).toHaveValue(`Keep this line.\n${readOnly.body}`);
    expect(writes).toHaveLength(0);
    await input.press("Control+z");
    await expect(input).toHaveValue("Keep this line.\nread on");
    await input.press("Control+Shift+z");
    await expect(input).toHaveValue(`Keep this line.\n${readOnly.body}`);
    await input.pressSequentially("!");
    await input.press("Control+z");
    await expect(input).toHaveValue(`Keep this line.\n${readOnly.body}`);
    await input.press("Control+z");
    await expect(input).toHaveValue("Keep this line.\nread on");
    await input.fill("local han");
    await expect(page.locator(".prompt-autocomplete__suggestion")).toContainText("Local agent handoff");
    await page.setViewportSize({ width: 390, height: 844 });
    await input.scrollIntoViewIfNeeded();
    await expect(page.locator(".prompt-autocomplete__ghost")).toContainText(localHandoff.body);
    expect(await page.locator(".prompt-autocomplete").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${mode}-ghost-narrow.png`), fullPage: true });
    await input.press("Tab");
    await input.pressSequentially(" Owner edit.");
    await expect(input).toHaveValue(`${localHandoff.body} Owner edit.`);
    expect(writes).toHaveLength(0);
    await context.setOffline(false);
    await page.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }).click();
    await expect(page).toHaveURL("http://127.0.0.1:1420/");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ body: `${localHandoff.body} Owner edit.` });
    await page.goto("/edit/autocomplete-fixture");
    await expect(input).toHaveValue(`${localHandoff.body} Owner edit.`);
    await page.getByText(`Fragment history (${mode === "create" ? 1 : 2})`).click();
    await expect(page.getByText("local/local-handoff · v1.0.0 · accepted")).toBeVisible();
    await expect(page.locator(".prompt-autocomplete__history").getByText(promptFragmentDigest(localHandoff), { exact: true })).toBeVisible();
    if (mode === "edit") await expect(page.getByText("local/read-only-review · v1.0.0 · undone")).toBeVisible();
    await page.reload();
    await page.getByText(`Fragment history (${mode === "create" ? 1 : 2})`).click();
    await expect(page.getByText("local/local-handoff · v1.0.0 · accepted")).toBeVisible();
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    expect(failures).toEqual([]);
  });
}

test("ambiguity has no Tab default and proposed references never appear", async ({ page }) => {
  const alternatives = [
    { ...readOnly, id: "fixture/a", title: "Alternative A", triggers: ["shared phrase"] },
    { ...readOnly, id: "fixture/b", title: "Alternative B", triggers: ["shared phrase"] },
    { ...readOnly, id: "fixture/proposed", title: "Proposed reference", triggers: ["proposed standard"], provenance: { kind: "organization-standard", repository: "Nobodyworld/org-standards", fragmentId: "NW-FRAGMENT-0001", fragmentVersion: "1", fragmentDigest: "a".repeat(64), status: "proposed" } },
  ];
  const snapshot = { schema: "prompt-vault-autocomplete/1", enabled: true, records: alternatives.map((fragment) => ({ fragment, digest: promptFragmentDigest(fragment) })), disabledVersions: [], receipts: [] };
  await page.addInitScript((value) => localStorage.setItem("prompt-vault:autocomplete:v1", JSON.stringify(value)), snapshot);
  await page.goto("/create");
  const input = page.getByRole("textbox", { name: "Prompt", exact: true });
  await input.pressSequentially("shared ph");
  await expect(page.locator(".prompt-autocomplete__suggestion")).toContainText("Several fragments match");
  await input.press("Tab");
  await expect(input).toHaveValue("shared ph");
  await page.getByText("Alternative B · v1.0.0").click();
  await page.getByRole("button", { name: "Use Alternative B" }).click();
  await expect(input).toHaveValue(readOnly.body);
  await input.fill("proposed standard");
  await expect(page.getByRole("button", { name: "Accept fragment" })).toHaveCount(0);
  await expect(page.locator(".prompt-autocomplete__ghost")).toHaveCount(0);
});

test("a scrolled prompt keeps its inline preview visible and preserves earlier lines", async ({ page }) => {
  await page.goto("/create");
  await page.getByRole("checkbox", { name: "Local fragment autocomplete" }).check();
  const input = page.getByRole("textbox", { name: "Prompt", exact: true });
  const prefix = "Keep this earlier line.\n".repeat(30);
  await input.fill(`${prefix}read o`);
  await input.press("End");
  const ghost = page.locator(".prompt-autocomplete__ghost");
  await expect(ghost).toContainText(readOnly.body);
  const visible = await ghost.evaluate((element) => {
    const preview = element.getBoundingClientRect();
    const field = element.parentElement!.getBoundingClientRect();
    return preview.top >= field.top && preview.bottom <= field.bottom;
  });
  expect(visible).toBe(true);
  await input.press("Tab");
  await expect(input).toHaveValue(prefix + readOnly.body);
  await input.press("Control+z");
  await expect(input).toHaveValue(`${prefix}read o`);
});
