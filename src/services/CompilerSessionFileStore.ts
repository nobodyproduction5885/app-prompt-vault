import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  lstat,
  open,
  readdir,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  parseCompilerSession,
  serializeCompilerSession,
  type CompilerSession,
} from "../domain/clipboardCompiler.js";

export const COMPILER_SESSION_FILE_NAME = "clipboard-compiler-session.json";
export const COMPILER_SESSION_LOCK_FILE_NAME = "clipboard-compiler-session.lock";
const COMPILER_SESSION_LOCK_STALE_MS = 30_000;

export function resolveCompilerStateDirectory(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.PROMPT_VAULT_COMPILER_STATE_DIR?.trim();
  if (explicit) return path.resolve(explicit);

  const localAppData = env.LOCALAPPDATA?.trim();
  if (!localAppData) {
    throw new Error(
      "Compiler state directory is unavailable. Set LOCALAPPDATA or PROMPT_VAULT_COMPILER_STATE_DIR.",
    );
  }
  return path.join(localAppData, "com.nobodyworld.promptvault");
}

export class CompilerSessionFileStore {
  readonly #directory: string;
  readonly #filePath: string;

  public constructor(directory = resolveCompilerStateDirectory()) {
    this.#directory = directory;
    this.#filePath = path.join(directory, COMPILER_SESSION_FILE_NAME);
  }

  public async load(): Promise<CompilerSession | null> {
    let content: string;
    try {
      content = await readFile(this.#filePath, "utf8");
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return null;
      }
      throw new Error("Compiler session could not be read.");
    }
    return parseCompilerSession(content);
  }

  public async save(session: CompilerSession): Promise<void> {
    const content = serializeCompilerSession(session);
    await mkdir(this.#directory, { recursive: true });

    await this.withMutationLock(async () => {
      const current = await this.load();
      if (current) {
        const currentContent = serializeCompilerSession(current);
        if (currentContent === content) return;
        if (
          current.id !== session.id ||
          session.revision !== current.revision + 1
        ) {
          throw new Error(
            "Compiler session changed since it was read. Reload before applying another mutation.",
          );
        }
      } else if (session.revision !== 0) {
        throw new Error(
          "Compiler session no longer exists. Start or reload a session before mutating it.",
        );
      }

      const temporaryPath = path.join(
        this.#directory,
        `.${COMPILER_SESSION_FILE_NAME}.${process.pid}.${randomUUID()}.tmp`,
      );
      try {
        const file = await open(temporaryPath, "wx");
        try {
          await file.writeFile(content, "utf8");
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporaryPath, this.#filePath);
      } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        if (
          error instanceof Error &&
          /changed since|no longer exists/.test(error.message)
        ) {
          throw error;
        }
        throw new Error("Compiler session could not be saved.");
      }
    });
  }

  public async clear(): Promise<void> {
    await mkdir(this.#directory, { recursive: true });
    await this.withMutationLock(async () => {
      try {
        await rm(this.#filePath, { force: true });
      } catch {
        throw new Error("Compiler session could not be cleared.");
      }
    });
  }

  private async withMutationLock<T>(operation: () => Promise<T>): Promise<T> {
    const release = await acquireCompilerMutationLock(this.#directory);
    try {
      return await operation();
    } finally {
      await release();
    }
  }
}

const LOCK_SCHEMA = "prompt-vault-compiler-lock/1";
const LOCK_BUSY = "Compiler session is being changed by another caller. Reload and retry.";

interface LockOwner {
  schema: typeof LOCK_SCHEMA;
  token: string;
  pid: number;
  createdAtUnixMs: number;
}

function ownerIsDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "ESRCH");
  }
}

async function recoverDeadOwner(lockPath: string): Promise<boolean> {
  try {
    const metadata = await lstat(lockPath);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return false;
    const entries = await readdir(lockPath);
    if (entries.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/.test(entries[0])) return false;
    const ownerPath = path.join(lockPath, entries[0]);
    const ownerMetadata = await lstat(ownerPath);
    if (!ownerMetadata.isFile() || ownerMetadata.isSymbolicLink() || ownerMetadata.size > 4096) return false;
    const content = await readFile(ownerPath, "utf8");
    const owner = JSON.parse(content) as Partial<LockOwner>;
    if (Object.keys(owner).length !== 4 || owner.schema !== LOCK_SCHEMA || entries[0] !== `${owner.token}.json`
      || !Number.isSafeInteger(owner.pid) || owner.pid! <= 0 || owner.pid! > 0x7fffffff
      || !Number.isSafeInteger(owner.createdAtUnixMs) || owner.createdAtUnixMs! < 0
      || Date.now() - owner.createdAtUnixMs! <= COMPILER_SESSION_LOCK_STALE_MS
      || !ownerIsDead(owner.pid!)) return false;
    if (await readFile(ownerPath, "utf8") !== content) return false;
    // A reaper removes only its observed owner. A replacement owner's nonempty
    // directory cannot be removed by this reaper or a delayed prior release.
    await rm(ownerPath, { force: true });
    await rmdir(lockPath).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/** Shared with native compiler_store.rs; publish a populated directory atomically. */
export async function acquireCompilerMutationLock(directory: string): Promise<() => Promise<void>> {
  await mkdir(directory, { recursive: true });
  const token = randomUUID();
  const owner: LockOwner = { schema: LOCK_SCHEMA, token, pid: process.pid, createdAtUnixMs: Date.now() };
  const content = JSON.stringify(owner);
  const lockPath = path.join(directory, COMPILER_SESSION_LOCK_FILE_NAME);
  const stagingPath = path.join(directory, `.${COMPILER_SESSION_LOCK_FILE_NAME}.${token}.tmp`);
  const filename = `${token}.json`;
  const stagedOwner = path.join(stagingPath, filename);
  await mkdir(stagingPath);
  try {
    await writeFile(stagedOwner, content, { encoding: "utf8", flag: "wx" });
    const existing = await lstat(lockPath).catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    // Windows can replace a file with a directory: preserve legacy/unknown locks.
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error(LOCK_BUSY);
    try {
      await rename(stagingPath, lockPath);
    } catch {
      if (!await recoverDeadOwner(lockPath)) throw new Error(LOCK_BUSY);
      try { await rename(stagingPath, lockPath); } catch { throw new Error(LOCK_BUSY); }
    }
  } finally {
    await rm(stagedOwner, { force: true }).catch(() => undefined);
    await rmdir(stagingPath).catch(() => undefined);
  }
  const ownerPath = path.join(lockPath, filename);
  return async () => {
    if (await readFile(ownerPath, "utf8").catch(() => null) === content) {
      await rm(ownerPath, { force: true }).catch(() => undefined);
      await rmdir(lockPath).catch(() => undefined);
    }
  };
}
