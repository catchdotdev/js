import { test, expect as patiently, type Page } from '@playwright/test';

// A machine that is busy with something else takes its time over a page.
test.describe.configure({ timeout: 90_000 });
const expect = patiently.configure({ timeout: 20_000 });

type Sent = { url: string; body: any };

/** Answer every request that leaves the page for an ingest address, and keep it. */
async function captureEvents(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route(
    (url) => url.pathname.endsWith('/api/v1/event'),
    async (route) => {
      const request = route.request();
      sent.push({ url: request.url(), body: request.postDataJSON() });
      // What the ingest route answers: 200, and a body nobody reads.
      await route.fulfill({ status: 200, body: '' });
    },
  );
  return sent;
}

const errors = (sent: Sent[]) =>
  sent.filter((event) => event.body.message !== 'ping');
const withMessage = (sent: Sent[], message: string) =>
  sent.filter((event) => event.body.message === message);

test.describe('what the script-tag build reports, in a real browser', () => {
  test('reports a promise rejection nobody handled', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./test.html');
    await page.evaluate(() => {
      void Promise.reject(new Error('nobody awaited this'));
    });

    await expect.poll(() => withMessage(sent, 'nobody awaited this').length).toBe(1);
    const [event] = withMessage(sent, 'nobody awaited this');
    expect(event.body.stack).toContain('nobody awaited this');
    expect(event.body.meta.runtime).toBe('browser');
    // A rejection with something that is no Error is reported too, as what it is.
    await page.evaluate(() => {
      void Promise.reject('just a string');
    });
    await expect.poll(() => withMessage(sent, 'just a string').length).toBe(1);
    expect(withMessage(sent, 'just a string')[0].body.stack).toBe('');
  });

  test('sends what the page reports by hand with CatchDevErrors.log()', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./test.html');
    const handed = await page.evaluate(() =>
      (window as any).CatchDevErrors.log('Could not load the cart'),
    );

    // True: handed to the network. It never waits for the answer.
    expect(handed).toBe(true);
    await expect.poll(() => withMessage(sent, 'Could not load the cart').length).toBe(1);
    const [event] = withMessage(sent, 'Could not load the cart');
    expect(event.body).toMatchObject({
      key: 'test-key',
      version: '1.2.3',
      environment: 'test',
      source: '',
      stack: '',
    });
    expect(Number.isNaN(Date.parse(event.body.time))).toBe(false);
    expect(event.body.meta).toMatchObject({
      runtime: 'browser',
      userAgent: await page.evaluate(() => navigator.userAgent),
      language: await page.evaluate(() => navigator.language),
    });
  });

  test("forgets the user when the page signs them out with identify('')", async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./test.html');
    await page.evaluate(() => (window as any).CatchDevErrors.identify('user-42'));
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(1);
    expect(errors(sent)[0].body.meta.userId).toBe('user-42');

    await page.evaluate(() => (window as any).CatchDevErrors.identify(''));
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(2);
    expect(errors(sent)[1].body.meta.userId).toBeUndefined();
    // Nothing of them is left in the browser either.
    expect(await page.evaluate(() => localStorage.getItem('catchdev.userId'))).toBeNull();
    // The visitor is still the same visitor.
    expect(errors(sent)[1].body.meta.visitorId).toBe(errors(sent)[0].body.meta.visitorId);
  });

  test('knows the visitor, and the signed-in user, again on their next visit', async ({
    page,
  }) => {
    const sent = await captureEvents(page);
    await page.goto('./test.html');
    await page.evaluate(() => (window as any).CatchDevErrors.identify('user-42'));
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(1);

    await page.reload();
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(2);

    const [before, after] = errors(sent).map((event) => event.body.meta);
    expect(before.visitorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(after.visitorId).toBe(before.visitorId);
    expect(after.userId).toBe('user-42');
  });

  test('sends to the address its tag names with data-url', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./custom-url.html');
    await page.click('#throw-error');

    await expect.poll(() => errors(sent).length).toBe(1);
    await page.waitForTimeout(500);
    const origin = new URL(page.url()).origin;
    // Every request, the ping included, and with one slash where two met.
    expect(sent.length).toBeGreaterThan(0);
    for (const event of sent) {
      expect(event.url).toBe(`${origin}/ingest/api/v1/event`);
    }
  });

  test('sends an event again a minute later when the first try got no answer', async ({
    page,
  }) => {
    const tries: any[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/event',
      async (route) => {
        const body = route.request().postDataJSON();
        if (body.message === 'ping') return route.fulfill({ status: 200, body: '' });
        tries.push(body);
        // The first try is lost on the way; after that the server answers.
        if (tries.length === 1) return route.abort('connectionrefused');
        return route.fulfill({ status: 200, body: '' });
      },
    );
    // How many tries of the event the page has heard the end of.
    await page.addInitScript(() => {
      (window as any).ended = 0;
      const send = window.fetch;
      window.fetch = (address, request) =>
        send(address, request).finally(() => {
          if (String(request?.body).includes('Test error')) (window as any).ended += 1;
        });
    });
    await page.clock.install();
    await page.goto('./test.html');
    await page.click('#throw-error');
    // The minute begins when the page hears that the try was lost, not when it left.
    await page.waitForFunction(() => (window as any).ended === 1);
    expect(tries).toHaveLength(1);

    // Not before a minute has passed...
    await page.clock.fastForward('00:50');
    await page.waitForTimeout(300);
    expect(tries).toHaveLength(1);
    // ...and then once, the same event as before.
    await page.clock.fastForward('00:15');
    await expect.poll(() => tries.length).toBe(2);
    expect(tries[1]).toEqual(tries[0]);
    // Delivered: it does not go out again.
    await page.clock.fastForward('40:00');
    await page.waitForTimeout(300);
    expect(tries).toHaveLength(2);
  });

  test("gives the page a traceparent header, and reports the page's errors in its trace", async ({
    page,
  }) => {
    const sent = await captureEvents(page);
    await page.goto('./test.html');
    const traceOf = () =>
      page.evaluate(() => (window as any).CatchDevErrors.traceparent().split('-')[1] as string);
    const header: string = await page.evaluate(() => (window as any).CatchDevErrors.traceparent());
    expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const [, traceId] = header.split('-');

    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(1);
    expect(errors(sent)[0].body.traceId).toBe(traceId);
    expect(errors(sent)[0].body.spanId).toBeUndefined();

    // The app moves to another path: another trace, for its requests and its errors.
    await page.evaluate(() => history.pushState({}, '', 'orders/42'));
    const next = await traceOf();
    expect(next).not.toBe(traceId);
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(2);
    expect(errors(sent)[1].body.traceId).toBe(next);
  });

  test('names the same trace as the feedback widget on the same page', async ({ page }) => {
    await page.goto('./test.html');
    await page.addScriptTag({ url: '../feedback/dist/feedback.iife.js' });
    // Asked of either first, on each path.
    const traces = () =>
      page.evaluate(() => {
        const trace = (header: string) => header.split('-')[1];
        const widget = trace((window as any).CatchDev.traceparent());
        return [widget, trace((window as any).CatchDevErrors.traceparent())];
      });
    const first = await page.evaluate(() =>
      (window as any).CatchDevErrors.traceparent().split('-')[1],
    );
    expect(await traces()).toEqual([first, first]);

    await page.evaluate(() => history.pushState({}, '', 'checkout'));
    const [widget, errorTracker] = await traces();
    expect(widget).not.toBe(first);
    expect(errorTracker).toBe(widget);
  });
});
