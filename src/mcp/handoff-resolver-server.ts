import { createLogger } from "../lib/platform-core.js";
import {
  PromptVaultHandoffResolverMCPServer,
  resolveHandoffResolverDatabasePath,
} from "./handoffResolverProfile.js";

const logger = createLogger({
  context: { app: "prompt-vault", module: "handoff-resolver-mcp" },
});

const server = new PromptVaultHandoffResolverMCPServer({
  databasePath: resolveHandoffResolverDatabasePath(),
});

server.start().catch((error) => {
  logger.error("Failed to start read-only handoff resolver MCP server", {
    error,
  });
  process.exit(1);
});
