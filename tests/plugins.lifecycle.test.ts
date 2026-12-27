import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginHost } from "../src/extensions/PluginHost.js";
import { createAuditTrailPlugin } from "../src/extensions/plugins/auditTrailPlugin.js";
import { createOperationalTelemetryPlugin } from "../src/extensions/plugins/operationalTelemetryPlugin.js";
import type { PromptVaultPlugin } from "../src/extensions/types.js";
import type {
  Prompt,
  PromptVersion,
  Tag,
} from "../src/domain/models.js";
import { StructuredLogger } from "../src/observability/logger.js";
import {
  createNoopTelemetry,
  createTelemetry,
} from "../src/observability/telemetry.js";

function createLogger(): StructuredLogger {
  return new StructuredLogger({ level: "error" });
}

function createRecords(): {
  prompt: Prompt;
  version: PromptVersion;
  tag: Tag;
} {
  const timestamp = new Date("2026-02-03T04:05:06.000Z");
  const version: PromptVersion = {
    id: "version-1",
    promptId: "prompt-1",
    semanticVersion: "1.0.0",
    body: "Body",
    format: "markdown",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const tag: Tag = {
    id: "tag-1",
    label: "testing",
    createdAt: timestamp,
  };
  return {
    prompt: {
      id: "prompt-1",
      slug: "plugin-prompt",
      title: "Plugin Prompt",
      createdAt: timestamp,
      updatedAt: timestamp,
      tags: [tag],
      latestVersion: version,
    },
    version,
    tag,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PluginHost lifecycle", () => {
  it("sets up trusted internal observers with logger and telemetry", () => {
    const logger = createLogger();
    const telemetry = createNoopTelemetry();
    const setup = vi.fn();
    const host = new PluginHost({ logger, telemetry });
    const observer: PromptVaultPlugin = { name: "trusted-observer", setup };

    host.register(observer);

    expect(setup).toHaveBeenCalledExactlyOnceWith({ logger, telemetry });
    expect(host.getPlugins()).toEqual([observer]);
  });

  it("emits every supported hook and keeps later plugins running after a hook fails", () => {
    const logger = createLogger();
    const warn = vi.spyOn(logger, "warn");
    const telemetry = createTelemetry({ serviceName: "plugin-hooks", logger });
    const records = createRecords();
    const handlers = {
      onPromptCreated: vi.fn(),
      onPromptUpdated: vi.fn(),
      onPromptDeleted: vi.fn(),
      onVersionAdded: vi.fn(),
      onPromptTagged: vi.fn(),
      onPromptUntagged: vi.fn(),
    };
    const host = new PluginHost({ logger, telemetry });
    host.register({
      name: "throwing",
      onPromptCreated() {
        throw new Error("hook failed");
      },
    });
    host.register({ name: "observer", ...handlers });

    host.emit("onPromptCreated", {
      prompt: records.prompt,
      version: records.version,
      actor: { userId: "user-1", requestId: "request-1" },
    });
    host.emit("onPromptUpdated", {
      prompt: records.prompt,
      updatedFields: ["title"],
    });
    host.emit("onPromptDeleted", {
      promptId: records.prompt.id,
      mode: "soft",
    });
    host.emit("onVersionAdded", {
      promptId: records.prompt.id,
      version: records.version,
    });
    host.emit("onPromptTagged", {
      promptId: records.prompt.id,
      tags: [records.tag],
    });
    host.emit("onPromptUntagged", {
      promptId: records.prompt.id,
      labels: [records.tag.label],
    });

    for (const handler of Object.values(handlers)) {
      expect(handler).toHaveBeenCalledOnce();
    }
    expect(warn).toHaveBeenCalledWith(
      "plugin_handler_failed",
      expect.objectContaining({
        plugin: "throwing",
        event: "onPromptCreated",
        error: "hook failed",
      }),
    );
    expect(telemetry.registry.snapshot()).toContain(
      'span_name="plugin.observer.onPromptCreated"',
    );
  });
});

describe("trusted built-in lifecycle observers", () => {
  it("records audit hooks and operational write metrics", () => {
    const logger = createLogger();
    const info = vi.spyOn(logger, "info");
    const telemetry = createTelemetry({
      serviceName: "built-in-observers",
      logger,
    });
    const recordEvent = vi.spyOn(telemetry, "recordEvent");
    const records = createRecords();
    const host = new PluginHost({ logger, telemetry });
    host.register(createAuditTrailPlugin());
    host.register(createOperationalTelemetryPlugin());

    host.emit("onPromptCreated", {
      prompt: records.prompt,
      version: records.version,
      actor: { userId: "user-2", requestId: "request-2" },
    });
    host.emit("onPromptUpdated", {
      prompt: records.prompt,
      updatedFields: ["title", "description"],
    });
    host.emit("onPromptDeleted", {
      promptId: records.prompt.id,
      mode: "permanent",
    });
    host.emit("onVersionAdded", {
      promptId: records.prompt.id,
      version: records.version,
    });
    host.emit("onPromptTagged", {
      promptId: records.prompt.id,
      tags: [records.tag],
    });
    host.emit("onPromptUntagged", {
      promptId: records.prompt.id,
      labels: [records.tag.label],
    });

    expect(info).toHaveBeenCalledWith(
      "audit_prompt_created",
      expect.objectContaining({
        promptId: "prompt-1",
        actorUserId: "user-2",
      }),
    );
    expect(info).toHaveBeenCalledWith("audit_prompt_updated", expect.objectContaining({
      promptId: "prompt-1", updatedFields: ["title", "description"],
    }));
    expect(info).toHaveBeenCalledWith("audit_prompt_deleted", expect.objectContaining({
      promptId: "prompt-1", mode: "permanent",
    }));
    expect(info).toHaveBeenCalledWith("audit_version_added", {
      promptId: "prompt-1", version: "1.0.0",
    });
    expect(info).toHaveBeenCalledWith("audit_prompt_tagged", {
      promptId: "prompt-1", tags: "testing",
    });
    expect(info).toHaveBeenCalledWith("audit_prompt_untagged", {
      promptId: "prompt-1", labels: "testing",
    });
    for (const event of [
      "audit.prompt_created", "audit.prompt_updated", "audit.prompt_deleted",
      "prompt.created", "prompt.version_added", "prompt.tagged", "prompt.untagged",
    ]) {
      expect(recordEvent).toHaveBeenCalledWith(event, expect.objectContaining({
        promptId: "prompt-1",
      }));
    }
    const snapshot = telemetry.registry.snapshot();
    expect(snapshot).toContain(
      'prompt_vault_prompt_writes_total{operation="create"} 1',
    );
    expect(snapshot).toContain(
      'prompt_vault_prompt_writes_total{operation="add-version"} 1',
    );
    expect(snapshot).toContain(
      'prompt_vault_prompt_writes_total{operation="tag"} 1',
    );
    expect(snapshot).toContain(
      'prompt_vault_prompt_writes_total{operation="untag"} 1',
    );
  });

  it("leaves operational hooks inert until setup supplies telemetry", () => {
    const plugin = createOperationalTelemetryPlugin();
    const records = createRecords();

    expect(() => {
      plugin.onPromptCreated?.({
        prompt: records.prompt,
        version: records.version,
      });
      plugin.onVersionAdded?.({
        promptId: records.prompt.id,
        version: records.version,
      });
      plugin.onPromptTagged?.({
        promptId: records.prompt.id,
        tags: [records.tag],
      });
      plugin.onPromptUntagged?.({
        promptId: records.prompt.id,
        labels: [records.tag.label],
      });
    }).not.toThrow();
  });
});
