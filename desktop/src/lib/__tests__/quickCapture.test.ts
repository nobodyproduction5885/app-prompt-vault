import { describe, expect, it } from "vitest";
import {
  MAX_CAPTURE_BYTES, MAX_CAPTURE_CHARACTERS,
  isPromptTextFileName, prepareCapturedPrompt, readCapturedTextFile,
} from "../quickCapture";

function syntheticFile(name: string, content: Uint8Array, declaredSize = content.byteLength): File {
  return {
    name,
    size: declaredSize,
    arrayBuffer: async () => content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength),
  } as File;
}

describe("private quick capture", () => {
  it("preserves the exact source, repeated variable markers, newlines and whitespace", () => {
    const body = "  # Compare repositories  \r\n{{subject_repo}} vs {{tool_repo}}\r\n  ";
    const result = prepareCapturedPrompt(body);
    expect(result.title).toBe("Compare repositories");
    expect(result.body).toBe(body);
  });

  it("suggests a title from text or keeps a safe fallback", () => {
    expect(prepareCapturedPrompt("Simple text\nKeep it.", "some_file.md").title).toBe("Simple text");
    expect(prepareCapturedPrompt(" \n# Heading\nOther").title).toBe("Heading");
    expect(prepareCapturedPrompt("x".repeat(120)).title).toHaveLength(100);
  });

  it("rejects empty, binary and oversized source without changing any stored prompt", () => {
    expect(() => prepareCapturedPrompt(" \r\n")).toThrow("empty");
    expect(() => prepareCapturedPrompt("before\0after")).toThrow("Binary");
    expect(() => prepareCapturedPrompt("x".repeat(MAX_CAPTURE_CHARACTERS + 1))).toThrow("50,000");
  });

  it("recognizes only supported text/Markdown filenames", () => {
    for (const name of ["prompt.TXT", "prompt.md", "prompt.markdown"]) {
      expect(isPromptTextFileName(name)).toBe(true);
    }
    for (const name of ["prompt.json", "prompt.html", "prompt.exe", "prompt.md.exe"]) {
      expect(isPromptTextFileName(name)).toBe(false);
    }
  });

  it("decodes a bounded UTF-8 text file without losing original content", async () => {
    const bytes = new TextEncoder().encode("# Test\nπ\n{{subject_repo}}");
    await expect(readCapturedTextFile(syntheticFile("test.md", bytes))).resolves.toEqual({
      title: "Test",
      body: "# Test\nπ\n{{subject_repo}}",
    });
  });

  it("fails closed on unsupported files, oversized metadata, malformed UTF-8 and null bytes", async () => {
    const valid = new TextEncoder().encode("Valid");
    await expect(readCapturedTextFile(syntheticFile("test.json", valid))).rejects.toThrow(".txt");
    await expect(readCapturedTextFile(syntheticFile("test.txt", valid, MAX_CAPTURE_BYTES + 1)))
      .rejects.toThrow("256 KiB");
    await expect(readCapturedTextFile(syntheticFile("test.md", new Uint8Array([0xff]))))
      .rejects.toThrow("UTF-8");
    await expect(readCapturedTextFile(syntheticFile("test.md", new Uint8Array([65, 0, 66]))))
      .rejects.toThrow("Binary");
  });
});
