import { createHash, randomUUID } from "node:crypto";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";

const MAX_CAPTURE_FRAME_BYTES = 256 * 1024;

const consumerCredentialSchema = z
  .object({
    id: z.string().min(1).max(96).optional(),
    role: z.literal("consumer"),
    token: z.string().regex(/^[0-9a-fA-F]{64}$/),
  })
  .passthrough();

export type CaptureConsumerCredential = z.infer<
  typeof consumerCredentialSchema
>;

export function resolveCaptureProfileDirectory(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.PROMPT_VAULT_CAPTURE_PROFILE_DIR?.trim();
  if (explicit) return path.resolve(explicit);

  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (!localAppData) {
      throw new Error("Capture profile directory is unavailable.");
    }
    return path.join(localAppData, "NobodyWorld", "Capture");
  }

  const xdg = env.XDG_DATA_HOME?.trim();
  return xdg
    ? path.join(xdg, "nobodyworld-capture")
    : path.join(os.homedir(), ".local", "share", "nobodyworld-capture");
}

function captureEndpoint(directory: string): string {
  if (process.platform === "win32") {
    const suffix = createHash("sha256")
      .update(directory.toLowerCase())
      .digest("hex")
      .slice(0, 24);
    return `\\\\.\\pipe\\nobodyworld-capture-${suffix}`;
  }
  return path.join(directory, "broker.sock");
}

export async function readCaptureConsumerCredential(
  filePath: string,
): Promise<CaptureConsumerCredential> {
  const metadata = await stat(filePath);
  if (metadata.size > 8192) {
    throw new Error("Capture consumer credential file is oversized.");
  }
  const content = await readFile(filePath, "utf8");
  let candidate: unknown;
  try {
    candidate = JSON.parse(content);
  } catch {
    throw new Error("Capture consumer credential file is not valid JSON.");
  }
  return consumerCredentialSchema.parse(candidate);
}

export class CaptureBrokerClient {
  public constructor(
    private readonly credential: CaptureConsumerCredential,
    private readonly profileDirectory = resolveCaptureProfileDirectory(),
  ) {}

  public request<T>(
    op: "claim" | "ack" | "nack" | "renew" | "delivery_status",
    args: Record<string, unknown>,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const body = Buffer.from(
        JSON.stringify({
          v: 1,
          id,
          op,
          args,
          token: this.credential.token,
        }),
      );
      if (body.length > MAX_CAPTURE_FRAME_BYTES) {
        reject(new Error("Capture broker request exceeds the frame limit."));
        return;
      }

      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      const socket = net.createConnection(captureEndpoint(this.profileDirectory));
      let data = Buffer.alloc(0);
      let expectedLength: number | null = null;
      let settled = false;

      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(error);
      };

      socket.setTimeout(10_000, () =>
        fail(new Error("Capture broker request timed out.")),
      );
      socket.once("connect", () => {
        socket.write(Buffer.concat([header, body]));
      });
      socket.once("error", () =>
        fail(new Error("Capture broker is unavailable.")),
      );
      socket.on("data", (chunk) => {
        if (data.length + chunk.length > MAX_CAPTURE_FRAME_BYTES + 4) {
          fail(new Error("Capture broker response exceeds the frame limit."));
          return;
        }
        data = Buffer.concat([data, chunk]);

        if (expectedLength === null && data.length >= 4) {
          expectedLength = data.readUInt32LE(0);
          if (
            expectedLength < 1 ||
            expectedLength > MAX_CAPTURE_FRAME_BYTES
          ) {
            fail(new Error("Capture broker returned an invalid frame."));
            return;
          }
        }

        if (
          expectedLength !== null &&
          data.length >= expectedLength + 4
        ) {
          try {
            if (data.length !== expectedLength + 4) {
              throw new Error("Capture broker returned trailing data.");
            }
            const response = JSON.parse(
              data.subarray(4).toString("utf8"),
            ) as {
              v?: unknown;
              id?: unknown;
              ok?: unknown;
              result?: unknown;
              error?: {
                code?: unknown;
                message?: unknown;
                retryable?: unknown;
              };
            };
            if (response.v !== 1 || response.id !== id) {
              throw new Error("Capture broker response correlation failed.");
            }
            if (response.ok !== true) {
              const code =
                typeof response.error?.code === "string"
                  ? response.error.code
                  : "CAPTURE_BROKER";
              throw new Error(`Capture broker rejected the request (${code}).`);
            }
            settled = true;
            socket.end();
            resolve(response.result as T);
          } catch (error) {
            fail(
              error instanceof Error
                ? error
                : new Error("Capture broker response was invalid."),
            );
          }
        }
      });
      socket.once("end", () => {
        if (!settled) {
          fail(new Error("Capture broker response was truncated."));
        }
      });
    });
  }
}
