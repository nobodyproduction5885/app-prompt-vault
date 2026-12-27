import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StructuredLogger } from "../src/observability/logger.js";
import { CaptureIntakeService } from "../src/services/CaptureIntakeService.js";
import { PromptVaultService } from "../src/services/PromptVaultService.js";

const databases: Database.Database[] = [];
const tempDirectories: string[] = [];

function fixture() {
  const database = new Database(":memory:");
  databases.push(database);
  new PromptVaultService(database, {
    logger: new StructuredLogger({ level: "error" }),
  });
  return {
    database,
    intake: new CaptureIntakeService(database),
  };
}

function delivery(overrides: Record<string, unknown> = {}) {
  return {
    deliveryId: "delivery-1",
    claimToken: "claim-token-1",
    claimUntil: 1_800_000_000_000,
    action: "prompt-vault.capture.review",
    target: "inbox",
    capture: {
      protocolVersion: 1,
      requestId: "request-1",
      captureId: "capture-1",
      kind: "text",
      content: " exact synthetic capture \n",
      capturedAt: 1_800_000_000_000,
      source: {
        adapter: "edge",
        title: "Synthetic page",
        pageUrl: "https://example.invalid/page",
      },
      destinationId: "prompt-vault",
      destinationRevision: 1,
      note: "Synthetic note",
    },
    ...overrides,
  };
}

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close();
  while (tempDirectories.length > 0) {
    await rm(tempDirectories.pop()!, { recursive: true, force: true });
  }
});

describe("CaptureIntakeService", () => {
  it("persists one durable review candidate before acknowledgement identity is returned", () => {
    const { intake } = fixture();
    const imported = intake.importDelivery(delivery());

    expect(imported.created).toBe(true);
    expect(imported.record).toMatchObject({
      deliveryId: "delivery-1",
      captureId: "capture-1",
      content: " exact synthetic capture \n",
      status: "pending-review",
      resultRef: expect.stringMatching(/^prompt-vault-intake:/),
      source: {
        adapter: "edge",
        title: "Synthetic page",
      },
    });
    expect(intake.list()).toEqual([imported.record]);
  });

  it("replays the same delivery ID safely across a new broker claim token", () => {
    const { intake } = fixture();
    const first = intake.importDelivery(delivery());
    const replay = intake.importDelivery(
      delivery({
        claimToken: "claim-token-after-retry",
        claimUntil: 1_800_000_060_000,
      }),
    );

    expect(replay.created).toBe(false);
    expect(replay.record.id).toBe(first.record.id);
    expect(replay.record.resultRef).toBe(first.record.resultRef);
    expect(intake.list()).toHaveLength(1);
  });

  it("rejects conflicting immutable content under an existing delivery ID", () => {
    const { intake } = fixture();
    intake.importDelivery(delivery());

    expect(() =>
      intake.importDelivery(
        delivery({
          capture: {
            ...(delivery().capture as Record<string, unknown>),
            content: "different content",
          },
        }),
      ),
    ).toThrow(/different immutable content/i);
    expect(intake.list()).toHaveLength(1);
  });

  it("never stores the transient broker claim token", () => {
    const { intake, database } = fixture();
    intake.importDelivery(delivery());

    const columns = database
      .prepare("PRAGMA table_info(capture_intake)")
      .all() as Array<{ name: string }>;
    expect(columns.map(({ name }) => name)).not.toContain("claim_token");

    const serializedRows = JSON.stringify(
      database.prepare("SELECT * FROM capture_intake").all(),
    );
    expect(serializedRows).not.toContain("claim-token-1");
  });

  it("survives database close/reopen and replays the same broker delivery identity", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "prompt-vault-intake-"));
    tempDirectories.push(directory);
    const databasePath = path.join(directory, "prompt-vault.db");

    const firstDatabase = new Database(databasePath);
    new PromptVaultService(firstDatabase, {
      logger: new StructuredLogger({ level: "error" }),
    });
    const firstIntake = new CaptureIntakeService(firstDatabase);
    const first = firstIntake.importDelivery(delivery());
    firstDatabase.close();

    const reopened = new Database(databasePath);
    databases.push(reopened);
    new PromptVaultService(reopened, {
      logger: new StructuredLogger({ level: "error" }),
    });
    const reopenedIntake = new CaptureIntakeService(reopened);
    expect(reopenedIntake.list()).toHaveLength(1);

    const replay = reopenedIntake.importDelivery(
      delivery({
        claimToken: "new-claim-after-restart",
        claimUntil: 1_800_000_120_000,
      }),
    );
    expect(replay.created).toBe(false);
    expect(replay.record.id).toBe(first.record.id);
    expect(replay.record.resultRef).toBe(first.record.resultRef);
  });

  it("keeps disposition explicit and prevents dismissing a processed record", () => {
    const { intake } = fixture();
    const imported = intake.importDelivery(delivery());
    const appended = intake.markCompilerAppended(
      imported.record.id,
      `intake:${imported.record.id}`,
    );
    expect(appended.status).toBe("compiler-appended");

    expect(() => intake.dismiss(imported.record.id)).toThrow(
      /Only pending/i,
    );
  });
});
