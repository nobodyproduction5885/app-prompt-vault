import { expect, test } from "@playwright/test";

/**
 * Opt-in crash acceptance for #134. This runs only in a Playwright-owned Edge
 * browser context with synthetic browser-local records. It never connects to
 * the native/installed Prompt Vault database or a live HTTP API.
 *
 * Launch explicitly with NW_PV_RENDERER_CRASH_ACCEPTANCE=1. Page.crash is an
 * experimental Chromium CDP method, so an unsupported method or missing crash
 * event MUST fail this test rather than be mistaken for a successful tab close.
 */
test.use({
  channel: "msedge",
  baseURL: "http://127.0.0.1:1420",
  viewport: { width: 1060, height: 800 },
});
test.setTimeout(120_000);
test.skip(
  process.env.NW_PV_RENDERER_CRASH_ACCEPTANCE !== "1",
  "Requires deliberate disposable Edge renderer-crash acceptance opt-in.",
);

const libraryKey = "prompt-vault:inMemoryStore:v1";
const sourceKey = "prompt-vault:browser-storage:v1";
const lockName = "prompt-vault:browser-local-library-write:v1";

test("a crashed Edge renderer releases its Web Lock and preserves committed library bytes", async ({
  context,
}) => {
  const requests: string[] = [];
  await context.addInitScript((key) => {
    sessionStorage.setItem(key, "local");
  }, sourceKey);
  await context.route("**/api/**", (route) => {
    requests.push(route.request().method());
    return route.abort("blockedbyclient");
  });

  // Establish a genuinely committed synthetic record before acquiring the lock.
  const setup = await context.newPage();
  await setup.goto("/create");
  await expect(setup.locator(".offline-banner")).toContainText("Browser-local library");
  await setup.getByRole("textbox", { name: "Title", exact: true })
    .fill("Committed synthetic baseline");
  await setup.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Committed bytes must survive renderer crash");
  await setup.getByRole("button", { name: "Save prompt" }).click();
  await expect(setup).toHaveURL(/\/$/);
  const beforeCrash = await setup.evaluate((key) => localStorage.getItem(key), libraryKey);
  expect(beforeCrash).toBeTruthy();
  const baseline = JSON.parse(beforeCrash!) as {
    prompts: Array<{ id: string; latestVersion: { body: string } }>;
  };
  expect(baseline.prompts).toHaveLength(1);

  const owner = await context.newPage();
  const contender = await context.newPage();
  await owner.goto("/");
  await contender.goto("/create");
  await contender.getByRole("textbox", { name: "Title", exact: true })
    .fill("Explicit post-crash retry");
  await contender.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("New intent must wait until lock is released");

  // Hold the *real* origin-wide lock without any timeout-based lease.
  await owner.evaluate((name) => {
    const w = window as typeof window & { __pvCrashLockHeld?: boolean };
    void navigator.locks.request(name, { mode: "exclusive" }, () => {
      w.__pvCrashLockHeld = true;
      return new Promise<void>(() => undefined);
    });
  }, lockName);
  await expect.poll(() => owner.evaluate(
    () => Boolean((window as typeof window & { __pvCrashLockHeld?: boolean })
      .__pvCrashLockHeld),
  )).toBe(true);

  await contender.getByRole("button", { name: "Save prompt" }).click();
  await expect(contender.getByText(/Another Prompt Vault tab is saving/))
    .toBeVisible();
  expect(await contender.evaluate((key) => localStorage.getItem(key), libraryKey))
    .toBe(beforeCrash);

  // Page.close() is NOT a renderer crash. Require the actual Playwright event.
  // Page.crash may never acknowledge once its renderer dies, so its response
  // cannot gate recovery. A rejected/unsupported command without a crash event
  // still fails the event wait; it can never qualify as a successful tab close.
  const cdp = await context.newCDPSession(owner);
  const crashed = owner.waitForEvent("crash", { timeout: 15_000 });
  void cdp.send("Page.crash").catch(() => undefined);
  await crashed;
  // Context teardown owns disposal; detach itself sends IPC to the dead renderer.
  await test.info().attach("renderer-crash-event", {
    body: JSON.stringify({ event: "crash", operation: "Page.crash" }),
    contentType: "application/json",
  });

  // Open a fresh renderer within the same isolated browser context. This
  // tolerates other same-site tabs sharing the crashed renderer process.
  const recovered = await context.newPage();
  await recovered.goto("/create");
  await expect(recovered.locator(".offline-banner"))
    .toContainText("Browser-local library");
  await expect.poll(() => recovered.evaluate(async (name) => {
    const state = await navigator.locks.query();
    return !state.held?.some((lock) => lock.name === name);
  }, lockName)).toBe(true);

  // A crashed writer is not permission to overwrite the last valid snapshot.
  const recoveredBytes = await recovered.evaluate(
    (key) => localStorage.getItem(key), libraryKey,
  );
  expect(recoveredBytes).toBe(beforeCrash);
  await recovered.getByRole("textbox", { name: "Title", exact: true })
    .fill("Explicit post-crash retry");
  await recovered.getByRole("textbox", { name: "Prompt", exact: true })
    .fill("New intent must wait until lock is released");
  await recovered.getByRole("button", { name: "Save prompt" }).click();
  await expect(recovered).toHaveURL(/\/$/);

  const after = await recovered.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, libraryKey);
  expect(after.prompts).toHaveLength(2);
  expect(after.prompts.find((item: { id: string }) =>
    item.id === baseline.prompts[0].id)?.latestVersion.body)
    .toBe("Committed bytes must survive renderer crash");
  expect(after.prompts.some((item: { latestVersion: { body: string } }) =>
    item.latestVersion.body === "New intent must wait until lock is released"))
    .toBe(true);
  expect(requests).toEqual([]);
  await test.info().attach("renderer-crash-acceptance", {
    body: JSON.stringify({
      browserVersion: context.browser()?.version(),
      crashEventObserved: true,
      lockReleased: true,
      committedBytesPreserved: recoveredBytes === beforeCrash,
      preCrashPromptCount: baseline.prompts.length,
      postSavePromptCount: after.prompts.length,
      deliberateSaveSucceeded: true,
      httpApiRequestCount: requests.length,
    }),
    contentType: "application/json",
  });
});
