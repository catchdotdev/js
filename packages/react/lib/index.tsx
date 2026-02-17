import React, { Component, ErrorInfo, ReactNode } from 'react';
import { log, identify, init } from '@catch.dev/core/browser';

interface ErrorBoundaryProps {
  children: ReactNode;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  log?: (
    message: string | Event,
    source?: string,
    line?: number,
    column?: number,
    err?: Error,
    moreMeta?: Record<string, any>,
  ) => Promise<Boolean>;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  static displayName = 'ErrorBoundary';
  state = {
    hasError: false,
  };

  constructor(props: ErrorBoundaryProps) {
    const updatedProps = { ...props, log: props.log || log };
    super(updatedProps);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.props.log &&
      this.props.log(error.toString(), undefined, undefined, undefined, error);
    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      const fallbackUI: JSX.Element = <div>Something went wrong.</div>;
      return fallbackUI;
    }
    return <>{this.props.children}</>;
  }
}

export { ErrorBoundary, identify, init, log };
