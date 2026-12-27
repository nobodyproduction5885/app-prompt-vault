import { expect, test } from "@playwright/test";

/**
 * Two real Microsoft Edge tabs share the SAME browser-local library and
 * independently observe revisions. The owner's installed Tauri/SQLite data
 * and HTTP backend are not accessed. No raw prompt contents go to GitHub.
 */
test.use({
  channel: "msedge",
  baseURL: "http://127.0.0.1:1420",
  viewport: { width: 1060, height: 800 },
});
test.setTimeout(120_000);
const storageKey = "prompt-vault:inMemoryStore:v1";
const sourceKey = "prompt-vault:browser-storage:v1";
const lockName = "prompt-vault:browser-local-library-write:v1";

test("an uncoordinated legacy writer can replace a newer snapshot while a Web Lock is held", async ({ context }) => {
  await context.addInitScript((key) => sessionStorage.setItem(key, "local"), sourceKey);
  const requests: string[] = [];
  await context.route("**/api/**", (route) => { requests.push(route.request().method()); return route.abort(); });
  const page = await context.newPage();
  for (const title of ["Legacy checkpoint", "Later cooperating save"]) {
    await page.goto("/create");
    await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(title);
    await page.getByRole("button", { name: "Save prompt" }).click();
    await expect(page).toHaveURL(/\/$/);
    if (title === "Legacy checkpoint") {
      await page.evaluate((key) => sessionStorage.setItem("synthetic-old-writer", localStorage.getItem(key)!), storageKey);
    }
  }
  const legacy = await context.newPage();
  await legacy.goto("/");
  const stale = await page.evaluate(() => sessionStorage.getItem("synthetic-old-writer"));
  expect(stale).toBeTruthy();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).prompts.length, storageKey)).toBe(2);
  await page.evaluate((name) => new Promise<void>((held) => {
    void navigator.locks.request(name, () => { held(); return new Promise<void>(() => {}); });
  }), lockName);
  // Model the older unconditional writer against only this synthetic profile.
  await legacy.evaluate(([key, bytes]) => localStorage.setItem(key, bytes), [storageKey, stale!] as const);
  await legacy.reload();
  expect(await legacy.evaluate((key) => localStorage.getItem(key), storageKey)).toBe(stale);
  await expect(legacy.getByText("Later cooperating save", { exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("two tabs refuse stale version saves and preserve both versions after reload", async ({
  context,
}) => {
  const apiRequests: string[] = [];
  await context.addInitScript((key) => {
    sessionStorage.setItem(key, "local");
  }, sourceKey);
  await context.route("**/api/**", (route) => {
    apiRequests.push(route.request().method());
    return route.abort("blockedbyclient");
  });

  const first = await context.newPage();
  await first.goto("/create");
  await expect(first.locator(".offline-banner")).toContainText("Browser-local library");
  await first.getByRole("textbox", { name: "Title", exact: true }).fill("Two-tab version isolation");
  await first.getByRole("textbox", { name: "Prompt", exact: true }).fill("Initial version");
  await first.getByRole("button", { name: "Save prompt" }).click();
  await expect(first).toHaveURL(/\/$/);

  const id = await first.evaluate((key) => {
    const raw = localStorage.getItem(key);
    const data = raw ? JSON.parse(raw) : null;
    if (!data || data.prompts.length !== 1) throw new Error("Synthetic source missing.");
    return data.prompts[0].id as string;
  }, storageKey);

  const second = await context.newPage();
  await Promise.all([
    first.goto("/edit/" + id),
    second.goto("/edit/" + id),
  ]);
  for (const page of [first, second]) {
    await expect(page.getByRole("heading", { name: "Edit prompt", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Prompt", exact: true }))
      .toHaveValue("Initial version");
  }

  await first.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Version committed by tab A");
  await first.getByRole("button", { name: "Save changes" }).click();
  await expect(first).toHaveURL(/\/$/);

  const beforeStale = await second.evaluate(
    (key) => localStorage.getItem(key), storageKey,
  );
  await second.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Stale version from tab B");
  await second.getByRole("button", { name: "Save changes" }).click();
  await expect(second.getByText(/Browser-local library changed in another tab/))
    .toBeVisible();
  expect(await second.evaluate((key) => localStorage.getItem(key), storageKey))
    .toBe(beforeStale);

  await second.reload();
  await expect(second.getByRole("textbox", { name: "Prompt", exact: true }))
    .toHaveValue("Version committed by tab A");
  await second.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Version committed by tab B after reload");
  await second.getByRole("button", { name: "Save changes" }).click();
  await expect(second).toHaveURL(/\/$/);

  const state = await second.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, storageKey);
  expect(state?.prompts).toHaveLength(1);
  expect(state.prompts[0].versions.map((v: { body: string }) => v.body)).toEqual([
    "Initial version", "Version committed by tab A", "Version committed by tab B after reload",
  ]);
  expect(apiRequests).toEqual([]);
});

test("a busy Web Lock refuses another tab's write rather than stealing ownership", async ({
  context,
}) => {
  const apiRequests: string[] = [];
  await context.addInitScript((key) => sessionStorage.setItem(key, "local"), sourceKey);
  await context.route("**/api/**", (route) => {
    apiRequests.push(route.request().method());
    return route.abort("blockedbyclient");
  });

  const writer = await context.newPage();
  const contender = await context.newPage();
  await writer.goto("/");
  await contender.goto("/create");
  await contender.getByRole("textbox", { name: "Title", exact: true })
    .fill("Busy tab refusal");
  await contender.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("No write without ownership");

  // Simulate a writer which is still alive and has the browser's real lock.
  // Never use a timeout or localStorage lease as evidence that it died.
  await writer.evaluate((name) => {
    const w = window as typeof window & {
      __pvHeld?: boolean;
      __pvRelease?: () => void;
    };
    void navigator.locks.request(name, { mode: "exclusive" }, () => {
      w.__pvHeld = true;
      return new Promise<void>((resolve) => { w.__pvRelease = resolve; });
    });
  }, lockName);
  await expect.poll(() => writer.evaluate(
    () => Boolean((window as typeof window & { __pvHeld?: boolean }).__pvHeld),
  )).toBe(true);

  const before = await contender.evaluate((key) => localStorage.getItem(key), storageKey);
  try {
    await contender.getByRole("button", { name: "Save prompt" }).click();
    await expect(contender.getByText(/Another Prompt Vault tab is saving/))
      .toBeVisible();
    expect(await contender.evaluate((key) => localStorage.getItem(key), storageKey))
      .toBe(before);
  } finally {
    await writer.evaluate(() => {
      const release = (window as typeof window & { __pvRelease?: () => void }).__pvRelease;
      release?.();
    });
  }

  // Releasing the actual lock permits the same unmodified draft to save.
  await expect.poll(() => writer.evaluate(async (name) => {
    const state = await navigator.locks.query();
    return !state.held?.some((lock) => lock.name === name);
  }, lockName)).toBe(true);
  await contender.getByRole("button", { name: "Save prompt" }).click();
  await expect(contender).toHaveURL(/\/$/);
  const data = await contender.evaluate((key) =>
    JSON.parse(localStorage.getItem(key) ?? "{}"), storageKey,
  );
  expect(data.prompts).toHaveLength(1);
  expect(data.prompts[0].latestVersion.body).toBe("No write without ownership");
  expect(apiRequests).toEqual([]);
});


test("closing a tab holding the browser lock releases it without deleting library bytes", async ({
  context,
}) => {
  const writes: string[] = [];
  await context.addInitScript((key) => {
    sessionStorage.setItem(key, "local");
  }, sourceKey);
  await context.route("**/api/**", (route) => {
    writes.push(route.request().url());
    return route.abort("blockedbyclient");
  });

  const owner = await context.newPage();
  const survivor = await context.newPage();
  await owner.goto("/");
  await survivor.goto("/create");

  await survivor.getByRole("textbox", { name: "Title", exact: true })
    .fill("Preserved after tab close");
  await survivor.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Synthetic source survives a terminated writer tab");

  const original = await survivor.evaluate((key) => localStorage.getItem(key), storageKey);
  await owner.evaluate((name) => {
    const w = window as typeof window & { __pvOwned?: boolean };
    void navigator.locks.request(name, { mode: "exclusive" }, () => {
      w.__pvOwned = true;
      // Deliberately unresolved; browser lifecycle, not a lease, releases it.
      return new Promise<void>(() => undefined);
    });
  }, lockName);

  await expect.poll(() => owner.evaluate(
    () => Boolean((window as typeof window & { __pvOwned?: boolean }).__pvOwned),
  )).toBe(true);

  await survivor.getByRole("button", { name: "Save prompt" }).click();
  await expect(survivor.getByText(/Another Prompt Vault tab is saving/))
    .toBeVisible();
  expect(await survivor.evaluate((key) => localStorage.getItem(key), storageKey))
    .toBe(original);

  // Closing the actual tab must release browser-owned locks. This is not
  // evidence about OS power loss, a frozen browser process, or legacy clients.
  await owner.close();
  await expect.poll(() => survivor.evaluate(async (name) => {
    const locks = await navigator.locks.query();
    return !locks.held?.some((lock) => lock.name === name);
  }, lockName)).toBe(true);

  await survivor.getByRole("button", { name: "Save prompt" }).click();
  await expect(survivor).toHaveURL(/\/$/);
  const persisted = await survivor.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, storageKey);
  expect(persisted?.prompts).toHaveLength(1);
  expect(persisted.prompts[0].latestVersion.body)
    .toBe("Synthetic source survives a terminated writer tab");
  expect(writes).toEqual([]);
});
