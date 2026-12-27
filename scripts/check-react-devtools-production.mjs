import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const distRoot = resolve(repositoryRoot, "desktop/dist");
const needles = [
  "@prompt-vault/react-devtools",
  "react-devtools",
  "localhost:8097",
  "127.0.0.1:8097",
];

function fail(message) {
  console.error(`react-devtools-production-check: ${message}`);
  process.exitCode = 1;
}

function files(directory) {
  const output = [];
  for (const entry of readdirSync(directory)) {
    const path = resolve(directory, entry);
    if (statSync(path).isDirectory()) output.push(...files(path));
    else output.push(path);
  }
  return output;
}

if (!existsSync(distRoot)) {
  fail("desktop/dist is missing; run pnpm desktop:build first.");
} else {
  for (const path of files(distRoot)) {
    if (!/\.(?:html|js|css|json)$/i.test(path)) continue;
    const text = readFileSync(path, "utf8").toLowerCase();
    for (const needle of needles) {
      if (text.includes(needle.toLowerCase())) {
        fail(
          `production desktop asset ${path.slice(repositoryRoot.length)} contains ${needle}`,
        );
      }
    }
  }
}

if (!process.exitCode) {
  console.log(
    "react-devtools-production-check: passed (no React DevTools connector in production desktop assets)",
  );
}
