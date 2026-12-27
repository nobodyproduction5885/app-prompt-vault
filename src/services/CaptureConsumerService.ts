import type { Database as BetterSqlite3Database } from "better-sqlite3";
import {
  captureBrokerClaimSchema,
  type CaptureBrokerClaimItem,
} from "../domain/captureIntake.js";
import { CaptureIntakeService } from "./CaptureIntakeService.js";
import {
  CaptureBrokerClient,
  readCaptureConsumerCredential,
  resolveCaptureProfileDirectory,
} from "./CaptureBrokerClient.js";

interface ClaimBatch {
  readonly items: readonly unknown[];
  readonly paused: boolean;
}

export interface ConsumeCaptureBatchOptions {
  readonly database: BetterSqlite3Database;
  readonly credentialPath: string;
  readonly profileDirectory?: string;
  readonly limit?: number;
}

export interface ConsumeCaptureBatchResult {
  readonly claimed: number;
  readonly imported: number;
  readonly replayed: number;
  readonly acknowledged: number;
  readonly rejected: number;
  readonly paused: boolean;
}

function boundedFailureCode(error: unknown): {
  readonly code: string;
  readonly retryable: boolean;
} {
  if (
    error instanceof Error &&
    (error.name === "ZodError" ||
      error.name === "CaptureDeliveryConflictError")
  ) {
    return { code: "PROMPT_VAULT_CONTRACT", retryable: false };
  }
  return { code: "PROMPT_VAULT_STORAGE", retryable: true };
}

async function nackSafely(
  client: CaptureBrokerClient,
  item: CaptureBrokerClaimItem,
  error: unknown,
): Promise<void> {
  const failure = boundedFailureCode(error);
  await client.request("nack", {
    deliveryId: item.deliveryId,
    claimToken: item.claimToken,
    code: failure.code,
    retryable: failure.retryable,
  });
}

export async function consumeCaptureBatch(
  options: ConsumeCaptureBatchOptions,
): Promise<ConsumeCaptureBatchResult> {
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 50);
  const credential = await readCaptureConsumerCredential(
    options.credentialPath,
  );
  const client = new CaptureBrokerClient(
    credential,
    options.profileDirectory ?? resolveCaptureProfileDirectory(),
  );
  const intake = new CaptureIntakeService(options.database);
  const batch = await client.request<ClaimBatch>("claim", { limit });

  let imported = 0;
  let replayed = 0;
  let acknowledged = 0;
  let rejected = 0;

  for (const raw of batch.items) {
    let item: CaptureBrokerClaimItem;
    try {
      item = captureBrokerClaimSchema.parse(raw);
    } catch {
      // A malformed claimed item cannot be safely acknowledged because its
      // delivery/claim identifiers are not trusted enough to nack either.
      throw new Error("Capture broker returned an invalid claimed item.");
    }

    try {
      const result = intake.importDelivery(item);
      if (result.created) imported += 1;
      else replayed += 1;

      await client.request("ack", {
        deliveryId: item.deliveryId,
        claimToken: item.claimToken,
        resultRef: result.record.resultRef,
      });
      acknowledged += 1;
    } catch (error) {
      try {
        await nackSafely(client, item, error);
        rejected += 1;
      } catch {
        // If nack/ack transport fails after durable import, do not alter the
        // intake record. The broker lease will make the delivery retryable.
        throw new Error(
          "Capture delivery was not acknowledged; durable Prompt Vault intake state was preserved for retry.",
        );
      }
    }
  }

  return {
    claimed: batch.items.length,
    imported,
    replayed,
    acknowledged,
    rejected,
    paused: batch.paused,
  };
}
