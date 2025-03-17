'use client';

import React from 'react';
import { ErrorBoundary } from './index.js';

interface ClientErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ReactNode;
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
}

/**
 * Client-side error boundary component for Next.js App Router
 * This component is explicitly marked with 'use client' directive
 * to ensure it only runs on the client side
 */
export default function ClientErrorBoundary({
  children,
  fallback,
  onError,
}: ClientErrorBoundaryProps) {
  return (
    <ErrorBoundary fallback={fallback} onError={onError}>
      {children}
    </ErrorBoundary>
  );
}
