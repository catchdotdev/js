import React, { Component, ErrorInfo, ReactNode } from 'react';
import { log as tcLog } from '@tinycatch/core/browser';

interface ErrorBoundaryProps {
  children: ReactNode;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  fallback?: ReactNode;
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
  static displayName = 'TinyCatchErrorBoundary';

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // Use the provided log function or fall back to the default TinyCatch log
    const logFn = this.props.log || tcLog;
    logFn(error.toString(), undefined, undefined, undefined, error, {
      componentStack: errorInfo.componentStack,
      isClientSide: true,
    });

    // Call the onError callback if provided
    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      // Use the provided fallback UI or a default error message
      return (
        this.props.fallback || (
          <div
            style={{
              padding: '20px',
              backgroundColor: '#f8d7da',
              color: '#721c24',
              borderRadius: '4px',
              margin: '10px 0',
            }}
          >
            <h2>Something went wrong</h2>
            <p>The application encountered an unexpected error.</p>
          </div>
        )
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
