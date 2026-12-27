import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";

const library = "prompt-vault:inMemoryStore:v1";
const lock = "prompt-vault:browser-local-library-write:v1";
const origin = "http://127.0.0.1:1420";
test.skip(process.env.NW_PV_BROWSER_CRASH_ACCEPTANCE !== "1",
  "Requires a disposable persistent Edge profile and deliberate browser-process termination.");
test.setTimeout(120_000);

test("whole-browser death releases the lock and permits a deliberate save on restart", async ({}, info) => {
  const profile = info.outputPath("browser-death-profile");
  const api: string[] = [];
  async function confine(ctx: BrowserContext): Promise<void> {
    ctx.setDefaultTimeout(15_000);
    await ctx.addInitScript(() => sessionStorage.setItem("prompt-vault:browser-storage:v1", "local"));
    await ctx.route("**/api/**", (route) => { api.push(route.request().method()); return route.abort(); });
  }
  async function launch(): Promise<BrowserContext> {
    const ctx = await chromium.launchPersistentContext(profile, { channel: "msedge", baseURL: origin });
    await confine(ctx);
    return ctx;
  }
  // A cleanly checkpointed baseline makes the durability window explicit.
  let ctx = await launch();
  try {
    let page = await ctx.newPage();
    await page.goto("/create");
    await expect(page.locator(".offline-banner")).toContainText("Browser-local library");
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Checkpoint");
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Synthetic checkpoint");
    await page.getByRole("button", { name: "Save prompt" }).click();
    await expect(page).toHaveURL(origin + "/");
    const checkpoint = await page.evaluate((key) => localStorage.getItem(key), library);
    expect(JSON.parse(checkpoint!).prompts).toHaveLength(1);
    await ctx.close();

    // Own the exact process handle so termination cannot select another Edge session.
    const executable = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
      .filter((folder): folder is string => Boolean(folder))
      .map((folder) => join(folder, "Microsoft", "Edge", "Application", "msedge.exe")).find(existsSync);
    if (!executable) throw new Error("Installed Microsoft Edge is required for the process-death check.");
    const child = spawn(executable, [`--user-data-dir=${profile}`, "--headless=new", "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking", "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1", "about:blank"], { windowsHide: true, stdio: "ignore" });
    const exited = once(child, "exit");
    try {
      const portFile = join(profile, "DevToolsActivePort");
      await expect.poll(() => existsSync(portFile)).toBe(true);
      const [port, endpoint] = (await readFile(portFile, "utf8")).trim().split(/\r?\n/);
      expect(port).toMatch(/^\d+$/);
      expect(endpoint).toMatch(/^\/devtools\/browser\/[\w-]+$/);
      const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, { timeout: 10_000 });
      ctx = browser.contexts()[0];
      await confine(ctx);
      page = await ctx.newPage();
      await page.goto(origin + "/create");
      expect(await page.evaluate((key) => localStorage.getItem(key), library)).toBe(checkpoint);
      await page.evaluate((name) => new Promise<void>((held) => {
        void navigator.locks.request(name, () => { held(); return new Promise<void>(() => {}); });
      }), lock);
      await page.getByRole("textbox", { name: "Title", exact: true }).fill("Uncommitted intent");
      await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Must not appear in the library");
      await page.getByRole("button", { name: "Save prompt" }).click();
      await expect(page.getByText(/Another Prompt Vault tab is saving/)).toBeVisible();
      expect(child.kill("SIGKILL")).toBe(true);
      await exited;
      await expect.poll(() => browser.isConnected(), { timeout: 12_000 }).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    }

    ctx = await launch();
    page = await ctx.newPage();
    await page.goto("/create");
    expect(await page.evaluate((key) => localStorage.getItem(key), library)).toBe(checkpoint);
    expect(await page.evaluate(async (name) =>
      (await navigator.locks.query()).held?.some((entry) => entry.name === name), lock)).toBe(false);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("After restart");
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Deliberate resumed save");
    await page.getByRole("button", { name: "Save prompt" }).click();
    await expect(page).toHaveURL(origin + "/");
    const titles = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).prompts
      .map((prompt: { title: string }) => prompt.title), library);
    expect(titles.sort()).toEqual(["After restart", "Checkpoint"]);
    expect(api).toEqual([]);
  } finally {
    await ctx.close();
  }
});
