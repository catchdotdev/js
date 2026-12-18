'use client';

// The line above is for React Server Components (the Next.js app router): an
// error boundary is a class component, which only exists on the client side of
// that split. With it, a server component can import and render the boundary
// directly. Everywhere else the line does nothing.
import React, { Component, ErrorInfo, ReactNode } from 'react';
import { log, identify, init, traceparent } from '@catch.dev/core/browser';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Shown in place of the children once one of them has failed to render. */
  fallback?: ReactNode;
  /** Called with every error the boundary catches, after it is reported. */
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  /** Replaces the reporting function. For tests; apps do not need it. */
  log?: (
    message: string | Event,
    source?: string,
    line?: number,
    column?: number,
    err?: Error,
    moreMeta?: Record<string, any>,
  ) => Promise<boolean>;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  static displayName = 'ErrorBoundary';
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // The default is read here, when it is needed. It used to be added to a
    // copy of the props in the constructor, which React discards, so a
    // boundary without a `log` prop reported nothing.
    const report = this.props.log ?? log;
    try {
      // String(), not error.toString(): a component can throw anything, null
      // included.
      void report(String(error), undefined, undefined, undefined, error);
    } catch {
      // Reporting an error must not become one.
    }
    this.props.onError?.(error, errorInfo);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback !== undefined ? (
        this.props.fallback
      ) : (
        <div>Something went wrong.</div>
      );
    }
    return this.props.children;
  }
}

export { ErrorBoundary, identify, init, log, traceparent };
