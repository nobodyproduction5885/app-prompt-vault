import assert from "node:assert/strict";
import { test } from "node:test";
import { executionFindings } from "./execution-policy.mjs";

for (const source of [
  'database.exec(sql); /pattern/.exec(text); regex.exec(text);',
  'const labels = ["shell:true", "exec(command)", "Invoke-Expression", "eval(text)"];',
  '// eval(text); new Function(text);\nconst shell = false;',
  'import { execFile } from "node:child_process"; execFile(program, args, {shell: false});',
]) {
  test(`allows non-shell syntax: ${source}`, () => assert.deepEqual(executionFindings("fixture.ts", source), []));
}
for (const source of [
  'import { exec as run } from "child_process"; run(command);',
  'import { execSync } from "node:child_process";',
  'import * as cp from "node:child_process"; cp.exec(command);',
  'import cp from "child_process"; cp["execSync"](command);',
  'const { exec: run } = await import("child_process"); run(command);',
  'const { execSync } = require("node:child_process");',
  'require("child_process").exec(command);',
  'const cp = require("child_process"); cp.execSync(command);',
  'exec(command);',
  'eval(text);',
  'window.eval(text);',
  'new Function(text);',
  'spawn(program, args, { shell: true });',
]) {
  test(`rejects executable syntax: ${source}`, () => assert.ok(executionFindings("fixture.ts", source).length));
}
test("retains the PowerShell expression-execution check", () => {
  assert.ok(executionFindings("fixture.ps1", "Invoke-Expression $text").length);
});
