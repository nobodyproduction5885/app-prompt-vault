import { resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { HANDOFF_PROTOCOL } from "../domain/handoff.js";
import {
  HANDOFF_RESOLVER_MCP_PROFILE,
  handoffCatalogInputSchema,
  handoffResolveInputSchema,
} from "../domain/handoffResolver.js";
import { HandoffResolverService } from "../services/HandoffResolverService.js";

// Preserve the existing import surface while ownership lives outside MCP.
export { HANDOFF_RESOLVER_MCP_PROFILE } from "../domain/handoffResolver.js";
export {
  handoffCatalogInputSchema as handoffCatalogToolInputSchema,
  handoffResolveInputSchema as handoffResolveToolInputSchema,
} from "../domain/handoffResolver.js";
export {
  ReadOnlyHandoffRecipeStore,
  type ReadOnlyHandoffRecipeStoreOptions,
} from "../services/HandoffResolverService.js";

function toToolResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(payload.ok === false ? { isError: true } : {}),
  };
}

interface ResolverToolDefinition {
  readonly name: "pv_handoff_catalog" | "pv_handoff_resolve";
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export const HANDOFF_RESOLVER_TOOL_DEFINITIONS: readonly ResolverToolDefinition[] =
  [
    {
      name: "pv_handoff_catalog",
      description:
        "Read approved Prompt Vault handoff recipe metadata. Recipe bodies and parameter default values are not exposed.",
      inputSchema: z.toJSONSchema(handoffCatalogInputSchema) as Record<
        string,
        unknown
      >,
    },
    {
      name: "pv_handoff_resolve",
      description:
        "Resolve one compact handoff using exact saved recipe identity/version. Returns deterministic expanded text or structured diagnostics; never guesses or writes.",
      inputSchema: z.toJSONSchema(handoffResolveInputSchema) as Record<
        string,
        unknown
      >,
    },
  ];

export interface PromptVaultHandoffResolverMCPOptions {
  readonly databasePath: string;
}

export class PromptVaultHandoffResolverMCPServer {
  readonly #resolver: HandoffResolverService;
  readonly #server: Server;
  #closed = false;

  public constructor(options: PromptVaultHandoffResolverMCPOptions) {
    this.#resolver = new HandoffResolverService({
      databasePath: options.databasePath,
    });

    this.#server = new Server(
      {
        name: "prompt-vault-handoff-resolver",
        version: "1.0.0",
      },
      { capabilities: { tools: {} } },
    );

    this.setupHandlers();
  }

  public async connect(transport: Transport): Promise<void> {
    await this.#server.connect(transport);
  }

  public async start(): Promise<void> {
    await this.connect(new StdioServerTransport());
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.#server.close();
    } finally {
      this.#resolver.close();
    }
  }

  private setupHandlers(): void {
    this.#server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: HANDOFF_RESOLVER_TOOL_DEFINITIONS,
    }));

    this.#server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args = {} } = request.params;
      switch (name) {
        case "pv_handoff_catalog":
          return toToolResult({
            profile: HANDOFF_RESOLVER_MCP_PROFILE,
            catalog: this.#resolver.catalog(args),
          });
        case "pv_handoff_resolve":
          return toToolResult({
            profile: HANDOFF_RESOLVER_MCP_PROFILE,
            protocol: HANDOFF_PROTOCOL,
            ...this.#resolver.resolve(args),
          });
        default:
          throw new Error(
            `Tool '${name}' is unavailable in the read-only handoff resolver profile.`,
          );
      }
    });
  }
}

export function resolveHandoffResolverDatabasePath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env.PROMPT_VAULT_DB_PATH?.trim();
  if (!raw) {
    throw new Error(
      "PROMPT_VAULT_DB_PATH is required for the read-only handoff resolver profile.",
    );
  }
  return resolve(raw);
}
