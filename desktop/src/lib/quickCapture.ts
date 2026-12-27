/**
 * Private, inert text capture for new prompts. Nothing is executed or saved by
 * these helpers: the Create form owns the explicit Save action.
 */
export const MAX_CAPTURE_BYTES = 256 * 1024;
export const MAX_CAPTURE_CHARACTERS = 50_000;
const SUPPORTED_FILE = /\.(?:txt|md|markdown)$/i;

export interface CapturedPromptText {
  readonly title: string;
  readonly body: string;
}

export function isPromptTextFileName(name: string): boolean {
  return typeof name === "string" && SUPPORTED_FILE.test(name);
}

export function prepareCapturedPrompt(body: string, fileName?: string): CapturedPromptText {
  if (!body.trim()) throw new Error("This prompt is empty.");
  if (body.length > MAX_CAPTURE_CHARACTERS) {
    throw new Error("Prompt exceeds the 50,000-character capture limit.");
  }
  if (body.includes("\0")) {
    throw new Error("Binary content cannot be imported as a text prompt.");
  }

  // A first Markdown heading (or first meaningful line) is a suggestion only.
  // Preserve the entire original body, including newlines and variables.
  const firstLine = body.split(/\r?\n/).find((line) => line.trim().length > 0);
  const candidate = firstLine?.trim().replace(/^#{1,6}\s+/, "").trim() ?? "";
  const fallback = fileName?.replace(SUPPORTED_FILE, "").replace(/[_-]+/g, " ").trim() ?? "";
  const title = (candidate || fallback || "Untitled prompt")
    .replace(/\p{Cc}/gu, "")
    .slice(0, 100)
    .trim() || "Untitled prompt";

  return { title, body };
}

export async function readCapturedTextFile(file: File): Promise<CapturedPromptText> {
  if (!isPromptTextFileName(file.name)) {
    throw new Error("Choose a .txt, .md or .markdown file.");
  }
  if (file.size > MAX_CAPTURE_BYTES) {
    throw new Error("Text file exceeds the 256 KiB import limit.");
  }
  // Strict decoding rejects malformed UTF-8 instead of silently replacing
  // source characters or treating arbitrary binary data as user text.
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_CAPTURE_BYTES) {
    throw new Error("Text file exceeds the 256 KiB import limit.");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("File is not valid UTF-8 text.");
  }
  return prepareCapturedPrompt(text, file.name);
}
