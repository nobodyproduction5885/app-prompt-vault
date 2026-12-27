import { randomUUID } from "node:crypto";
import type { Database as BetterSqlite3Database } from "better-sqlite3";
import {
  captureClaimItemSchema,
  captureDeliveryFingerprint,
  captureSourceSchema,
  type CaptureIntakeRecord,
} from "../domain/captureIntake.js";

interface CaptureIntakeRow {
  id: string;
  delivery_id: string;
  payload_hash: string;
  capture_id: string;
  request_id: string;
  kind: "text" | "link";
  content: string;
  captured_at: number;
  source_json: string;
  note: string;
  action: CaptureIntakeRecord["action"];
  target: string;
  status: CaptureIntakeRecord["status"];
  result_ref: string;
  compiler_entry_id: string | null;
  created_prompt_id: string | null;
  created_component_ref: string | null;
  imported_at: string;
  updated_at: string;
}

export interface ImportCaptureResult {
  readonly created: boolean;
  readonly record: CaptureIntakeRecord;
}

export class CaptureDeliveryConflictError extends Error {
  public constructor(public readonly deliveryId: string) {
    super(
      "Capture delivery ID was already imported with different immutable content.",
    );
    this.name = "CaptureDeliveryConflictError";
  }
}

export class CaptureIntakeService {
  public constructor(private readonly database: BetterSqlite3Database) {}

  public importDelivery(candidate: unknown): ImportCaptureResult {
    const item = captureClaimItemSchema.parse(candidate);
    // A nested SQLite transaction only releases a savepoint. Its receipt must
    // never authorize broker acknowledgement before the outer COMMIT.
    if (this.database.inTransaction) {
      throw new Error("Capture intake requires its own durable transaction.");
    }
    const payloadHash = captureDeliveryFingerprint(item);
    const existing = this.findByDeliveryId(item.deliveryId);
    if (existing) {
      if (existing.payload_hash !== payloadHash) {
        throw new CaptureDeliveryConflictError(item.deliveryId);
      }
      return { created: false, record: this.mapRow(existing) };
    }

    const now = new Date().toISOString();
    const id = randomUUID();
    const resultRef = `prompt-vault-intake:${id}`;

    return this.database.transaction(() => {
      const raced = this.findByDeliveryId(item.deliveryId);
      if (raced) {
        if (raced.payload_hash !== payloadHash) {
          throw new CaptureDeliveryConflictError(item.deliveryId);
        }
        return { created: false, record: this.mapRow(raced) };
      }

      this.database
        .prepare(
          `INSERT INTO capture_intake (
             id, delivery_id, payload_hash, capture_id, request_id, kind,
             content, captured_at, source_json, note, action, target, status,
             result_ref, imported_at, updated_at
           ) VALUES (
             @id, @deliveryId, @payloadHash, @captureId, @requestId, @kind,
             @content, @capturedAt, @sourceJson, @note, @action, @target,
             'pending-review', @resultRef, @now, @now
           )`,
        )
        .run({
          id,
          deliveryId: item.deliveryId,
          payloadHash,
          captureId: item.capture.captureId,
          requestId: item.capture.requestId,
          kind: item.capture.kind,
          content: item.capture.content,
          capturedAt: item.capture.capturedAt,
          sourceJson: JSON.stringify(item.capture.source),
          note: item.capture.note,
          action: item.action,
          target: item.target,
          resultRef,
          now,
        });

      return {
        created: true,
        record: this.getById(id),
      };
    })();
  }

  public list(
    status?: CaptureIntakeRecord["status"],
  ): readonly CaptureIntakeRecord[] {
    const rows = status
      ? (this.database
          .prepare(
            "SELECT * FROM capture_intake WHERE status = ? ORDER BY imported_at DESC, rowid DESC",
          )
          .all(status) as CaptureIntakeRow[])
      : (this.database
          .prepare(
            "SELECT * FROM capture_intake ORDER BY imported_at DESC, rowid DESC",
          )
          .all() as CaptureIntakeRow[]);
    return rows.map((row) => this.mapRow(row));
  }

  public getById(id: string): CaptureIntakeRecord {
    const row = this.database
      .prepare("SELECT * FROM capture_intake WHERE id = ?")
      .get(id) as CaptureIntakeRow | undefined;
    if (!row) {
      throw new Error("Capture intake record was not found.");
    }
    return this.mapRow(row);
  }

  public markCompilerAppended(id: string, compilerEntryId: string): CaptureIntakeRecord {
    return this.updateDisposition(id, {
      status: "compiler-appended",
      compilerEntryId,
    });
  }

  public markPromptCreated(id: string, promptId: string): CaptureIntakeRecord {
    return this.updateDisposition(id, {
      status: "prompt-created",
      createdPromptId: promptId,
    });
  }

  public markComponentCreated(
    id: string,
    componentRef: string,
  ): CaptureIntakeRecord {
    return this.updateDisposition(id, {
      status: "component-created",
      createdComponentRef: componentRef,
    });
  }

  public dismiss(id: string): CaptureIntakeRecord {
    const record = this.getById(id);
    if (record.status !== "pending-review") {
      throw new Error("Only pending capture intake records can be dismissed.");
    }
    return this.updateDisposition(id, { status: "dismissed" });
  }

  private updateDisposition(
    id: string,
    patch: {
      readonly status: CaptureIntakeRecord["status"];
      readonly compilerEntryId?: string;
      readonly createdPromptId?: string;
      readonly createdComponentRef?: string;
    },
  ): CaptureIntakeRecord {
    this.getById(id);
    const now = new Date().toISOString();
    this.database
      .prepare(
        `UPDATE capture_intake
         SET status = @status,
             compiler_entry_id = COALESCE(@compilerEntryId, compiler_entry_id),
             created_prompt_id = COALESCE(@createdPromptId, created_prompt_id),
             created_component_ref = COALESCE(@createdComponentRef, created_component_ref),
             updated_at = @now
         WHERE id = @id`,
      )
      .run({
        id,
        status: patch.status,
        compilerEntryId: patch.compilerEntryId ?? null,
        createdPromptId: patch.createdPromptId ?? null,
        createdComponentRef: patch.createdComponentRef ?? null,
        now,
      });
    return this.getById(id);
  }

  private findByDeliveryId(deliveryId: string): CaptureIntakeRow | undefined {
    return this.database
      .prepare("SELECT * FROM capture_intake WHERE delivery_id = ?")
      .get(deliveryId) as CaptureIntakeRow | undefined;
  }

  private mapRow(row: CaptureIntakeRow): CaptureIntakeRecord {
    let source: CaptureIntakeRecord["source"];
    try {
      source = captureSourceSchema.parse(JSON.parse(row.source_json));
    } catch {
      throw new Error("Stored capture source metadata is invalid.");
    }

    return {
      id: row.id,
      deliveryId: row.delivery_id,
      captureId: row.capture_id,
      requestId: row.request_id,
      kind: row.kind,
      content: row.content,
      capturedAt: row.captured_at,
      source,
      note: row.note,
      action: row.action,
      target: row.target,
      status: row.status,
      resultRef: row.result_ref,
      ...(row.compiler_entry_id
        ? { compilerEntryId: row.compiler_entry_id }
        : {}),
      ...(row.created_prompt_id
        ? { createdPromptId: row.created_prompt_id }
        : {}),
      ...(row.created_component_ref
        ? { createdComponentRef: row.created_component_ref }
        : {}),
      importedAt: row.imported_at,
      updatedAt: row.updated_at,
    };
  }
}
