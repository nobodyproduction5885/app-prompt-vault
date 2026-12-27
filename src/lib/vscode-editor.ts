import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

export function resolveVSCodeExecutable(
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  if (platform !== "win32") return "code";
  const candidates = (environment.PATH ?? environment.Path ?? "")
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) => [join(directory, "Code.exe"), join(dirname(directory), "Code.exe")]);
  for (const root of [environment.LOCALAPPDATA, environment.ProgramFiles]) {
    if (root) candidates.push(join(root, ...(root === environment.LOCALAPPDATA ? ["Programs"] : []), "Microsoft VS Code", "Code.exe"));
  }
  const executable = candidates.find(exists);
  if (!executable) throw new Error("VS Code executable is unavailable; install VS Code or add its directory to PATH.");
  return executable;
}

export async function openInVSCode(filePath: string): Promise<void> {
  const child = spawn(resolveVSCodeExecutable(), ["--", filePath], {
    shell: false,
    windowsHide: true,
    detached: true,
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
