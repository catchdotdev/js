'use client';
// import { ErrorBoundary } from '@tinycatch/next';
import React from 'react';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // return <ErrorBoundary>{children}</ErrorBoundary>;
  return children;
}
