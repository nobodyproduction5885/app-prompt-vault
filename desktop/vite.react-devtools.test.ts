import { describe, expect, it, vi } from "vitest";
import {
  REACT_DEVTOOLS_MAX_BYTES,
  REACT_DEVTOOLS_PROXY_ROUTE,
  REACT_DEVTOOLS_SERVER_URL,
  ReactDevToolsConfigurationError,
  fetchReactDevToolsClientScript,
  reactDevToolsEnabled,
  reactDevToolsHeadTags,
} from "./vite.react-devtools";

describe("development-only React DevTools integration", () => {
  it("is opt-in and fails closed for invalid flags", () => {
    expect(reactDevToolsEnabled({})).toBe(false);
    expect(reactDevToolsEnabled({ NW_REACT_DEVTOOLS: "0" })).toBe(false);
    expect(reactDevToolsEnabled({ NW_REACT_DEVTOOLS: "false" })).toBe(false);
    expect(reactDevToolsEnabled({ NW_REACT_DEVTOOLS: "1" })).toBe(true);
    expect(reactDevToolsEnabled({ NW_REACT_DEVTOOLS: "true" })).toBe(true);
    expect(() =>
      reactDevToolsEnabled({ NW_REACT_DEVTOOLS: "yes" }),
    ).toThrow(ReactDevToolsConfigurationError);
  });

  it("injects one same-origin blocking script at the start of head only when enabled", () => {
    expect(reactDevToolsHeadTags({})).toEqual([]);
    expect(reactDevToolsHeadTags({ NW_REACT_DEVTOOLS: "1" })).toEqual([
      {
        tag: "script",
        attrs: { src: REACT_DEVTOOLS_PROXY_ROUTE },
        injectTo: "head-prepend",
      },
    ]);
    expect(REACT_DEVTOOLS_PROXY_ROUTE).not.toContain("8097");
  });

  it("fetches only the fixed loopback client endpoint", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(REACT_DEVTOOLS_SERVER_URL);
      return new Response("window.__REACT_DEVTOOLS_TEST__ = true;", {
        status: 200,
        headers: {
          "content-type": "text/javascript",
        },
      });
    }) as typeof fetch;

    const bytes = await fetchReactDevToolsClientScript(fetchImpl);
    expect(bytes.toString("utf8")).toContain("__REACT_DEVTOOLS_TEST__");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("rejects oversized or unavailable development clients", async () => {
    const oversized = vi.fn(async () =>
      new Response("x", {
        status: 200,
        headers: {
          "content-length": String(REACT_DEVTOOLS_MAX_BYTES + 1),
        },
      }),
    ) as typeof fetch;
    await expect(fetchReactDevToolsClientScript(oversized)).rejects.toThrow(
      /exceeds/,
    );

    const missing = vi.fn(async () =>
      new Response("missing", { status: 503 }),
    ) as typeof fetch;
    await expect(fetchReactDevToolsClientScript(missing)).rejects.toThrow(
      /HTTP 503/,
    );
  });
});
