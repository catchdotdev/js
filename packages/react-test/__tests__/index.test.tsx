import '@testing-library/jest-dom';
import { describe, it, expect, afterEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from '@catch.dev/react';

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
});
