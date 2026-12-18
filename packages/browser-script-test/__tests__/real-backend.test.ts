import { test, expect, type Page } from '@playwright/test';

// The script-tag build against a real Catch backend, in a real browser. No
// request is answered by the test: each event goes to the backend, and the
// page keeps what the backend answered it with.
//
// Skipped unless the run is given a backend:
//   CATCH_E2E_ENDPOINT  the API's address, e.g. http://127.0.0.1:4018
//   CATCH_E2E_KEY       an access key of an app there
//   CATCH_E2E_RUN       an id for this run. Each test adds an ending of its own,
//                       and the errors it causes name the result.
// The monorepo's SDK e2e job sets them against a local backend, then checks
// what the backend stored for each test's id (the `check-event:` line above a
// test). This repository's own CI has no backend, and skips them.
const ENDPOINT = (process.env.CATCH_E2E_ENDPOINT ?? '').replace(/\/+$/, '');
const KEY = process.env.CATCH_E2E_KEY ?? '';
const RUN = process.env.CATCH_E2E_RUN ?? '';

test.skip(
  !ENDPOINT || !KEY || !RUN,
  'No backend given: set CATCH_E2E_ENDPOINT, CATCH_E2E_KEY and CATCH_E2E_RUN',
);
// Every wait here is for another process on a machine that may be busy.
test.describe.configure({ timeout: 120_000 });
const soon = { timeout: 30_000 };

type Answer = { status: number; event: any };

/** The test page, told where to send and which run this is. */
const pageFor = (run: string): string =>
  `./real-backend.html?${new URLSearchParams({ endpoint: ENDPOINT, key: KEY, run })}`;

/** Every event the page has sent so far, with the backend's answer to it. */
const answers = (page: Page): Promise<Answer[]> =>
  page.evaluate(() => (window as any).answers);

/** The errors among them: a click also sends a "ping", which says the site is in use. */
const errors = async (page: Page): Promise<Answer[]> =>
  (await answers(page)).filter((answer) => answer.event.type !== 'activity');

/** Wait until the backend has answered this many errors, and return them. */
async function answered(page: Page, count: number): Promise<Answer[]> {
  await expect.poll(async () => (await errors(page)).length, soon).toBe(count);
  return errors(page);
}

test.describe('the script-tag build, against a real backend', () => {
  // check-event: <run>-browser-uncaught environment=e2e meta.runtime=browser visitorId=* userAgent=* language=* source=* userId=- traceId~="^[0-9a-f]{32}$" spanId=-
  test('reports an uncaught error, and the backend takes it', async ({ page }) => {
    const run = `${RUN}-browser-uncaught`;
    await page.goto(pageFor(run));
    // The trace the page's own requests carry.
    const header: string = await page.evaluate(() => (window as any).CatchDevErrors.traceparent());
    await page.click('#throw-error');

    const [sent] = await answered(page, 1);
    expect(sent.status).toBe(200);
    expect(sent.event.message).toContain(`SDK e2e ${run}: nobody caught this`);
    expect(sent.event.stack).toContain('real-backend.html');
    // In the same trace, and with no span: the page's requests have one each.
    expect(sent.event.traceId).toBe(header.split('-')[1]);
    expect(sent.event.spanId).toBeUndefined();
    // With the settings from its tag.
    expect(sent.event).toMatchObject({ version: '1.2.3', environment: 'e2e' });
    // The click said that the site is in use, and the backend took that too
    // (its answer to the ping may come after its answer to the error).
    const pings = async () =>
      (await answers(page)).filter((answer) => answer.event.type === 'activity');
    await expect.poll(async () => (await pings()).length, soon).toBe(1);
    expect((await pings())[0].status).toBe(200);
  });

  // check-event: <run>-browser-rejection environment=e2e meta.runtime=browser visitorId=*
  test('reports a promise rejection nobody handled', async ({ page }) => {
    const run = `${RUN}-browser-rejection`;
    await page.goto(pageFor(run));
    await page.click('#reject-promise');

    const [sent] = await answered(page, 1);
    expect(sent.status).toBe(200);
    expect(sent.event.message).toBe(`SDK e2e ${run}: nobody awaited this`);
  });

  // check-event: <run>-browser-caught environment=e2e meta.runtime=browser source=checkout meta.orderId=order-42
  test('reports an error the page caught and reported by hand, with its details', async ({
    page,
  }) => {
    const run = `${RUN}-browser-caught`;
    await page.goto(pageFor(run));
    await page.click('#report-caught');

    const [sent] = await answered(page, 1);
    expect(sent.status).toBe(200);
    expect(sent.event.message).toBe(`SDK e2e ${run}: the cart did not load`);
    expect(sent.event.source).toBe('checkout');
    expect(sent.event.meta.orderId).toBe('order-42');
    expect(sent.event.stack).toContain('the cart did not load');
  });

  // check-event: <run>-browser-identified environment=e2e meta.runtime=browser userId=e2e-user
  test('puts the signed-in user on the errors that follow', async ({ page }) => {
    const run = `${RUN}-browser-identified`;
    await page.goto(pageFor(run));
    await page.evaluate(() => (window as any).CatchDevErrors.identify('e2e-user'));
    await page.click('#throw-error');

    const [sent] = await answered(page, 1);
    expect(sent.status).toBe(200);
    expect(sent.event.meta.userId).toBe('e2e-user');
  });

  // check-event: <run>-browser-again count=2 issues=1 environment=e2e visitorId=*
  test('sends an error met again on the next visit the same way, from the same visitor', async ({
    page,
  }) => {
    const run = `${RUN}-browser-again`;
    await page.goto(pageFor(run));
    await page.click('#throw-error');
    const [first] = await answered(page, 1);
    expect(first.status).toBe(200);

    // The backend files an event some time after it has answered it (a few
    // milliseconds, or seconds on a busy machine), and a second event for an
    // error it has not finished filing can be dropped or open a second
    // issue. Nothing a page can read says when the first is filed, so that
    // time is waited out.
    await page.waitForTimeout(10_000);
    await page.reload();
    await page.click('#throw-error');
    const [second] = await answered(page, 1);
    expect(second.status).toBe(200);

    // What the backend groups by is the same both times...
    for (const part of ['message', 'source', 'line', 'column', 'stack']) {
      expect(second.event[part]).toBe(first.event[part]);
    }
    // ...and so is the visitor: the id was kept from one visit to the next.
    expect(first.event.meta.visitorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(second.event.meta.visitorId).toBe(first.event.meta.visitorId);
  });
});
