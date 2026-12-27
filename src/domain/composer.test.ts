import { describe, expect, it } from "vitest";
import {
  InMemoryPromptComponentRegistry,
  compilePromptComposition,
} from "./composer.js";

const components = [
  {
    id: "context",
    version: "1.0.0",
    title: "Repository context",
    category: "context",
    body: "CONTEXT",
  },
  {
    id: "behavior",
    version: "1.0.0",
    title: "Operating rules",
    category: "behavior",
    body: "BEHAVIOR",
  },
  {
    id: "output",
    version: "2.0.0",
    title: "Concise output",
    category: "output",
    body: "OUTPUT",
  },
] as const;

const registry = new InMemoryPromptComponentRegistry(components);

describe("prompt composer domain", () => {
  it("orders enabled exact versions by explicit priority then unique order", () => {
    const result = compilePromptComposition(
      {
        id: "daily",
        version: "1.0.0",
        title: "Daily composition",
        separator: "\n--\n",
        components: [
          {
            componentId: "output",
            componentVersion: "2.0.0",
            enabled: true,
            priority: 900,
            order: 3,
          },
          {
            componentId: "context",
            componentVersion: "1.0.0",
            enabled: true,
            priority: 100,
            order: 2,
          },
          {
            componentId: "behavior",
            componentVersion: "1.0.0",
            enabled: true,
            priority: 100,
            order: 1,
          },
        ],
      },
      registry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.compiled.text).toBe(
      "BEHAVIOR\n--\nCONTEXT\n--\nOUTPUT",
    );
    expect(
      result.compiled.components.map(({ id, priority, order }) => ({
        id,
        priority,
        order,
      })),
    ).toEqual([
      { id: "behavior", priority: 100, order: 1 },
      { id: "context", priority: 100, order: 2 },
      { id: "output", priority: 900, order: 3 },
    ]);
  });

  it("excludes disabled components without changing source components", () => {
    const result = compilePromptComposition(
      {
        id: "daily",
        version: "1.0.0",
        title: "Daily composition",
        components: [
          {
            componentId: "context",
            componentVersion: "1.0.0",
            enabled: false,
            priority: 100,
            order: 1,
          },
          {
            componentId: "output",
            componentVersion: "2.0.0",
            enabled: true,
            priority: 900,
            order: 2,
          },
        ],
      },
      registry,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.text).toBe("OUTPUT");
      expect(registry.getExact("context", "1.0.0")?.body).toBe("CONTEXT");
    }
  });

  it("rejects duplicate explicit order values instead of applying a hidden tie-breaker", () => {
    const result = compilePromptComposition(
      {
        id: "ambiguous",
        version: "1.0.0",
        title: "Ambiguous",
        components: [
          {
            componentId: "context",
            componentVersion: "1.0.0",
            priority: 100,
            order: 1,
          },
          {
            componentId: "behavior",
            componentVersion: "1.0.0",
            priority: 100,
            order: 1,
          },
        ],
      },
      registry,
    );

    expect(result).toMatchObject({
      ok: false,
      code: "invalid_composition",
    });
  });

  it("fails closed when an exact referenced component version is missing", () => {
    const result = compilePromptComposition(
      {
        id: "missing",
        version: "1.0.0",
        title: "Missing",
        components: [
          {
            componentId: "context",
            componentVersion: "9.9.9",
            priority: 100,
            order: 1,
          },
        ],
      },
      registry,
    );

    expect(result).toEqual({
      ok: false,
      code: "missing_component",
      message: "Exact component identity/version is unavailable",
      component: { id: "context", version: "9.9.9" },
    });
    expect("compiled" in result).toBe(false);
  });
});
