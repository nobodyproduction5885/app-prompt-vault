import { spawnSync } from "node:child_process";
import { redactSensitiveText } from "../src/security/redaction.js";

// Strict, bounded manual audit for the private repository.
// 0 = validated clean report; 1 = findings; 2 = unavailable/inconsistent.
const SEVERITIES = ["info", "low", "moderate", "high", "critical"] as const;
type Severity = (typeof SEVERITIES)[number];

const TIMEOUT_MS = 180_000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_ADVISORIES = 20;
const MAX_VERSIONS = 5;
const MAX_PATHS = 3;
const UNAVAILABLE = "[unavailable]";
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const GHSA = /^GHSA-[23456789cfghjmpqrvwx]{4}-[23456789cfghjmpqrvwx]{4}-[23456789cfghjmpqrvwx]{4}$/;
const VERSION = /^v?(?:\d+(?:\.(?:\d+|[xX*])){0,2}|[xX*])(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSeverity(value: unknown): value is Severity {
  return SEVERITIES.some((severity) => severity === value);
}

// Audit fields are untrusted. Never echo free-form titles, URLs, service
// messages, raw stdout/stderr, or arbitrary finding objects.
function safeText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    !/[\x00-\x1f\x7f]/.test(value) && value === value.trim() &&
    redactSensitiveText(value) === value;
}

function packageName(value: unknown): string {
  return safeText(value, 214) && PACKAGE.test(value) ? value : UNAVAILABLE;
}

function version(value: unknown): string {
  return safeText(value, 100) && VERSION.test(value) ? value : UNAVAILABLE;
}

function range(value: unknown): string {
  if (!safeText(value, 160)) return UNAVAILABLE;
  const tokens = value.split(/ +/);
  return tokens.every((token) => {
    if (token === "||" || token === "-") return true;
    const candidate = token.replace(/^(?:<=|>=|<|>|=|~|\^)/, "");
    return VERSION.test(candidate);
  }) ? value : UNAVAILABLE;
}

function dependencyPath(value: unknown): string {
  if (!safeText(value, 240)) return UNAVAILABLE;
  const parts = value.split(">");
  if (parts.length > 12) return UNAVAILABLE;
  const valid = parts.every((part, index) => {
    if (part === "." && index === 0) return parts.length > 1;
    const separator = part.lastIndexOf("@");
    if (separator > 0) {
      return packageName(part.slice(0, separator)) !== UNAVAILABLE &&
        version(part.slice(separator + 1)) !== UNAVAILABLE;
    }
    return packageName(part) !== UNAVAILABLE;
  });
  return valid ? value : UNAVAILABLE;
}

function summarizeAdvisory(id: string, advisory: Record<string, unknown>) {
  const versions = new Set<string>();
  const paths = new Set<string>();
  for (const finding of Array.isArray(advisory.findings) ? advisory.findings : []) {
    if (!isRecord(finding)) continue;
    versions.add(version(finding.version));
    if (Array.isArray(finding.paths)) {
      for (const path of finding.paths) paths.add(dependencyPath(path));
    }
  }

  const ghsa = advisory.github_advisory_id;
  return {
    id: safeText(id, 16) && /^\d+$/.test(id) ? id : UNAVAILABLE,
    ghsa: safeText(ghsa, 19) && GHSA.test(ghsa) ? ghsa : UNAVAILABLE,
    package: packageName(advisory.module_name),
    severity: advisory.severity,
    vulnerable: range(advisory.vulnerable_versions),
    patched: range(advisory.patched_versions),
    resolvedVersions: [...versions].sort().slice(0, MAX_VERSIONS),
    examplePaths: [...paths].sort().slice(0, MAX_PATHS),
    additionalVersions: Math.max(0, versions.size - MAX_VERSIONS),
    additionalPaths: Math.max(0, paths.size - MAX_PATHS),
  };
}

function unavailable(reason: string): 2 {
  console.error("pnpm audit unavailable or inconsistent: " + reason);
  return 2;
}

function evaluateReport(stdout: string, status: number): 0 | 1 | 2 {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    return unavailable("invalid JSON");
  }

  if (!isRecord(report)) return unavailable("invalid report");
  if (report.error != null) return unavailable("audit service error");
  if (!isRecord(report.metadata) || !isRecord(report.metadata.vulnerabilities) ||
      !isRecord(report.advisories)) {
    return unavailable("missing count or advisory structure");
  }

  const inputCounts = report.metadata.vulnerabilities;
  const counts: Record<string, number> = {};
  if (Object.keys(inputCounts).length !== SEVERITIES.length) {
    return unavailable("unexpected severity count structure");
  }
  for (const severity of SEVERITIES) {
    const count = inputCounts[severity];
    if (!Object.hasOwn(inputCounts, severity) || typeof count !== "number" ||
        !Number.isSafeInteger(count) || count < 0) {
      return unavailable("invalid severity count");
    }
    counts[severity] = count;
  }

  const entries: [string, Record<string, unknown>][] = [];
  const observed = new Set<Severity>();
  for (const [id, advisory] of Object.entries(report.advisories)) {
    if (!isRecord(advisory) || !isSeverity(advisory.severity)) {
      return unavailable("invalid advisory entry");
    }
    observed.add(advisory.severity);
    entries.push([id, advisory]);
  }

  // Counts can represent more than one affected dependency path per advisory;
  // require agreement on severity presence, not identical cardinalities.
  if (SEVERITIES.some((severity) => (counts[severity] > 0) !== observed.has(severity))) {
    return unavailable("counts disagree with advisories");
  }

  if (entries.length === 0) {
    if (status !== 0) return unavailable("nonzero exit with clean report");
    console.log("pnpm audit: no known dependency vulnerabilities found");
    return 0;
  }

  console.error("pnpm audit detected dependency vulnerabilities:");
  console.error(JSON.stringify(counts, null, 2));
  entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const [id, advisory] of entries.slice(0, MAX_ADVISORIES)) {
    console.error(JSON.stringify(summarizeAdvisory(id, advisory)));
  }
  if (entries.length > MAX_ADVISORIES) {
    console.error("Additional advisories omitted: " + (entries.length - MAX_ADVISORIES));
  }

  return status === 1 ? 1 : unavailable("exit status disagrees with findings");
}

function runAudit(): 0 | 1 | 2 {
  const packageManagerCli = process.env.npm_execpath;
  if (!packageManagerCli) {
    console.error("security-scan: run this script through pnpm");
    return 2;
  }

  // pnpm 12 exposes its native executable; older/Corepack CLIs may be JS.
  const isJavaScriptCli = /\.(?:c|m)?js$/i.test(packageManagerCli);
  try {
    const result = spawnSync(
      isJavaScriptCli ? process.execPath : packageManagerCli,
      [
        ...(isJavaScriptCli ? [packageManagerCli] : []),
        "audit", "--audit-level=low", "--json",
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      },
    );

    if (result.error) {
      const code = (result.error as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT") return unavailable("audit timed out");
      if (code === "ENOBUFS") return unavailable("audit output limit exceeded");
      return unavailable("audit process failed");
    }
    if (result.signal || result.status === null) return unavailable("audit terminated");
    if (typeof result.stdout !== "string" ||
        Buffer.byteLength(result.stdout, "utf8") > MAX_BUFFER_BYTES) {
      return unavailable("invalid or oversized audit output");
    }
    return evaluateReport(result.stdout, result.status);
  } catch {
    return unavailable("audit process or report handling failed");
  }
}

process.exitCode = runAudit();
