import '@testing-library/jest-dom';
import { createRequire } from 'node:module';
import { describe, it, expect, afterEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary, init } from '@catch.dev/react';

// These files run against more than one React: once from this package and once
// from react-test-v19 beside it (see jest.config.mjs).
it('runs against the React version this run names', () => {
  expect(React.version.split('.')[0]).toBe(String((globalThis as any).reactMajor));
});

it('has the react-dom and the scheduler that go with that React', () => {
  // Under another version of either, a test would say nothing about an app.
  const require = createRequire(import.meta.url);
  const reactDom = require('react-dom/package.json');
  expect(reactDom.version).toBe(React.version);
  const twoParts = (version: string) =>
    version.replace(/^[^\d]*/, '').split('.').slice(0, 2).join('.');
  expect(twoParts(require('scheduler/package.json').version)).toBe(
    twoParts(reactDom.dependencies.scheduler),
  );
});

describe('ErrorBoundary', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders children without error', () => {
    const testLog = jest.fn();
    render(
      <ErrorBoundary log={testLog as any}>
        <div data-testid="child">Hello, World!</div>
      </ErrorBoundary>,
    );
    expect(screen.getByTestId('child')).toHaveTextContent('Hello, World!');
    expect(testLog).not.toHaveBeenCalled();
  });

  it('catches an error and renders fallback UI', () => {
    const testLog = jest.fn();
    const ThrowError = () => {
      throw new Error('Test Error');
    };
    render(
      <ErrorBoundary log={testLog as any}>
        <ThrowError />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong.')).toBeInTheDocument();
    expect(testLog).toHaveBeenCalledTimes(1);
  });

  it('logs the error to the external service', () => {
    const testLog = jest.fn();
    const ThrowError = () => {
      throw new Error('Test Error');
    };
    render(
      <ErrorBoundary log={testLog as any}>
        <ThrowError />
      </ErrorBoundary>,
    );
    expect(testLog).toHaveBeenCalledWith(
      'Error: Test Error',
      undefined,
      undefined,
      undefined,
      expect.any(Object),
    );
  });
  it('reports to catch.dev on its own, with no log prop', async () => {
    // What every app does: wrap the tree and pass nothing. The boundary used
    // to report only when handed a `log` prop, so it reported nothing.
    const send = jest.fn(async () => ({
      status: 200,
      headers: { get: () => null },
    }));
    window.fetch = send as any;
    init('test-key', '1.0.0', 'test', 'https://ingest.example');
    const ThrowError = () => {
      throw new Error('Render failed');
    };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <ThrowError />
      </ErrorBoundary>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    quiet.mockRestore();

    const sent = send.mock.calls.map(
      (call) => JSON.parse(((call as unknown[])[1] as RequestInit).body as string),
    );
    const fromBoundary = sent.filter(
      (body) => body.message === 'Error: Render failed',
    );
    expect(fromBoundary).toHaveLength(1);
    expect(fromBoundary[0].stack).toContain('Render failed');
    expect(fromBoundary[0].key).toBe('test-key');
  });

  it("shows the app's fallback and tells onError", () => {
    const testLog = jest.fn(async () => true);
    const onError = jest.fn();
    const ThrowError = () => {
      throw new Error('Test Error');
    };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary
        log={testLog}
        onError={onError}
        fallback={<p data-testid="fallback">Try again later</p>}
      >
        <ThrowError />
      </ErrorBoundary>,
    );
    quiet.mockRestore();

    expect(screen.getByTestId('fallback')).toHaveTextContent('Try again later');
    expect(screen.queryByText('Something went wrong.')).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0] as unknown[])[0]).toBeInstanceOf(Error);
  });

  it('reports a component that throws something that is not an Error', () => {
    const testLog = jest.fn(async () => true);
    const ThrowNull = () => {
      throw null;
    };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary log={testLog}>
        <ThrowNull />
      </ErrorBoundary>,
    );
    quiet.mockRestore();

    // error.toString() on null threw inside the boundary, and nothing was reported.
    expect(testLog).toHaveBeenCalledTimes(1);
    expect((testLog.mock.calls[0] as unknown[])[0]).toBe('null');
    expect(screen.getByText('Something went wrong.')).toBeInTheDocument();
  });

  it('still renders the fallback when reporting itself fails', () => {
    const brokenLog = jest.fn(() => {
      throw new Error('reporting is down');
    });
    const ThrowError = () => {
      throw new Error('Test Error');
    };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary log={brokenLog as any}>
        <ThrowError />
      </ErrorBoundary>,
    );
    quiet.mockRestore();

    expect(screen.getByText('Something went wrong.')).toBeInTheDocument();
  });
});
