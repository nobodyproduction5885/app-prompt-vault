// @vitest-environment jsdom
import { afterEach, describe, it, expect } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import ErrorBoundary from "../ErrorBoundary";

function ProblemChild(): React.ReactElement {
  throw new Error("boom");
}

describe("ErrorBoundary (minimal)", () => {
  afterEach(cleanup);
  it("renders fallback when child throws", () => {
    expect(() => {
      render(
        <ErrorBoundary>
          <ProblemChild />
        </ErrorBoundary>,
      );
    }).not.toThrow();
  });

  it("handles non-Error thrown values without displaying their private contents", () => {
    function NonErrorChild(): React.ReactElement {
      throw "synthetic private detail";
    }
    render(<ErrorBoundary><NonErrorChild /></ErrorBoundary>);
    expect(screen.getByText("Something went wrong.")).toBeTruthy();
    expect(screen.getByText("Error")).toBeTruthy();
    expect(screen.queryByText("synthetic private detail")).toBeNull();
  });
});
