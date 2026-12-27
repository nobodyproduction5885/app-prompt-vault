// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureInboxPanel } from "../CaptureInboxPanel";

const intakeApi = vi.hoisted(() => ({
  listCaptureIntake: vi.fn(),
  markCaptureCompilerAppended: vi.fn(),
  dismissCaptureIntake: vi.fn(),
}));

const compilerStore = vi.hoisted(() => ({
  loadActiveCompilerSession: vi.fn(),
  saveActiveCompilerSession: vi.fn(),
}));

const toast = vi.hoisted(() => ({
  addToast: vi.fn(),
}));

vi.mock("../../services/captureIntakeApi", () => intakeApi);
vi.mock("../../lib/tauri", () => ({ isTauriAvailable: () => true }));
vi.mock("../../services/compilerSessionStore", () => compilerStore);
vi.mock("../Toast", () => ({
  useToast: () => toast,
}));

const record = {
  id: "11111111-1111-4111-8111-111111111111",
  deliveryId: "delivery-1",
  captureId: "capture-1",
  requestId: "request-1",
  kind: "text" as const,
  content: "EXACT CAPTURE BODY",
  capturedAt: 1_800_000_000_000,
  source: {
    adapter: "edge" as const,
    title: "Synthetic source",
    pageUrl: "https://example.invalid/private-looking-path",
  },
  note: "SOURCE NOTE",
  action: "prompt-vault.capture.review" as const,
  target: "inbox",
  status: "pending-review" as const,
  resultRef: "prompt-vault-intake:11111111-1111-4111-8111-111111111111",
  importedAt: "2026-09-27T00:00:00.000Z",
  updatedAt: "2026-09-27T00:00:00.000Z",
};

const emptySession = {
  schema: "prompt-vault-compiler-session/1" as const,
  id: "session-1",
  entries: [],
  captureHistory: [],
  mode: "blocks" as const,
  separator: "\n\n",
  deduplicateExact: false,
  revision: 0,
};

describe("CaptureInboxPanel", () => {
  beforeEach(() => {
    intakeApi.listCaptureIntake.mockReset().mockResolvedValue([record]);
    intakeApi.markCaptureCompilerAppended.mockReset().mockResolvedValue(undefined);
    intakeApi.dismissCaptureIntake.mockReset().mockResolvedValue(undefined);
    compilerStore.loadActiveCompilerSession.mockReset().mockResolvedValue(emptySession);
    compilerStore.saveActiveCompilerSession.mockReset().mockResolvedValue(undefined);
    toast.addToast.mockReset();
  });

  afterEach(() => cleanup());

  it("keeps provenance separate and appends only exact captured content", async () => {
    render(<CaptureInboxPanel />);
    expect(await screen.findByDisplayValue("EXACT CAPTURE BODY")).toBeVisible();
    expect(screen.getByText("Synthetic source")).toBeVisible();
    expect(screen.getByText("SOURCE NOTE")).toBeVisible();

    fireEvent.click(
      screen.getByRole("button", { name: "Append to active compiler" }),
    );

    await waitFor(() =>
      expect(compilerStore.saveActiveCompilerSession).toHaveBeenCalledTimes(1),
    );
    const saved = compilerStore.saveActiveCompilerSession.mock.calls[0][0];
    expect(saved.entries).toEqual([
      {
        id: `intake:${record.id}`,
        text: "EXACT CAPTURE BODY",
        enabled: true,
      },
    ]);
    expect(JSON.stringify(saved.entries)).not.toContain(
      "example.invalid/private-looking-path",
    );
    expect(JSON.stringify(saved.entries)).not.toContain("SOURCE NOTE");
    expect(intakeApi.markCaptureCompilerAppended).toHaveBeenCalledWith(
      record.id,
    );
  });

  it("reconciles an already-persisted deterministic compiler entry without duplicating it", async () => {
    compilerStore.loadActiveCompilerSession.mockResolvedValue({
      ...emptySession,
      entries: [
        {
          id: `intake:${record.id}`,
          text: "EXACT CAPTURE BODY",
          enabled: true,
        },
      ],
      captureHistory: [`intake:${record.id}`],
      revision: 1,
    });

    render(<CaptureInboxPanel />);
    await screen.findByDisplayValue("EXACT CAPTURE BODY");
    fireEvent.click(
      screen.getByRole("button", { name: "Append to active compiler" }),
    );

    await waitFor(() =>
      expect(intakeApi.markCaptureCompilerAppended).toHaveBeenCalledWith(
        record.id,
      ),
    );
    expect(compilerStore.saveActiveCompilerSession).not.toHaveBeenCalled();
  });

  it("dismisses a pending candidate without mutating compiler state", async () => {
    render(<CaptureInboxPanel />);
    await screen.findByDisplayValue("EXACT CAPTURE BODY");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() =>
      expect(intakeApi.dismissCaptureIntake).toHaveBeenCalledWith(record.id),
    );
    expect(compilerStore.loadActiveCompilerSession).not.toHaveBeenCalled();
    expect(compilerStore.saveActiveCompilerSession).not.toHaveBeenCalled();
  });

  it("requires an explicit active compiler session before append", async () => {
    compilerStore.loadActiveCompilerSession.mockResolvedValue(null);
    render(<CaptureInboxPanel />);
    await screen.findByDisplayValue("EXACT CAPTURE BODY");
    fireEvent.click(
      screen.getByRole("button", { name: "Append to active compiler" }),
    );

    expect(
      await screen.findByText(
        "Start a clipboard compiler session before appending this capture.",
      ),
    ).toBeVisible();
    expect(compilerStore.saveActiveCompilerSession).not.toHaveBeenCalled();
    expect(intakeApi.markCaptureCompilerAppended).not.toHaveBeenCalled();
  });
});
