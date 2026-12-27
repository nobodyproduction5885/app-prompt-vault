import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = JSON.parse(
  readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
) as { app: { windows: { label: string; dragDropEnabled?: boolean }[]; security: { csp: string; devCsp: string } } };

describe("Tauri production/development security profiles", () => {
  it("removes wildcard loopback and development WebSockets from packaged CSP", () => {
    expect(config.app.security.csp).toContain("connect-src 'self' ipc: http://ipc.localhost");
    expect(config.app.security.csp).toContain("http://localhost:3001");
    expect(config.app.security.csp).not.toContain("localhost:*");
    expect(config.app.security.csp).not.toContain("127.0.0.1:*");
    expect(config.app.security.csp).not.toContain("8097");
    expect(config.app.security.csp).not.toContain("ws://");
  });

  it("keeps loopback development tools exclusively in devCsp", () => {
    expect(config.app.security.devCsp).toContain("ws://localhost:*");
    expect(config.app.security.devCsp).toContain("http://localhost:*");
    expect(config.app.security.devCsp).toContain("ws://127.0.0.1:*");
    expect(config.app.security.devCsp).toContain("http://127.0.0.1:*");
    expect(config.app.security.csp).not.toBe(config.app.security.devCsp);
  });

  it("routes genuine Windows file drops to the HTML5 Quick Capture target", () => {
    // Tauri's default native handler consumes Explorer drops before React's
    // onDragOver/onDrop; Windows must use WebView2 HTML5 drag-drop instead.
    expect(config.app.windows).toHaveLength(1);
    expect(config.app.windows[0]).toMatchObject({
      label: "main",
      dragDropEnabled: false,
    });
  });

  it("does not grant a production origin to the development-only plugin", () => {
    expect(config.app.windows).toHaveLength(1);
    expect(config.app.windows[0].label).toBe("main");
    expect(config.app.security.csp).not.toContain("react-devtools");
  });
});
