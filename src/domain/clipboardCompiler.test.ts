import { describe, expect, it } from "vitest";
import {
  MAX_COMPILER_ENTRY_CHARS,
  appendCompilerEntry,
  clearCompilerSession,
  compileCompilerSession,
  configureCompilerSession,
  createCompilerSession,
  removeCompilerEntry,
  reorderCompilerEntry,
  undoLatestCompilerCapture,
  updateCompilerEntry,
} from "./clipboardCompiler.js";

function sessionWithThree(): ReturnType<typeof createCompilerSession> {
  let session = createCompilerSession("synthetic-session");
  session = appendCompilerEntry(session, { id: "a", text: "Alpha" });
  session = appendCompilerEntry(session, { id: "b", text: "Bravo" });
  session = appendCompilerEntry(session, { id: "c", text: "Charlie" });
  return session;
}

describe("clipboard compiler domain", () => {
  it("collects only explicit captures and compiles deterministically in visible order", () => {
    const session = sessionWithThree();
    const first = compileCompilerSession(session);
    const second = compileCompilerSession(session);

    expect(first).toEqual(second);
    expect(first.text).toBe("Alpha\n\nBravo\n\nCharlie");
    expect(first.includedEntryIds).toEqual(["a", "b", "c"]);
  });

  it("supports explicit reorder, disable, edit, remove, and undo without clipboard side effects", () => {
    let session = sessionWithThree();
    session = reorderCompilerEntry(session, "c", 0);
    session = updateCompilerEntry(session, "b", {
      text: "Bravo edited",
      enabled: false,
    });

    expect(compileCompilerSession(session).text).toBe("Charlie\n\nAlpha");

    session = removeCompilerEntry(session, "a");
    session = undoLatestCompilerCapture(session);
    expect(session.entries.map(({ id }) => id)).toEqual(["b"]);
    expect(compileCompilerSession(session).text).toBe("");

    session = clearCompilerSession(session);
    expect(session.entries).toEqual([]);
  });

  it("deduplicates exact entries predictably and reports the removed IDs", () => {
    let session = createCompilerSession("dedupe");
    session = appendCompilerEntry(session, { id: "a", text: "same" });
    session = appendCompilerEntry(session, { id: "b", text: "same" });
    session = appendCompilerEntry(session, { id: "c", text: "different" });
    session = configureCompilerSession(session, {
      separator: " | ",
      deduplicateExact: true,
    });

    expect(compileCompilerSession(session)).toMatchObject({
      text: "same | different",
      includedEntryIds: ["a", "c"],
      duplicateEntryIds: ["b"],
    });
  });

  it("normalizes CRLF only in explicit lines mode", () => {
    let session = createCompilerSession("lines");
    session = appendCompilerEntry(session, {
      id: "a",
      text: "one\r\ntwo",
    });
    session = appendCompilerEntry(session, {
      id: "b",
      text: "three\rfour",
    });

    expect(compileCompilerSession(session).text).toBe(
      "one\r\ntwo\n\nthree\rfour",
    );

    session = configureCompilerSession(session, {
      mode: "lines",
      separator: "\n",
    });
    expect(compileCompilerSession(session).text).toBe(
      "one\ntwo\nthree\nfour",
    );
  });

  it("rejects oversize entries instead of truncating them", () => {
    const session = createCompilerSession("limits");
    expect(() =>
      appendCompilerEntry(session, {
        id: "large",
        text: "x".repeat(MAX_COMPILER_ENTRY_CHARS + 1),
      }),
    ).toThrow(/size limit/);
    expect(session.entries).toEqual([]);
  });
});
