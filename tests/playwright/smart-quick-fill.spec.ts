import { expect, test } from "@playwright/test";

// This test uses the owner-installed Edge, an isolated test browser profile,
// and synthetic HTTP responses. No owner prompt database or live API writes.
test.use({ channel: "msedge", baseURL: "http://127.0.0.1:1420",
  viewport: { width: 1280, height: 900 } });

test("saved template Quick Fill keeps two slots independent and copies exact offline text", async ({ page, context }, info) => {
  const template = {
    id: "quick-fill-fixture", slug: "quick-fill-fixture", title: "Two-repository template",
    isFavorite: false, tags: [], category: "Work",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    latestVersion: {
      id: "fixture-version-1", semanticVersion: "1.0.0",
      updatedAt: "2026-01-01T00:00:00.000Z",
      body: "Compare {{subject_repo}} with {{tool_repo}}. {{tool_repo}} supports {{subject_repo}}.",
    },
  };
  const ordinary = { ...template, id: "plain-fixture", title: "Plain prompt",
    latestVersion: { ...template.latestVersion, id: "plain-version-1", body: "Unchanged raw prompt" } };
  const requests: string[] = [], pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    if (request.method() !== "GET") {
      requests.push(request.method() + " " + new URL(request.url()).pathname);
      await route.fulfill({ status: 405, json: { error: "read-only synthetic fixture" } });
      return;
    }
    await route.fulfill({ json: { data: { prompts: [template, ordinary], tags: [] } } });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:1420",
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Use template Two-repository template" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use template Plain prompt" })).toHaveCount(0);
  const actions = page.locator(".prompt-row__actions").filter({
    has: page.getByRole("button", { name: "Use template Two-repository template" }),
  });
  const assertSeparateActions = async (): Promise<void> => {
    await actions.scrollIntoViewIfNeeded();
    const rectangles = await actions.locator("button").evaluateAll((buttons) => buttons.map((button) => {
      const bounds = button.getBoundingClientRect();
      const topmost = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return {
        left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom,
        visibleAtCenter: topmost === button || button.contains(topmost),
        withinViewport: bounds.left >= 0 && bounds.right <= innerWidth,
      };
    }));
    expect(rectangles).toHaveLength(3);
    for (const [index, current] of rectangles.entries()) {
      expect(current.visibleAtCenter).toBe(true);
      expect(current.withinViewport).toBe(true);
      for (const other of rectangles.slice(index + 1)) {
        expect(current.right <= other.left || other.right <= current.left || current.bottom <= other.top || other.bottom <= current.top).toBe(true);
      }
    }
  };
  await assertSeparateActions();
  await page.screenshot({ path: info.outputPath("quick-fill-actions-desktop.png"), fullPage: false });
  await page.getByRole("button", { name: "Use template Two-repository template" }).click();

  const panel = page.getByRole("region", { name: "Quick Fill Two-repository template" });
  const subject = panel.getByRole("textbox", { name: "subject_repo" });
  const tool = panel.getByRole("textbox", { name: "tool_repo" });
  const preview = panel.getByRole("textbox", { name: "Filled prompt preview" });
  const copy = panel.getByRole("button", { name: "Copy filled prompt" });

  await expect(copy).toBeDisabled();
  await subject.fill("Nobodyworld/dev-dependency-governor");
  await tool.fill("Nobodyworld/demo-command-tools");
  const first = "Compare Nobodyworld/dev-dependency-governor with Nobodyworld/demo-command-tools. Nobodyworld/demo-command-tools supports Nobodyworld/dev-dependency-governor.";
  await expect(preview).toHaveValue(first);
  await tool.fill("Nobodyworld/demo-workflow");
  const second = "Compare Nobodyworld/dev-dependency-governor with Nobodyworld/demo-workflow. Nobodyworld/demo-workflow supports Nobodyworld/dev-dependency-governor.";
  await expect(subject).toHaveValue("Nobodyworld/dev-dependency-governor");
  await expect(preview).toHaveValue(second);

  await context.setOffline(true);
  await copy.click();
  await expect(panel.getByText("Filled prompt copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(second);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertSeparateActions();
  await page.screenshot({ path: info.outputPath("quick-fill-actions-mobile.png"), fullPage: false });
  await panel.getByRole("button", { name: "Close Quick Fill" }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Use template Two-repository template" }).click();
  await expect(panel).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("quick-fill-narrow.png"), fullPage: false });
  await context.setOffline(false);
  await page.getByRole("button", { name: "Edit prompt Two-repository template" }).click();
  await expect(page).toHaveURL(/\/edit\/quick-fill-fixture$/);
  await expect(page.getByRole("heading", { name: "Edit prompt", exact: true })).toBeVisible();
  expect(requests).toEqual([]);
  expect(pageErrors).toEqual([]);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
});

test("Quick Fill saved choices restore and swap independent slots without prompt writes", async ({ page, context }, info) => {
  const subject = "Nobodyworld/dev-dependency-governor";
  const tool = "Nobodyworld/demo-command-tools";
  const alternative = "Nobodyworld/demo-workflow";
  const template = {
    id: "saved-choice-fixture", slug: "saved-choice-fixture", title: "Saved choice template",
    isFavorite: false, tags: [], category: "Work",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    latestVersion: {
      id: "saved-choice-version", semanticVersion: "1.0.0",
      updatedAt: "2026-01-01T00:00:00.000Z",
      body: "Compare {{subject_repo}} with {{tool_repo}}. {{tool_repo}} supports {{subject_repo}}.",
    },
  };
  const writes: string[] = [], pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + new URL(request.url()).pathname);
      await route.fulfill({ status: 405, json: { error: "synthetic read-only fixture" } });
      return;
    }
    await route.fulfill({ json: { data: { prompts: [template], tags: [] } } });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:1420",
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Use template Saved choice template" }).click();
  const panel = page.getByRole("region", { name: "Quick Fill Saved choice template" });
  const subjectInput = panel.getByRole("textbox", { name: "subject_repo" });
  const toolInput = panel.getByRole("textbox", { name: "tool_repo" });
  const preview = panel.getByRole("textbox", { name: "Filled prompt preview" });

  await subjectInput.fill(subject);
  await panel.getByRole("button", { name: "Remember repository for subject_repo" }).click();
  await toolInput.fill(tool);
  await panel.getByRole("button", { name: "Remember repository for tool_repo" }).click();
  await toolInput.fill(alternative);
  await panel.getByRole("button", { name: "Remember repository for tool_repo" }).click();
  await panel.getByRole("button", { name: `Use saved ${tool} for tool_repo` }).click();
  await expect(toolInput).toHaveValue(tool);
  await panel.getByRole("searchbox", { name: "Find saved repositories for tool_repo" }).fill("workflow");
  await panel.getByRole("button", { name: `Use saved ${alternative} for tool_repo` }).click();
  const expected = `Compare ${subject} with ${alternative}. ${alternative} supports ${subject}.`;
  await expect(subjectInput).toHaveValue(subject);
  await expect(toolInput).toHaveValue(alternative);
  await expect(preview).toHaveValue(expected);
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.scrollIntoViewIfNeeded();
  for (const slot of await panel.locator(".library-quick-fill__slot").all()) {
    const box = await slot.boundingBox();
    expect(box, "each independent slot needs visible geometry").not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(391);
  }
  await expect(panel.getByRole("searchbox", { name: "Find saved repositories for tool_repo" }))
    .toHaveAttribute("data-feedback-redact");
  await page.screenshot({ path: info.outputPath("saved-choice-narrow.png"), fullPage: false });

  await page.reload();
  await page.getByRole("button", { name: "Use template Saved choice template" }).click();
  await expect(panel.getByRole("textbox", { name: "subject_repo" })).toHaveValue(subject);
  await expect(panel.getByRole("textbox", { name: "tool_repo" })).toHaveValue(alternative);
  await expect(panel.getByRole("textbox", { name: "Filled prompt preview" })).toHaveValue(expected);
  const stored = await page.evaluate(() => localStorage.getItem("prompt-vault:quick-fill-choices:v1"));
  expect(stored).toContain(alternative);
  expect(stored).not.toContain(template.latestVersion.body);
  await context.setOffline(true);
  await panel.getByRole("button", { name: "Copy filled prompt" }).click();
  await expect(panel.getByText("Filled prompt copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  expect(writes).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("portfolio Quick Fill imports, finds and copies independent choices without prompt writes", async ({ page, context }, info) => {
  const template = {
    id: "portfolio-choice-fixture", slug: "portfolio-choice-fixture", title: "Portfolio template",
    isFavorite: false, tags: [], category: "Work",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    latestVersion: { id: "portfolio-version", semanticVersion: "1.0.0",
      updatedAt: "2026-01-01T00:00:00.000Z", body: "Compare {{subject_repo}}\nwith {{tool_repo}}." },
  };
  const writes: string[] = [], errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") {
      writes.push(route.request().method());
      await route.fulfill({ status: 405, json: { error: "synthetic read-only fixture" } });
    } else await route.fulfill({ json: { data: { prompts: [template], tags: [] } } });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://127.0.0.1:1420" });
  await page.goto("/");
  await page.getByRole("button", { name: "Use template Portfolio template" }).click();
  const panel = page.getByRole("region", { name: "Quick Fill Portfolio template" });
  const names = Array.from({ length: 512 }, (_, i) => `Fixture/repo-${String(i).padStart(3, "0")}`);
  const opener = panel.getByText("Import repository names", { exact: true });
  await opener.focus();
  await opener.press("f");
  await opener.press("Enter");
  const importer = panel.getByRole("textbox", { name: "Repository names to import" });
  await importer.fill(names.join("\n") + "\nfixture/REPO-001\ninvalid name");
  await panel.getByRole("button", { name: "Preview import" }).click();
  await expect(panel.getByRole("button", { name: "Add reviewed repositories" })).toBeDisabled();
  await expect(panel.getByText("Invalid lines: 514.")).toBeVisible();
  await importer.fill(names.join("\n") + "\nfixture/REPO-001");
  await panel.getByRole("button", { name: "Preview import" }).click();
  await expect(panel.getByText("512 new; 1 duplicates; 0 invalid.")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("prompt-vault:quick-fill-choices:v1"))).toBeNull();
  await panel.getByRole("button", { name: "Add reviewed repositories" }).click();
  await expect(panel.getByText("512 of 512 repository names saved.")).toBeVisible();
  const subject = panel.getByRole("textbox", { name: "subject_repo" });
  await expect(subject).toBeFocused();
  await opener.click();
  const tool = panel.getByRole("textbox", { name: "tool_repo" });
  const next = panel.getByRole("button", { name: "Next repositories for subject_repo" });
  await next.focus();
  await next.press("Enter");
  await expect(panel.getByRole("button", { name: `Use saved ${names[8]} for subject_repo` })).toBeVisible();
  const subjectSearch = panel.getByRole("searchbox", { name: "Find saved repositories for subject_repo" });
  await subjectSearch.fill("511");
  await subjectSearch.press("Tab");
  const subjectChoice = panel.getByRole("button", { name: `Use saved ${names[511]} for subject_repo` });
  await expect(subjectChoice).toBeFocused();
  await subjectChoice.press("Enter");
  await expect(subject).toBeFocused();
  await expect(subject).toHaveValue(names[511]);
  await expect(tool).toHaveValue("");
  await panel.getByRole("searchbox", { name: "Find saved repositories for tool_repo" }).fill("400");
  await panel.getByRole("button", { name: `Use saved ${names[400]} for tool_repo` }).click();
  const lines = [`Compare ${names[511]}`, `with ${names[400]}.`];
  const expected = lines.join(process.platform === "win32" ? "\r\n" : "\n");
  const preview = panel.getByRole("textbox", { name: "Filled prompt preview" });
  // Textarea.value exposes LF for display. Its underlying text retains the reviewed line endings.
  await expect(preview).toHaveValue(lines.join("\n"));
  await expect(preview).toHaveJSProperty("defaultValue", expected);
  await page.reload();
  await page.getByRole("button", { name: "Use template Portfolio template" }).click();
  await expect(subject).toHaveValue(names[511]);
  await expect(tool).toHaveValue(names[400]);
  await expect(preview).toHaveJSProperty("defaultValue", expected);
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole("searchbox", { name: "Find repositories to manage" }).fill("511");
  await expect(panel.getByRole("button", { name: `Pin ${names[511]}` })).toBeVisible();
  await panel.getByRole("button", { name: `Pin ${names[511]}` }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("portfolio-quick-fill-narrow.png"), fullPage: false });
  await context.setOffline(true);
  await panel.getByRole("button", { name: "Copy filled prompt" }).click();
  await expect(panel.getByText("Filled prompt copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
