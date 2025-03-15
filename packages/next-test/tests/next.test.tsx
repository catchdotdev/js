import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { TinyCatch, ErrorBoundary } from '@tinycatch/next';
import fetchMock from 'jest-fetch-mock';

// Mock the Next.js API route
jest.mock('next/router', () => ({
  useRouter: () => ({
    push: jest.fn(),
  }),
}));

describe('TinyCatch Next.js Integration', () => {
  beforeEach(() => {
    // @ts-ignore - fetchMock types are not properly recognized
    fetchMock.resetMocks();
    // @ts-ignore - fetchMock types are not properly recognized
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }));
  });

  it('should initialize TinyCatch', () => {
    // Mock the fetch function
    const mockFetch = jest.spyOn(global, 'fetch');

    // Initialize TinyCatch
    TinyCatch.init('test-api-key');

    // Verify that TinyCatch was initialized
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('should handle client-side errors with ErrorBoundary', () => {
    // Create a component that throws an error
    const ErrorComponent = () => {
      throw new Error('Test error');
      return null;
    };

    // Mock console.error to prevent test output noise
    const originalConsoleError = console.error;
    console.error = jest.fn();

    // Render the component with ErrorBoundary
    render(
      <ErrorBoundary>
        <ErrorComponent />
      </ErrorBoundary>,
    );

    // Verify that the error boundary caught the error and displayed the fallback UI
    expect(screen.getByText(/something went wrong/i)).toBeInTheDocument();

    // Restore console.error
    console.error = originalConsoleError;
  });

  it('should handle API errors with apiErrorHandler', async () => {
    // Mock the Next.js request and response objects
    const req = {
      url: '/api/test',
      method: 'GET',
      headers: {},
      query: {},
      body: {},
    } as any;

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    // Create a test error
    const error = new Error('Test API error');

    // Call the API error handler
    TinyCatch.apiErrorHandler(error, req, res);

    // Verify that the error was logged to TinyCatch
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/event'),
      expect.objectContaining({
        method: 'POST',
        body: expect.any(String),
      }),
    );

    // Verify that the response was set correctly
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Internal Server Error',
    });
  });

  it('should handle server-side errors with serverErrorHandler', () => {
    // Create a test error
    const error = new Error('Test server-side error');

    // Create a context object
    const context = {
      path: '/test-path',
      params: { id: '123' },
    };

    // Call the server error handler
    TinyCatch.serverErrorHandler(error, context);

    // Verify that the error was logged to TinyCatch
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/event'),
      expect.objectContaining({
        method: 'POST',
        body: expect.any(String),
      }),
    );
  });

  it('should wrap API handlers with withErrorHandler', async () => {
    // Create a handler that throws an error
    const handler = jest.fn().mockImplementation(() => {
      throw new Error('Test handler error');
    });

    // Wrap the handler with withErrorHandler
    const wrappedHandler = TinyCatch.withErrorHandler(handler);

    // Mock the Next.js request and response objects
    const req = {
      url: '/api/test',
      method: 'GET',
      headers: {},
      query: {},
      body: {},
    } as any;

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    // Call the wrapped handler
    await wrappedHandler(req, res);

    // Verify that the handler was called
    expect(handler).toHaveBeenCalled();

    // Verify that the error was logged to TinyCatch
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/event'),
      expect.objectContaining({
        method: 'POST',
        body: expect.any(String),
      }),
    );

    // Verify that the response was set correctly
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Internal Server Error',
    });
  });
});
