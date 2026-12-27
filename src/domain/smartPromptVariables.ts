import { sha256 } from "./recovery.js";

/**
 * #120 domain-only: reference discovery proposes possible occurrences; it NEVER
 * binds a canonical identity or edits a prompt. The owner must approve exact
 * source spans for separate named slots before conversion. No network/LLM.
 */
export interface KnownRepository {
  /** Caller-provided display identity; not a verified GitHub execution target. */
  readonly repository: string;
  /** Template-scoped possible aliases, including natural-language nicknames. */
  readonly aliasHints?: readonly string[];
}

export interface MentionSpan {
  readonly start: number;
  readonly end: number;
}
export interface MentionGroup {
  readonly spelling: string;
  readonly count: number;
  readonly spans: readonly MentionSpan[];
  readonly candidateRepositories: readonly string[];
  readonly reason: "full-name" | "short-name" | "hyphen-variant" | "alias-hint" | "ambiguous";
  readonly overlapsAnotherGroup: boolean;
}
export interface ApprovedSpan {
  /** UTF-16 offsets in the original, SHA-bound prompt, not the edited preview. */
  readonly start: number;
  readonly end: number;
  readonly exactText: string;
  /** Human-named, independent template slot such as subject_repo / tool_repo. */
  readonly slot: string;
}
export interface ReviewedVariableTemplate {
  readonly schema: "prompt-vault-reviewed-template/1";
  readonly sourceSha256: string;
  readonly template: string;
  readonly counts: readonly { slot: string; count: number }[];
  readonly approvedSpans: readonly ApprovedSpan[];
}

const MAX_SOURCE = 50_000;
const MAX_REPOS = 128;
const MAX_ALIASES = 256;
const MAX_SPANS = 256;
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SLOT = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const HEX = /^[0-9a-f]{64}$/;
const RESERVED = new Set(["now", "today", "date", "time", "uuid"]);
const REPO_TOKEN = /[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?/g;
const LEFT_EDGE = /[\p{L}\p{N}_/-]$/u;
const RIGHT_EDGE = /^[\p{L}\p{N}_/-]/u;

function sourceCheck(source: string): void {
  if (typeof source !== "string" || source.length > MAX_SOURCE) {
    throw new Error("Prompt source exceeds the reviewed-variable limit.");
  }
}
function bounded(text: string, start: number, end: number): boolean {
  // Source offsets use UTF-16, but word boundaries must inspect complete code points.
  if ((start > 0 && (text.codePointAt(start - 1) ?? 0) > 0xffff) ||
      (end > 0 && (text.codePointAt(end - 1) ?? 0) > 0xffff)) return false;
  return !LEFT_EDGE.test(text.slice(Math.max(0, start - 2), start)) &&
    !RIGHT_EDGE.test(text.slice(end, end + 2));
}
function overlap(left: MentionSpan, right: MentionSpan): boolean {
  return left.start < right.end && right.start < left.end;
}
function protectedRanges(source: string): MentionSpan[] {
  const ranges: MentionSpan[] = [];
  const mark = String.fromCharCode(96);
  let mode: "none" | "inline" | "fence" = "none";
  let opened = 0;
  for (let i = 0; i < source.length;) {
    if (source.startsWith(mark + mark + mark, i) && mode !== "inline") {
      if (mode === "fence") {
        ranges.push({ start: opened, end: i + 3 });
        mode = "none";
      } else {
        opened = i;
        mode = "fence";
      }
      i += 3;
    } else if (source[i] === mark && mode !== "fence") {
      if (mode === "inline") {
        ranges.push({ start: opened, end: i + 1 });
        mode = "none";
      } else {
        opened = i;
        mode = "inline";
      }
      i++;
    } else {
      i++;
    }
  }
  if (mode !== "none") ranges.push({ start: opened, end: source.length });
  for (const match of source.matchAll(/(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    if (match.index !== undefined) ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

/**
 * Bounded, local-only candidate generation. Exact literal spellings are
 * separately counted, including misspelled hyphen variants. No result means
 * user approval, live GitHub existence, or authorization to perform a write.
 * Code spans/fences and URLs are not auto-suggested.
 */
export function discoverSmartVariableMentions(
  source: string,
  knownRepositories: readonly KnownRepository[],
): MentionGroup[] {
  sourceCheck(source);
  if (knownRepositories.length > MAX_REPOS) throw new Error("Too many local repository candidates.");
  const references = new Map<string, KnownRepository>();
  let totalAliases = 0;
  for (const entry of knownRepositories) {
    if (!NAME.test(entry.repository)) throw new Error("Invalid caller-provided repository identity.");
    const key = entry.repository.toLowerCase();
    if (references.has(key)) throw new Error("Duplicate repository identity.");
    references.set(key, entry);
    totalAliases += entry.aliasHints?.length ?? 0;
  }
  if (totalAliases > MAX_ALIASES) throw new Error("Too many possible alias hints.");

  const protectedSpans = protectedRanges(source);
  const isSafe = (start: number, end: number): boolean =>
    bounded(source, start, end) &&
    !protectedSpans.some((block) => overlap({ start, end }, block));

  type Candidate = { start: number; end: number; spelling: string; repository: string; reason: MentionGroup["reason"] };
  const found: Candidate[] = [];
  for (const match of source.matchAll(REPO_TOKEN)) {
    // A final full stop closes ordinary prose; it is not part of the repo
    // reference. Keep interior dots (e.g. owner/name.with.dots) intact.
    const spelling = match[0].replace(/\.+$/u, "");
    const start = match.index ?? -1, end = start + spelling.length;
    if (!spelling || start < 0 || !isSafe(start, end)) continue;
    const literal = spelling.toLowerCase();
    for (const entry of references.values()) {
      const full = entry.repository.toLowerCase();
      const short = full.split("/")[1];
      const reason =
        literal === full ? "full-name" :
        !literal.includes("/") && literal === short ? "short-name" :
        !literal.includes("/") && literal.replaceAll("-", "") === short.replaceAll("-", "") ?
          "hyphen-variant" : null;
      if (reason) found.push({ start, end, spelling, repository: entry.repository, reason });
    }
  }
  for (const entry of references.values()) {
    for (const alias of entry.aliasHints ?? []) {
      if (typeof alias !== "string" || !alias.trim() || alias.length > 128) {
        throw new Error("Invalid tentative alias hint.");
      }
      const needle = alias.toLowerCase();
      const haystack = source.toLowerCase();
      let at = 0;
      while ((at = haystack.indexOf(needle, at)) !== -1) {
        const end = at + needle.length;
        if (isSafe(at, end)) {
          found.push({ start: at, end, spelling: source.slice(at, end),
            repository: entry.repository, reason: "alias-hint" });
        }
        at = end;
      }
    }
  }
  if (found.length > MAX_SPANS) throw new Error("Too many unresolved mention candidates.");

  const locations = new Map<string, { span: MentionSpan; spelling: string; refs: Set<string>; reasons: Set<MentionGroup["reason"]> }>();
  for (const item of found) {
    const id = String(item.start) + ":" + String(item.end);
    const current = locations.get(id) ?? {
      span: { start: item.start, end: item.end },
      spelling: item.spelling, refs: new Set<string>(), reasons: new Set<MentionGroup["reason"]>(),
    };
    current.refs.add(item.repository);
    current.reasons.add(item.reason);
    locations.set(id, current);
  }
  const locationsArray = [...locations.values()].sort((a, b) =>
    a.span.start - b.span.start || b.span.end - a.span.end);
  const grouped = new Map<string, { spans: MentionSpan[]; refs: Set<string>; reasons: Set<MentionGroup["reason"]>; overlap: boolean }>();
  for (const item of locationsArray) {
    const group = grouped.get(item.spelling) ?? {
      spans: [], refs: new Set<string>(), reasons: new Set<MentionGroup["reason"]>(), overlap: false,
    };
    group.spans.push(item.span);
    item.refs.forEach((ref) => group.refs.add(ref));
    item.reasons.forEach((reason) => group.reasons.add(reason));
    if (locationsArray.some((other) => other !== item && overlap(other.span, item.span))) group.overlap = true;
    grouped.set(item.spelling, group);
  }
  return [...grouped.entries()].map(([spelling, data]) => {
    const candidateRepositories = [...data.refs].sort();
    const reason: MentionGroup["reason"] = candidateRepositories.length > 1 || data.overlap ? "ambiguous" :
      data.reasons.has("full-name") ? "full-name" :
      data.reasons.has("short-name") ? "short-name" :
      data.reasons.has("hyphen-variant") ? "hyphen-variant" : "alias-hint";
    return { spelling, count: data.spans.length, spans: data.spans,
      candidateRepositories, reason, overlapsAnotherGroup: data.overlap };
  }).sort((a, b) => b.count - a.count || a.spans[0].start - b.spans[0].start);
}

/**
 * Converts ONLY explicitly approved, non-overlapping original source spans.
 * Validation is source-SHA-bound and non-cascading; the emitted template uses
 * the existing {{variable}} renderer rather than an independent replacement
 * engine. A preview/copy UI must separately validate/fill every required slot.
 */
export function prepareReviewedSmartTemplate(
  source: string,
  expectedSourceSha256: string,
  approvedSpans: readonly ApprovedSpan[],
): ReviewedVariableTemplate {
  sourceCheck(source);
  if (!HEX.test(expectedSourceSha256) || sha256(source) !== expectedSourceSha256) {
    throw new Error("The prompt source changed; review all occurrence bindings again.");
  }
  if (approvedSpans.length === 0 || approvedSpans.length > MAX_SPANS) {
    throw new Error("Choose at least one and at most 256 reviewed occurrences.");
  }
  const sorted = [...approvedSpans].sort((a, b) => a.start - b.start || a.end - b.end);
  // Existing renderer also accepts spaces inside markers; preserve every
  // existing template binding rather than silently co-opting it.
  const existingMarkers = [...source.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)];
  const existingSlots = new Set(existingMarkers.map((hit) => hit[1]));
  const slotCounts = new Map<string, number>();
  let cursor = 0;
  const text: string[] = [];
  for (const span of sorted) {
    if (!SLOT.test(span.slot) || RESERVED.has(span.slot)) {
      throw new Error("Invalid or reserved variable slot name.");
    }
    if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
        span.start < cursor || span.end <= span.start || span.end > source.length ||
        typeof span.exactText !== "string" || span.exactText.length > 256 ||
        source.slice(span.start, span.end) !== span.exactText ||
        !bounded(source, span.start, span.end)) {
      throw new Error("Approved source spans overlap, split words, or became stale.");
    }
    if (existingMarkers.some((marker) => overlap(span, {
      start: marker.index, end: marker.index + marker[0].length,
    }))) {
      throw new Error("Approved source spans overlap an existing template slot.");
    }
    if (existingSlots.has(span.slot)) {
      throw new Error("An existing template slot collides with a newly bound slot.");
    }
    text.push(source.slice(cursor, span.start), "{{" + span.slot + "}}");
    cursor = span.end;
    slotCounts.set(span.slot, (slotCounts.get(span.slot) ?? 0) + 1);
  }
  text.push(source.slice(cursor));
  return {
    schema: "prompt-vault-reviewed-template/1", sourceSha256: expectedSourceSha256,
    template: text.join(""),
    counts: [...slotCounts.entries()].map(([slot, count]) => ({ slot, count })),
    approvedSpans: sorted.map((span) => ({ ...span })),
  };
}
