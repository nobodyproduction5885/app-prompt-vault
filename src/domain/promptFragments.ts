import { z } from "zod";
import { sha256 } from "./recovery.js";

export const PROMPT_FRAGMENT_SCHEMA = "prompt-vault-fragment/1" as const;

const identitySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*$/);

const versionSchema = z
  .string()
  .max(64)
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);

const boundedPhraseSchema = z.string().trim().min(1).max(200).refine(
  (value) => normalizeFragmentText(value).length > 0 && normalizeFragmentText(value).length <= 200,
  "A normalized trigger or alias must contain 1 to 200 characters",
);

export const promptFragmentSlotSchema = z
  .object({
    name: identitySchema,
    required: z.boolean().default(true),
    description: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type PromptFragmentSlot = z.infer<typeof promptFragmentSlotSchema>;

export const promptFragmentProvenanceSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("local"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("organization-standard"),
      repository: z.literal("Nobodyworld/org-standards"),
      fragmentId: identitySchema,
      // Historical reference-only schema: this number is not verified against the org resolver.
      fragmentVersion: z.string().max(64).regex(/^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)){0,2}$/),
      fragmentDigest: digestSchema,
      status: z.enum(["observed", "proposed", "accepted", "deprecated"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("organization-standard-pinned"),
      repository: z.literal("Nobodyworld/org-standards"),
      fragmentId: z.string().regex(/^NW-STANDARD-[0-9]{4}\/ORG-[A-Z]+-[0-9]{3}$/),
      ruleDigest: digestSchema,
      sourceCommit: z.string().regex(/^[0-9a-f]{40}$/),
      sourceSnapshotSha256: digestSchema,
      bundleSha256: digestSchema,
      status: z.literal("accepted"),
    })
    .strict(),
]);

export type PromptFragmentProvenance = z.infer<
  typeof promptFragmentProvenanceSchema
>;

export const promptFragmentSchema = z
  .object({
    schema: z.literal(PROMPT_FRAGMENT_SCHEMA),
    id: identitySchema,
    version: versionSchema,
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1).max(2000).optional(),
    body: z.string().min(1).max(50_000).refine((value) => value.trim().length > 0),
    triggers: z.array(boundedPhraseSchema).min(1).max(24),
    aliases: z.array(boundedPhraseSchema).max(24).default([]),
    applicability: z.array(identitySchema).max(32).default([]),
    slots: z.array(promptFragmentSlotSchema).max(32).default([]),
    state: z.enum(["enabled", "disabled", "deprecated"]).default("enabled"),
    provenance: promptFragmentProvenanceSchema,
  })
  .strict()
  .superRefine((fragment, ctx) => {
    const normalized = new Set<string>();
    for (const [field, values] of [
      ["triggers", fragment.triggers],
      ["aliases", fragment.aliases],
      ["applicability", fragment.applicability],
    ] as const) {
      for (const [index, value] of values.entries()) {
        const key = normalizeFragmentText(value);
        const namespace = field === "applicability" ? field : "phrase";
        if (normalized.has(`${namespace}:${key}`)) {
          ctx.addIssue({
            code: "custom",
            path: [field, index],
            message: `Duplicate normalized ${field.slice(0, -1)} is not allowed`,
          });
        }
        normalized.add(`${namespace}:${key}`);
      }
    }

    const slotNames = new Set<string>();
    for (const [index, slot] of fragment.slots.entries()) {
      const key = slot.name.toLowerCase();
      if (slotNames.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["slots", index, "name"],
          message: "Slot names must be unique ignoring case",
        });
      }
      slotNames.add(key);
    }
  });

export type PromptFragment = z.infer<typeof promptFragmentSchema>;

export interface FragmentContext {
  repository?: string;
  workflow?: string;
  tool?: string;
  task?: string;
  mode?: "create" | "edit";
}

export function unresolvedFragmentSlots(text: string): { token: string; name: string; start: number; end: number }[] {
  return [...text.matchAll(/\{\{[^{}]*\}\}|\{\{/g)].map((match) => ({
    token: match[0], name: match[0].slice(2, -2) || "incomplete marker",
    start: match.index, end: match.index + match[0].length,
  }));
}

export function hasValidFragmentSlots(fragment: PromptFragment): boolean {
  const markers = unresolvedFragmentSlots(fragment.body);
  return markers.every((marker) => fragment.slots.some((slot) => marker.token === `{{${slot.name}}}`)) &&
    fragment.slots.every((slot) => markers.some((marker) => marker.token === `{{${slot.name}}}`));
}

/** One literal substitution pass; values are never templates, HTML or code. */
export function resolveFragmentSlots(fragment: PromptFragment, values: Record<string, string>): string {
  if (!hasValidFragmentSlots(fragment) || Object.keys(values).some((name) => !fragment.slots.some((slot) => slot.name === name))) {
    throw new Error("Every slot must have an exact declaration and marker.");
  }
  for (const slot of fragment.slots) {
    const value = Object.hasOwn(values, slot.name) ? values[slot.name] : undefined;
    if (typeof value !== "string" || (slot.required && !value.trim()) || value.length > 10_000 || unresolvedFragmentSlots(value).length) {
      throw new Error("Resolve every required slot and explicitly fill or omit optional slots. Slot values cannot contain slot markers.");
    }
  }
  const resolved = fragment.body.replace(/\{\{([^{}]+)\}\}/g, (_marker, name: string) => values[name]);
  if (!resolved.trim() || resolved.length > 50_000) throw new Error("Resolved fragment must contain 1 to 50,000 characters.");
  return resolved;
}

export function nextFragmentWordEnd(body: string, start: number): number {
  return start + (body.slice(start).match(/^\s*\S+\s*/u)?.[0].length ?? 0);
}

function matchesFragmentContext(fragment: PromptFragment, context: FragmentContext): boolean {
  return (["repository", "workflow", "tool", "task", "mode"] as const).every((dimension) => {
    const selected = context[dimension];
    if (!selected) return true;
    if (!identitySchema.safeParse(selected).success) return false;
    const scoped = fragment.applicability.filter((tag) => tag.startsWith(`${dimension}/`));
    return scoped.length === 0 || scoped.some((tag) => tag.toLowerCase() === `${dimension}/${selected}`.toLowerCase());
  });
}

export interface PromptFragmentMatch {
  readonly fragment: PromptFragment;
  readonly score: number;
  readonly reason:
    | "exact-trigger"
    | "exact-alias"
    | "trigger-prefix"
    | "query-prefix"
    | "token-prefix"
    | "lexical-overlap";
  readonly matchedText: string;
  readonly digest: string;
}

export type PromptFragmentSuggestionDecision =
  | {
      readonly kind: "none";
      readonly candidates: readonly [];
    }
  | {
      readonly kind: "suggestion";
      readonly suggestion: PromptFragmentMatch;
      readonly candidates: readonly PromptFragmentMatch[];
    }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly PromptFragmentMatch[];
    };

export function normalizeFragmentText(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value: string): readonly string[] {
  const normalized = normalizeFragmentText(value);
  return normalized ? [...new Set(normalized.split(" "))] : [];
}

function uniqueNormalized(values: readonly string[]): readonly string[] {
  return [...new Set(values.map(normalizeFragmentText).filter(Boolean))];
}

function canonicalFragment(fragment: PromptFragment): Record<string, unknown> {
  return {
    schema: fragment.schema,
    id: fragment.id,
    version: fragment.version,
    title: fragment.title,
    description: fragment.description ?? null,
    body: fragment.body,
    triggers: [...fragment.triggers],
    aliases: [...fragment.aliases],
    applicability: [...fragment.applicability],
    slots: fragment.slots.map((slot) => ({
      name: slot.name,
      required: slot.required,
      description: slot.description ?? null,
    })),
    state: fragment.state,
    provenance: fragment.provenance,
  };
}

export function promptFragmentDigest(candidate: unknown): string {
  const fragment = promptFragmentSchema.parse(candidate);
  return sha256(JSON.stringify(canonicalFragment(fragment)));
}

export function isPromptFragmentSuggestible(candidate: unknown): boolean {
  const parsed = promptFragmentSchema.safeParse(candidate);
  if (!parsed.success || parsed.data.state !== "enabled" || !hasValidFragmentSlots(parsed.data)) return false;

  const provenance = parsed.data.provenance;
  return (
    provenance.kind === "local" ||
    (provenance.kind === "organization-standard" &&
      provenance.status === "accepted") ||
    (provenance.kind === "organization-standard-pinned" &&
      provenance.status === "accepted")
  );
}

function compareMatches(
  left: PromptFragmentMatch,
  right: PromptFragmentMatch,
): number {
  return (
    right.score - left.score ||
    right.matchedText.length - left.matchedText.length ||
    compareText(left.fragment.id, right.fragment.id) ||
    compareText(left.fragment.version, right.fragment.version)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface IndexedFragment {
  readonly fragment: PromptFragment;
  readonly digest: string;
  readonly triggers: readonly string[];
  readonly aliases: readonly string[];
  readonly primaryTokens: readonly string[];
  readonly searchableTokens: readonly string[];
}

function buildMatch(
  normalizedQuery: string,
  entry: IndexedFragment,
): PromptFragmentMatch | null {
  const { fragment, digest, triggers, aliases, primaryTokens, searchableTokens } = entry;
  const candidatePhrases = [...triggers, ...aliases];
  const exact = triggers.find((value) => value === normalizedQuery);
  if (exact) {
    return {
      fragment,
      score: 5000 + exact.length,
      reason: "exact-trigger",
      matchedText: exact,
      digest,
    };
  }

  const exactAlias = aliases.find((value) => value === normalizedQuery);
  if (exactAlias) {
    return { fragment, digest, score: 4500 + exactAlias.length, reason: "exact-alias", matchedText: exactAlias };
  }

  const triggerPrefix = candidatePhrases
    .filter((value) => value.startsWith(normalizedQuery))
    .sort((left, right) => right.length - left.length || compareText(left, right))[0];
  if (triggerPrefix) {
    return {
      fragment,
      score: 4000 + normalizedQuery.length,
      reason: "trigger-prefix",
      matchedText: triggerPrefix,
      digest,
    };
  }

  const queryPrefix = candidatePhrases
    .filter((value) => normalizedQuery.startsWith(`${value} `))
    .sort((left, right) => right.length - left.length || compareText(left, right))[0];
  if (queryPrefix) {
    return {
      fragment,
      score: 3000 + queryPrefix.length,
      reason: "query-prefix",
      matchedText: queryPrefix,
      digest,
    };
  }

  const queryTokens = tokens(normalizedQuery);
  if (
    queryTokens.length > 0 &&
    queryTokens.every((token) =>
      searchableTokens.some((candidate) => candidate.startsWith(token)),
    )
  ) {
    return {
      fragment,
      score: 2000
        + Math.floor(300 * queryTokens.filter((token) => primaryTokens.some((candidate) => candidate.startsWith(token))).length / queryTokens.length)
        + Math.floor(99 * queryTokens.length / (queryTokens.length + searchableTokens.length)),
      reason: "token-prefix",
      matchedText: queryTokens.join(" "),
      digest,
    };
  }

  const searchableSet = new Set(searchableTokens);
  const overlap = queryTokens.filter((token) => searchableSet.has(token));
  if (overlap.length < Math.min(2, queryTokens.length) || overlap.length / queryTokens.length < 0.5) return null;

  return {
    fragment,
    score: 1000 + Math.floor(300 * overlap.filter((token) => primaryTokens.includes(token)).length / queryTokens.length)
      + Math.floor(99 * overlap.length / queryTokens.length),
    reason: "lexical-overlap",
    matchedText: overlap.join(" "),
    digest,
  };
}

function boundedLimit(limit: number): number {
  return Number.isFinite(limit) ? Math.max(0, Math.min(20, Math.trunc(limit))) : 0;
}

export interface PromptFragmentIndex {
  rank(query: string, limit?: number): readonly PromptFragmentMatch[];
  choose(query: string, limit?: number): PromptFragmentSuggestionDecision;
  has(digest: string): boolean;
}

/** Parse/hash once; lookup never reads storage, the network, usage history or a clock. */
export function createPromptFragmentIndex(
  candidates: readonly unknown[],
  context: FragmentContext = {},
): PromptFragmentIndex {
  const identities = new Map<string, IndexedFragment>();
  const conflicts = new Set<string>();
  for (const candidate of candidates) {
    const parsed = promptFragmentSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const fragment = parsed.data;
    const digest = promptFragmentDigest(fragment);
    const key = `${fragment.id}@${fragment.version}`;
    const existing = identities.get(key);
    if (existing && existing.digest !== digest) conflicts.add(key);
    identities.set(key, {
      fragment, digest,
      triggers: uniqueNormalized(fragment.triggers),
      aliases: uniqueNormalized(fragment.aliases),
      primaryTokens: [...new Set([fragment.title, ...fragment.triggers, ...fragment.aliases].flatMap(tokens))],
      searchableTokens: [...new Set([
        fragment.title, ...fragment.triggers, ...fragment.aliases, ...fragment.applicability,
      ].flatMap(tokens))],
    });
  }
  const entries = [...identities.entries()]
    .filter(([key, entry]) => !conflicts.has(key) && isPromptFragmentSuggestible(entry.fragment) && matchesFragmentContext(entry.fragment, context))
    .map(([, entry]) => entry);

  function rank(query: string, limit = 5): readonly PromptFragmentMatch[] {
    const count = boundedLimit(limit);
    const normalized = normalizeFragmentText(query);
    if (count === 0 || !normalized || normalized.length > 200) return [];
    return entries.map((entry) => buildMatch(normalized, entry))
      .filter((match): match is PromptFragmentMatch => match !== null)
      .sort(compareMatches).slice(0, count);
  }

  function choose(query: string, limit = 5): PromptFragmentSuggestionDecision {
    const count = boundedLimit(limit);
    if (!count) return { kind: "none", candidates: [] };
    // A display limit must not erase evidence of a semantic tie.
    const ranked = rank(query, Math.max(2, count));
    const [first, second] = ranked;
    if (!first) return { kind: "none", candidates: [] };
    if (second && second.score === first.score) {
      return { kind: "ambiguous", candidates: ranked.filter((match) => match.score === first.score).slice(0, count) };
    }
    return { kind: "suggestion", suggestion: first, candidates: ranked.slice(0, count) };
  }
  return { rank, choose, has: (digest) => entries.some((entry) => entry.digest === digest) };
}

export function rankPromptFragments(query: string, candidates: readonly unknown[], limit = 5): readonly PromptFragmentMatch[] {
  return createPromptFragmentIndex(candidates).rank(query, limit);
}

export function choosePromptFragmentSuggestion(query: string, candidates: readonly unknown[], limit = 5): PromptFragmentSuggestionDecision {
  return createPromptFragmentIndex(candidates).choose(query, limit);
}
