import type { Plugin } from "vite";

export const REACT_DEVTOOLS_PROXY_ROUTE =
  "/@prompt-vault/react-devtools.js";
export const REACT_DEVTOOLS_SERVER_URL = "http://localhost:8097/";
export const REACT_DEVTOOLS_MAX_BYTES = 8 * 1024 * 1024;
const REACT_DEVTOOLS_TIMEOUT_MS = 1_500;

type Environment = Record<string, string | undefined>;
type FetchImplementation = typeof fetch;

export class ReactDevToolsConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReactDevToolsConfigurationError";
  }
}

export function reactDevToolsEnabled(
  environment: Environment = process.env,
): boolean {
  const value = environment.NW_REACT_DEVTOOLS;
  if (value === undefined || value === "" || value === "0" || value === "false") {
    return false;
  }
  if (value === "1" || value === "true") return true;
  throw new ReactDevToolsConfigurationError(
    "NW_REACT_DEVTOOLS must be 1, true, 0, false, or unset.",
  );
}

export function reactDevToolsHeadTags(
  environment: Environment = process.env,
): {
  tag: "script";
  attrs: { src: string };
  injectTo: "head-prepend";
}[] {
  return reactDevToolsEnabled(environment)
    ? [
        {
          tag: "script",
          attrs: { src: REACT_DEVTOOLS_PROXY_ROUTE },
          injectTo: "head-prepend",
        },
      ]
    : [];
}

export async function fetchReactDevToolsClientScript(
  fetchImpl: FetchImplementation = fetch,
  timeoutMs = REACT_DEVTOOLS_TIMEOUT_MS,
): Promise<Buffer> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000) {
    throw new ReactDevToolsConfigurationError(
      "React DevTools timeout must be an integer from 1 to 30000 ms.",
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    const response = await fetchImpl(REACT_DEVTOOLS_SERVER_URL, {
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok || response.redirected) {
      throw new Error(
        `React DevTools returned HTTP ${response.status}; start pnpm devtools:react first.`,
      );
    }
    const declared = response.headers.get("content-length");
    if (
      declared !== null &&
      (!/^\d+$/.test(declared) ||
        Number(declared) > REACT_DEVTOOLS_MAX_BYTES)
    ) {
      throw new Error("React DevTools client exceeds the development proxy limit.");
    }
    if (!response.body) return Buffer.alloc(0);

    reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > REACT_DEVTOOLS_MAX_BYTES) {
        throw new Error(
          "React DevTools client exceeds the development proxy limit.",
        );
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    clearTimeout(timer);
    controller.abort();
    reader?.releaseLock();
  }
}

function requestPath(url: string | undefined): string | null {
  try {
    return new URL(url ?? "/", "http://localhost:1420").pathname;
  } catch {
    return null;
  }
}

export function reactDevToolsDevelopment(
  environment: Environment = process.env,
  { fetchImpl = fetch }: { fetchImpl?: FetchImplementation } = {},
): Plugin {
  const enabled = reactDevToolsEnabled(environment);

  return {
    name: "prompt-vault-react-devtools-development",
    apply: "serve",
    enforce: "pre",

    transformIndexHtml: {
      order: "pre",
      handler() {
        return reactDevToolsHeadTags(environment);
      },
    },

    configureServer(server) {
      if (!enabled) return;
      server.middlewares.use((request, response, next) => {
        if (requestPath(request.url) !== REACT_DEVTOOLS_PROXY_ROUTE) {
          next();
          return;
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.writeHead(405, { Allow: "GET, HEAD" });
          response.end();
          return;
        }

        void fetchReactDevToolsClientScript(fetchImpl)
          .then((bytes) => {
            response.writeHead(200, {
              "Cache-Control": "no-store",
              "Content-Length": String(bytes.length),
              "Content-Type": "text/javascript; charset=utf-8",
              "X-Content-Type-Options": "nosniff",
            });
            response.end(request.method === "HEAD" ? undefined : bytes);
          })
          .catch((error: unknown) => {
            const message =
              error instanceof Error
                ? error.message
                : "React DevTools is unavailable.";
            response.writeHead(503, {
              "Cache-Control": "no-store",
              "Content-Type": "text/plain; charset=utf-8",
              "X-Content-Type-Options": "nosniff",
            });
            response.end(
              `${message}\nPrompt Vault remains available; start pnpm devtools:react and reload.\n`,
            );
          });
      });
    },
  };
}
