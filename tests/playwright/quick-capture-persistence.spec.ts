import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

/**
 * Real installed-Edge-channel UI + real browser-local adapter, never the owner's
 * Tauri database or HTTP library. Playwright supplies an isolated browser profile.
 * Unlike HTTP-fixture specs, successful Create/Edit writes must survive reload.
 */
test.use({
  channel: "msedge",
  baseURL: "http://127.0.0.1:1420",
  viewport: { width: 1100, height: 840 },
});
test.setTimeout(120_000);

const STORAGE_KEY = "prompt-vault:inMemoryStore:v1";
const SOURCE_KEY = "prompt-vault:browser-storage:v1";
const SUBJECT = "Nobodyworld/app-prompt-vault";
const TOOL = "Nobodyworld/demo-command-tools";
const REPLACEMENT_TOOL = "Nobodyworld/demo-workflow";

/** Dispatch actual browser DragEvents with a FileList, not a file-input change. */
async function dropBrowserFiles(
  page: Page,
  entries: readonly { name: string; body: string }[],
): Promise<{ overPrevented: boolean; dropPrevented: boolean }> {
  return page.evaluate((files) => {
    const target = document.querySelector<HTMLElement>(
      '[aria-label="Quick capture prompt text"]',
    );
    if (!target) throw new Error("Quick capture drop target is missing.");
    const transfer = new DataTransfer();
    for (const file of files) {
      transfer.items.add(new File([file.body], file.name, { type: "text/markdown" }));
    }
    const over = new DragEvent("dragover", {
      bubbles: true, cancelable: true, dataTransfer: transfer,
    });
    const drop = new DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer: transfer,
    });
    target.dispatchEvent(over);
    target.dispatchEvent(drop);
    return { overPrevented: over.defaultPrevented, dropPrevented: drop.defaultPrevented };
  }, entries);
}

function occurrences(body: string, value: string): number[] {
  const offsets: number[] = [];
  let from = 0;
  for (;;) {
    const at = body.indexOf(value, from);
    if (at === -1) return offsets;
    offsets.push(at);
    from = at + value.length;
  }
}

async function useIsolatedLocalSource(page: Page): Promise<string[]> {
  // Runs before Prompt Vault captures its once-per-page browser-source choice.
  await page.addInitScript((sourceKey) => {
    sessionStorage.setItem(sourceKey, "local");
  }, SOURCE_KEY);
  const apiRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    const request = route.request();
    apiRequests.push(request.method() + " " + new URL(request.url()).pathname);
    // Fail closed if any product path accidentally contacts a real HTTP API.
    return route.abort("blockedbyclient");
  });
  return apiRequests;
}

test("browser File drop, reviewed slots, durable Save/reload, two-slot copy, version and backup", async ({
  page, context,
}, testInfo) => {
  const apiRequests = await useIsolatedLocalSource(page);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:1420",
  });

  const title = "Cross-repository capture";
  const raw = "# " + title + "\nCompare " + SUBJECT + " with " + TOOL +
    ".\nLater, " + TOOL + " supports " + SUBJECT + ".\n";
  const reviewed = raw.replaceAll(SUBJECT, "{{subject_repo}}")
    .replaceAll(TOOL, "{{tool_repo}}");

  await page.goto("/create");
  await expect(page.locator(".offline-banner"))
    .toContainText("Browser-local library is active");
  const drag = await dropBrowserFiles(page, [
    { name: "reviewed-prompt.md", body: raw },
  ]);
  expect(drag).toEqual({ overPrevented: true, dropPrevented: true });
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true }))
    .toHaveValue(raw);
  await expect(page.getByRole("textbox", { name: "Title", exact: true }))
    .toHaveValue(title);

  // A reviewed draft must not be treated as a saved prompt.
  const beforeSave = await page.evaluate((key) => {
    const rawStore = localStorage.getItem(key);
    return rawStore ? JSON.parse(rawStore).prompts.length as number : 0;
  }, STORAGE_KEY);
  expect(beforeSave).toBe(0);

  await page.getByRole("button", { name: "Review repository mentions" }).click();
  for (const [name, slot] of [
    [SUBJECT, "subject_repo"], [TOOL, "tool_repo"],
  ] as const) {
    const offsets = occurrences(raw, name);
    expect(offsets).toHaveLength(2);
    for (const offset of offsets) {
      await page.getByRole("combobox", { name: "Bind occurrence at " + offset })
        .selectOption(slot);
    }
  }
  await expect(page.getByRole("textbox", { name: "Reviewed full template preview" }))
    .toHaveValue(reviewed);
  await page.getByRole("button", { name: "Apply reviewed template to draft" }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true }))
    .toHaveValue(reviewed);

  await page.getByRole("button", { name: "Save prompt" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Use template " + title }))
    .toBeVisible();

  // The app's actual local-storage adapter, not mocked POST responses, wrote it.
  await page.reload();
  await expect(page.getByRole("button", { name: "Use template " + title }))
    .toBeVisible();
  const stored = await page.evaluate((key) => {
    const rawStore = localStorage.getItem(key);
    return rawStore ? JSON.parse(rawStore) : null;
  }, STORAGE_KEY);
  expect(stored?.prompts).toHaveLength(1);
  expect(stored.prompts[0].latestVersion.body).toBe(reviewed);
  expect(stored.prompts[0].versions).toHaveLength(1);

  await page.getByRole("button", { name: "Use template " + title }).click();
  const panel = page.getByRole("region", { name: "Quick Fill " + title });
  const subject = panel.getByRole("textbox", { name: "subject_repo" });
  const tool = panel.getByRole("textbox", { name: "tool_repo" });
  const preview = panel.getByRole("textbox", { name: "Filled prompt preview" });

  await subject.fill(SUBJECT);
  await panel.getByRole("button", { name: "Remember repository for subject_repo" })
    .click();
  await tool.fill(TOOL);
  await panel.getByRole("button", { name: "Remember repository for tool_repo" })
    .click();
  await tool.fill(REPLACEMENT_TOOL);
  await panel.getByRole("button", { name: "Remember repository for tool_repo" })
    .click();
  await panel.getByRole("button", { name: "Use saved " + TOOL + " for tool_repo" })
    .click();
  await expect(subject).toHaveValue(SUBJECT);
  await expect(tool).toHaveValue(TOOL);
  await panel.getByRole("button", { name: "Use saved " + REPLACEMENT_TOOL + " for tool_repo" })
    .click();

  const filled = reviewed.replaceAll("{{subject_repo}}", SUBJECT)
    .replaceAll("{{tool_repo}}", REPLACEMENT_TOOL);
  await expect(subject).toHaveValue(SUBJECT);
  await expect(tool).toHaveValue(REPLACEMENT_TOOL);
  await expect(preview).toHaveValue(filled);
  await page.screenshot({ path: testInfo.outputPath("local-quick-fill.png") });
  await context.setOffline(true);
  await panel.getByRole("button", { name: "Copy filled prompt" }).click();
  await expect(panel.getByText("Filled prompt copied.")).toBeVisible();
  // On Windows the clipboard's native Unicode-text representation may use
  // CRLF even though the inspected DOM preview uses LF. Permit precisely this
  // platform transformation; no added/missing content or other whitespace.
  const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
  expect([filled, filled.replaceAll("\n", "\r\n")]).toContain(clipboardText);
  await context.setOffline(false);

  // A second user edit must add a version without overwriting the original.
  await panel.getByRole("button", { name: "Close Quick Fill" }).click();
  await page.getByRole("button", { name: "Edit prompt " + title }).click();
  await expect(page.getByRole("heading", { name: "Edit prompt", exact: true }))
    .toBeVisible();
  const updated = reviewed + "\nAdditional reviewed context.\n";
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(updated);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.reload();

  const versioned = await page.evaluate((key) => {
    const rawStore = localStorage.getItem(key);
    return rawStore ? JSON.parse(rawStore) : null;
  }, STORAGE_KEY);
  expect(versioned?.prompts).toHaveLength(1);
  expect(versioned.prompts[0].versions.map((v: { body: string }) => v.body))
    .toEqual([reviewed, updated]);
  expect(versioned.prompts[0].latestVersion.body).toBe(updated);

  await page.goto("/settings");
  await expect(page.locator(".storage-selection strong"))
    .toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export verified backup 2.0" }).click();
  const download = await downloadPromise;
  const filePath = await download.path();
  if (!filePath) throw new Error("Verified backup download is missing.");
  const backup = JSON.parse(await readFile(filePath, "utf8"));
  expect(backup.summary).toEqual({ promptCount: 1, versionCount: 2 });
  expect(backup.prompts[0].versions.map((v: { body: string }) => v.body))
    .toEqual([reviewed, updated]);
  expect(apiRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("browser drop rejects multiple/unsupported files and preserves an unconfirmed draft", async ({
  page,
}) => {
  const apiRequests = await useIsolatedLocalSource(page);
  await page.goto("/create");
  const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
  const original = "Keep this unsaved draft.";
  await editor.fill(original);

  const multiple = await dropBrowserFiles(page, [
    { name: "first.md", body: "# First" },
    { name: "second.md", body: "# Second" },
  ]);
  expect(multiple).toEqual({ overPrevented: true, dropPrevented: true });
  await expect(page.getByText("Drop one .txt or .md file at a time."))
    .toBeVisible();
  await expect(editor).toHaveValue(original);

  await dropBrowserFiles(page, [
    { name: "not-a-prompt.json", body: '{"unsafe":true}' },
  ]);
  await expect(page.getByText("Choose a .txt, .md or .markdown file."))
    .toBeVisible();
  await expect(editor).toHaveValue(original);

  let confirmations = 0;
  page.once("dialog", async (dialog) => {
    confirmations++;
    expect(dialog.message()).toContain("Replace the current unsaved draft");
    await dialog.dismiss();
  });
  await dropBrowserFiles(page, [
    { name: "replacement.md", body: "# Replacement\n" },
  ]);
  await expect.poll(() => confirmations).toBe(1);
  await expect(editor).toHaveValue(original);

  const persisted = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);
  expect(persisted).toBeNull();
  expect(apiRequests).toEqual([]);
});
