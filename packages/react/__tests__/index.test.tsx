import React from "react";
import ReactDOM from "react-dom";
import { ErrorBoundary } from "../lib/index";

jest.mock("@tinycatch/shared-browser", () => ({
  log: jest.fn(),
}));

const logMock = require("@tinycatch/shared-browser").log;

describe("ErrorBoundary", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
    container = null!;
  });

  it("renders children without error", () => {
    ReactDOM.render(
      <ErrorBoundary>
        <div data-testid="child">Hello, World!</div>
      </ErrorBoundary>,
      container
    );

    expect(container.querySelector("[data-testid='child']")?.textContent).toBe(
      "Hello, World!"
    );
  });

  it("catches an error and renders fallback UI", () => {
    const ThrowError = () => {
      throw new Error("Test Error");
    };

    ReactDOM.render(
      <ErrorBoundary>
        <ThrowError />
      </ErrorBoundary>,
      container
    );

    expect(container.textContent).toBe("Something went wrong.");
  });

  it("logs the error to the external service", () => {
    const ThrowError = () => {
      throw new Error("Test Error");
    };

    ReactDOM.render(
      <ErrorBoundary>
        <ThrowError />
      </ErrorBoundary>,
      container
    );

    expect(logMock).toHaveBeenCalledWith(
      "Error: Test Error",
      undefined,
      undefined,
      undefined,
      expect.any(Object)
    );
  });
});
