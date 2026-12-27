import type { PromptVaultService } from "./PromptVaultService.js";
import { GitService, type GitConfig } from "./GitService.js";

export interface SyncConfig {
  repoPath: string;
  gitConfig?: GitConfig;
}

export interface SyncStatus {
  lastSync: Date | null;
  hasChanges: boolean;
  remoteAhead: boolean;
  localAhead: boolean;
  conflicts: string[];
}

export const LEGACY_SYNC_RETIRED =
  "Legacy Git sync is retired because it cannot preserve complete histories or caller-owned files. Use a complete recovery backup and explicit recovery preview/transfer instead.";

/**
 * Compatibility boundary for retired sync callers. Mutations reject before
 * touching files, constructing Git, or contacting remotes.
 * Read-only repository inspection remains available.
 */
export class SyncService {
  constructor(
    _vaultService: PromptVaultService | undefined,
    private readonly config: SyncConfig,
  ) {}

  async initialize(_remoteUrl?: string): Promise<never> {
    throw new Error(LEGACY_SYNC_RETIRED);
  }

  async export(): Promise<never> {
    throw new Error(LEGACY_SYNC_RETIRED);
  }

  async import(): Promise<never> {
    throw new Error(LEGACY_SYNC_RETIRED);
  }

  async push(_message?: string): Promise<never> {
    throw new Error(LEGACY_SYNC_RETIRED);
  }

  async pull(): Promise<never> {
    throw new Error(LEGACY_SYNC_RETIRED);
  }

  async getStatus(): Promise<SyncStatus> {
    const git = new GitService(this.config.repoPath);
    const status = await git.status();
    let lastSync: Date | null = null;
    try {
      const log = await git.log(1);
      if (log.length > 0) lastSync = new Date(log[0].date);
    } catch {
      // A repository with no commits has no last-sync timestamp.
    }
    return {
      lastSync,
      hasChanges: !status.isClean,
      remoteAhead: status.behind > 0,
      localAhead: status.ahead > 0,
      conflicts: status.files.some(
        (file) => file.working_dir === "U" || file.index === "U",
      ) ? ["Merge conflicts detected"] : [],
    };
  }

  async isInitialized(): Promise<boolean> {
    try {
      return await new GitService(this.config.repoPath).isInitialized();
    } catch {
      return false;
    }
  }
}
