import http from 'node:http';
import { test, expect, type Page } from '@playwright/test';

type Sent = { url: string; body: any };

/** Answer what the page sends to catch.dev, and keep it. */
async function captureEvents(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route('https://api.catch.dev/**', async (route) => {
    const request = route.request();
    sent.push({ url: request.url(), body: request.postDataJSON() });
    await route.fulfill({ status: 200, body: '' });
  });
  return sent;
}

const withMessage = (sent: Sent[], text: string) =>
  sent.filter((event) => String(event.body.message).includes(text));

test.describe('a Next.js app using @catch.dev/next', () => {
  test('is built with the Next.js this run names', async ({ request }) => {
    // The same app and tests run against several Next.js versions (see
    // playwright.config.ts in this package and in next-browser-test-v*).
    const versions = await (await request.get('/api/versions')).json();
    expect(process.env.EXPECTED_NEXT_MAJOR).toBeTruthy();
    expect(versions.next.split('.')[0]).toBe(process.env.EXPECTED_NEXT_MAJOR);
    expect(versions.react.split('.')[0]).toBe(process.env.EXPECTED_REACT_MAJOR);
  });

  test('renders on the server and in the browser, and sends nothing until something happens', async ({
    page,
    request,
  }) => {
    // The page's module calls init() at the top, and Next runs it on the
    // server first. The HTML arriving at all shows that did not fail.
    const html = await (await request.get('/')).text();
    expect(html).toContain('Catch Next.js Test');
    expect(html).toContain('All good.');

    const sent = await captureEvents(page);
    await page.goto('/');
    await expect(page.getByText('Catch Next.js Test')).toBeVisible();
    await page.waitForTimeout(1000);
    expect(sent).toHaveLength(0);
  });

  test('reports an uncaught error from the page', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('/');
    await page.getByText('Trigger Uncaught Error').click();

    await expect
      .poll(() => withMessage(sent, 'Test uncaught error').length)
      .toBe(1);
    const [event] = withMessage(sent, 'Test uncaught error');
    expect(event.url).toBe('https://api.catch.dev/api/v1/event');
    expect(event.body.key).toBe('test-api-key');
    expect(event.body.stack).toContain('Test uncaught error');
    expect(event.body.meta.runtime).toBe('browser');
  });

  test('does not report an error the app caught itself', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('/');
    await page.getByText('Trigger Client Error').click();
    await expect(page.getByText('Error: Test client-side error')).toBeVisible();
    await page.waitForTimeout(1000);

    // The click says that the site is in use, once. Nothing else is sent.
    expect(sent.map((event) => event.body.type)).toEqual(['activity']);
  });

  test("reports a render error through the ErrorBoundary and shows the app's fallback", async ({
    page,
  }) => {
    const sent = await captureEvents(page);
    await page.goto('/');
    await expect(page.getByText('All good.')).toBeVisible();
    await page.getByText('Trigger Render Error').click();

    // The boundary is built on the app's own React, not a copy inside the SDK.
    await expect(page.getByText('That part of the page failed.')).toBeVisible();
    await expect
      .poll(() => withMessage(sent, 'Error: Render failed').length)
      .toBe(1);
    expect(withMessage(sent, 'Error: Render failed')[0].body.stack).toContain(
      'Render failed',
    );
  });

  // Pages with no 'use client' line of their own (see their source): one takes
  // the boundary from @catch.dev/next, the other from @catch.dev/react.
  for (const path of ['/server', '/server-react']) {
    test(`a server component can render the ErrorBoundary directly (${path})`, async ({
      page,
      request,
    }) => {
      const html = await (await request.get(path)).text();
      expect(html).toContain('Rendered by a server component');
      expect(html).toContain('Break this part');

      const sent = await captureEvents(page);
      await page.goto(path);
      await page.getByText('Break this part').click();

      await expect(page.getByText('That part of the page failed.')).toBeVisible();
      await expect
        .poll(() => withMessage(sent, 'Render failed under a server component').length)
        .toBe(1);
    });
  }

  test('reports an error from a route handler, from the server', async ({
    request,
  }) => {
    // Stands in for catch.dev: the route handler is configured to send here.
    const received: any[] = [];
    const sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        received.push({ path: req.url, body: JSON.parse(raw) });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => sink.listen(3998, '127.0.0.1', resolve));
    try {
      const response = await request.get('/api/error');
      expect(response.status()).toBe(500);

      await expect.poll(() => received.length).toBe(1);
      expect(received[0].path).toBe('/api/v1/event');
      expect(received[0].body).toMatchObject({
        message: 'Test API error',
        key: 'test-api-key',
        environment: 'test',
      });
      expect(received[0].body.meta.runtime).toBe('node');
    } finally {
      await new Promise((resolve) => sink.close(resolve));
    }
  });

  test('reports what server code throws and Next.js deals with, from the hook the README shows', async ({
    page,
    request,
  }) => {
    test.skip(process.env.EXPECTED_NEXT_MAJOR === '14', 'Next.js 14 has no onRequestError hook');
    const received: any[] = [];
    const sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        received.push(JSON.parse(raw));
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => sink.listen(3998, '127.0.0.1', resolve));
    try {
      await captureEvents(page); // what the page itself sends goes nowhere
      // Each from a caller whose request names its trace, with a span of its own.
      const trace = '4bf92f3577b34da6a3ce929d0e0e4736';
      const from = (span: string) => ({ headers: { traceparent: `00-${trace}-${span}-01` } });
      expect((await request.get('/api/thrown', from('00f067aa0ba902b7'))).status()).toBe(500);
      expect((await request.get('/thrown', from('b7ad6b7169203331'))).status()).toBe(500);
      await page.goto('/action');
      await page.getByRole('button', { name: 'Save' }).click();

      await expect.poll(() => received.length).toBe(3);
      const seen = received.map(({ message, meta, traceId, spanId }) => [
        message,
        meta.method,
        meta.route,
        traceId,
        spanId,
      ]);
      expect(seen).toEqual(
        expect.arrayContaining([
          ['Thrown by a route handler', 'GET', '/api/thrown', trace, '00f067aa0ba902b7'],
          ['Thrown by a server component', 'GET', '/thrown', trace, 'b7ad6b7169203331'],
          // The page's own request to the action names no trace.
          ['Thrown by a server action', 'POST', '/action', undefined, undefined],
        ]),
      );
      for (const event of received) {
        expect(event).toMatchObject({ key: 'test-api-key', environment: 'test' });
        expect(event.stack).toContain(event.message);
        expect(event.meta.runtime).toBe('node');
        expect(event.meta.traceparent).toBeUndefined();
      }
    } finally {
      await new Promise((resolve) => sink.close(resolve));
    }
  });

  test('reports from a route handler that imports the main entry, as browser code does', async ({
    request,
  }) => {
    // The main entry is a client module. Next.js lets server code render what
    // a client module exports, and throws when server code calls it: a route
    // handler that reported with `log` from '@catch.dev/next' answered 500
    // from inside its own error handling.
    const received: any[] = [];
    const sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        received.push({ path: req.url, body: JSON.parse(raw) });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => sink.listen(3998, '127.0.0.1', resolve));
    try {
      const response = await request.get('/api/main-entry');
      expect(response.status()).toBe(200);
      expect(await response.json()).toEqual({ reported: true });

      await expect.poll(() => received.length).toBe(1);
      expect(received[0].body).toMatchObject({
        message: 'Reported through the main entry',
        key: 'test-api-key',
      });
      // The server's build of the tracker, not the browser's.
      expect(received[0].body.meta.runtime).toBe('node');
    } finally {
      await new Promise((resolve) => sink.close(resolve));
    }
  });
});
