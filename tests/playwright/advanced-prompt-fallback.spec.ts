import { expect, test } from "@playwright/test";

/** A separate Edge spec: unlike Advanced's local-mode acceptance this one
 * deliberately selects HTTP before page initialization and fails search
 * requests, without a competing browser-local addInitScript fixture.
 */
test.use({ channel: "msedge", baseURL: "http://127.0.0.1:1420" });

test("Advanced HTTP-error fallback shares Library filters and preserves project scope", async ({
  page,
}) => {
  const now = "2026-10-30T00:00:00.000Z";
  const prompts = [
    {
      id: "p-description", slug: "description", title: "Quarterly memo",
      description: "  FINANCE ANALYSIS  ", category: "Work", tags: ["reporting"],
      isFavorite: false, rating: null, createdAt: now, updatedAt: now,
      latestVersion: { id: "v-1", semanticVersion: "1.0.0", body: "one",
        createdAt: now, updatedAt: now },
    },
    {
      id: "p-other", slug: "other", title: "Personal note",
      description: "Unrelated", category: "Personal", tags: ["notes"],
      isFavorite: false, rating: null, createdAt: now, updatedAt: now,
      latestVersion: { id: "v-2", semanticVersion: "1.0.0", body: "two",
        createdAt: now, updatedAt: now },
    },
  ];

  const requests: string[] = [];
  await page.addInitScript(() => {
    sessionStorage.setItem("prompt-vault:browser-storage:v1", "http");
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    requests.push(request.method() + " " + request.url());
    if (request.method() !== "GET") return route.abort("blockedbyclient");
    const url = new URL(request.url());
    if (url.pathname === "/api/prompts" && url.searchParams.has("page")) {
      if (["text", "tags", "category", "projectTagId"].some((key) =>
        url.searchParams.has(key))) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "OFFLINE", message: "Synthetic search failure" },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: { prompts } }),
      });
    }
    return route.abort("blockedbyclient");
  });

  await page.goto("/advanced");
  await expect(page.locator(".offline-banner")).toContainText("HTTP library is active.");
  const sourceBytes = await page.evaluate(
    () => localStorage.getItem("prompt-vault:inMemoryStore:v1"),
  );
  const matching = page.getByRole("button", { name: "Copy prompt Quarterly memo" });
  const unrelated = page.getByRole("button", { name: "Copy prompt Personal note" });
  await expect(matching).toBeVisible();
  await expect(unrelated).toBeVisible();

  await page.locator('[data-feedback-id="prompt-vault.advanced.search"]')
    .fill("  finance ANALYSIS  ");
  await expect(matching).toBeVisible();
  await expect(unrelated).toHaveCount(0);

  // Project-tag scoped queries cannot be recreated from unscoped local data.
  // Return nothing rather than accidentally offering cross-project selections.
  await page.locator('[data-feedback-id="prompt-vault.advanced.filters.project-tag"]')
    .fill("synthetic-project-tag");
  await expect(matching).toHaveCount(0);

  await page.locator('[data-feedback-id="prompt-vault.advanced.filters.project-tag"]')
    .fill("");
  await expect(matching).toBeVisible();
  await expect(unrelated).toHaveCount(0);
  expect(requests.some((url) => url.includes("text="))).toBe(true);
  expect(requests.every((url) => url.startsWith("GET "))).toBe(true);
  expect(await page.evaluate(
    () => localStorage.getItem("prompt-vault:inMemoryStore:v1"),
  )).toBe(sourceBytes);
});
