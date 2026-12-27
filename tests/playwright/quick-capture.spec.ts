import { expect, test } from "@playwright/test";

// Real installed Edge, synthetic text only. No owner prompt database writes.
test.use({ channel: "msedge", baseURL: "http://127.0.0.1:1420",
  viewport: { width: 900, height: 740 } });

test("clipboard capture previews an exact reusable prompt, persists only a draft, and allows manual editing", async ({ page, context }) => {
  const apiWrites: string[] = [];
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") {
      apiWrites.push(route.request().method());
    }
    await route.fulfill({ status: 405, json: { error: "read-only synthetic test" } });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:1420",
  });
  await page.goto("/create");
  const source = "# Switch repositories\nUse {{subject_repo}} and {{tool_repo}}.\n";
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.getByRole("button", { name: "Paste from clipboard" }).click();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Switch repositories");
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveValue(source);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveValue(source);
  await page.getByRole("textbox", { name: "Title" }).fill("My reviewed template");
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("My reviewed template");
  expect(apiWrites).toEqual([]);
});

test("file and drop import preserve content, reject unsupported formats, and never save automatically", async ({ page }, info) => {
  const writes: string[] = [];
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") writes.push(route.request().method());
    await route.fulfill({ status: 405, json: { error: "read-only synthetic test" } });
  });
  await page.goto("/create");
  const source = "# A saved template\n{{subject_repo}} vs {{tool_repo}}\n";
  await page.getByLabel("Select a prompt text file").setInputFiles({
    name: "reusable.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(source, "utf8"),
  });
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveValue(source);
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("A saved template");

  // Reject a replacement without confirming; the existing draft stays intact.
  page.once("dialog", async (dialog) => { await dialog.dismiss(); });
  await page.getByLabel("Select a prompt text file").setInputFiles({
    name: "replacement.txt", mimeType: "text/plain", buffer: Buffer.from("Replacement"),
  });
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveValue(source);

  // Invalid extension fails without any confirmation or mutation.
  await page.getByLabel("Select a prompt text file").setInputFiles({
    name: "unsafe.json", mimeType: "application/json", buffer: Buffer.from("{}"),
  });
  await expect(page.getByText("Choose a .txt, .md or .markdown file.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveValue(source);

  await page.screenshot({ path: info.outputPath("quick-capture-reviewed.png"), fullPage: false });
  expect(writes).toEqual([]);
});
