// Type declarations for Next.js modules
declare module 'next/app' {
  import { ComponentType } from 'react';

  export interface AppProps {
    Component: ComponentType<any>;
    pageProps: any;
  }
}

declare module '@tinycatch/next' {
  import { Component, ErrorInfo, ReactNode } from 'react';

  export interface NextApiRequest {
    url?: string;
    method?: string;
    headers?: Record<string, any>;
    query?: Record<string, any>;
    body?: any;
  }

  export interface NextApiResponse {
    status(code: number): NextApiResponse;
    json(data: any): void;
  }

  export class ErrorBoundary extends Component<{
    children: ReactNode;
    onError?: (error: Error, errorInfo: ErrorInfo) => void;
    fallback?: ReactNode;
  }> {}

  export class TinyCatch {
    static init(apiKey: string): void;
    static identify(userId: string, userInfo?: Record<string, any>): void;
    static apiErrorHandler(
      error: Error,
      req: NextApiRequest,
      res: NextApiResponse,
      userId?: string,
    ): void;
    static withErrorHandler(
      handler: (
        req: NextApiRequest,
        res: NextApiResponse,
      ) => Promise<void> | void,
      options?: { userId?: string },
    ): (req: NextApiRequest, res: NextApiResponse) => Promise<void>;
    static serverErrorHandler(
      error: Error,
      context: { path?: string; params?: any },
      userId?: string,
    ): void;
  }
}
