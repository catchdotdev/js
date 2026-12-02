import { test, expect, type Page } from '@playwright/test';

type Sent = { url: string; body: any };

/** Answer every request that leaves the page for an ingest address, and keep it. */
async function captureEvents(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/event',
    async (route) => {
      const request = route.request();
      sent.push({ url: request.url(), body: request.postDataJSON() });
      // What the ingest route really answers: 200 with an empty body.
      await route.fulfill({ status: 200, body: '' });
    },
  );
  return sent;
}

const errors = (sent: Sent[]) =>
  sent.filter((event) => event.body.message !== 'ping');

test.describe('the script-tag build, in a real browser', () => {
  test('reports each uncaught error once, with the settings from its tag', async ({
    page,
  }) => {
    const sent = await captureEvents(page);
    await page.clock.install();
    await page.goto('./test.html');
    await page.click('#throw-error');
    await page.click('#throw-error');
    await page.click('#throw-error');

    await expect.poll(() => errors(sent).length).toBe(3);
    // An empty answer used to count as a failed send, and the event went out
    // again at the next five-minute sync. Move the page's clock well past
    // that, and past every retry there could be.
    await page.clock.fastForward('40:00');
    await page.waitForTimeout(500);
    expect(errors(sent)).toHaveLength(3);

    const [first] = errors(sent);
    expect(first.url).toBe('https://api.catch.dev/api/v1/event');
    expect(first.body).toMatchObject({
      key: 'test-key',
      version: '1.2.3',
      environment: 'test',
    });
    expect(first.body.message).toContain('Test error');
    expect(first.body.source).toContain('/browser-script-test/test.html');
    expect(Number(first.body.line)).toBeGreaterThan(0);
    expect(Number(first.body.column)).toBeGreaterThan(0);
    expect(first.body.stack).toContain('Test error');
    expect(first.body.meta.runtime).toBe('browser');
    expect(first.body.meta.visitorId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("leaves the page's own handler and names alone", async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./test.html');
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(1);

    // The page's window.onerror still runs: the SDK used to replace it.
    expect(await page.evaluate(() => (window as any).pageOnErrorCalls)).toBe(1);
    // So does the page's own `identify`; the SDK's is under its own name.
    expect(await page.evaluate(() => (window as any).identify())).toBe(
      'the page’s own identify',
    );
    await page.evaluate(() => (window as any).CatchDevErrors.identify('user-42'));
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(2);
    expect(errors(sent)[1].body.meta.userId).toBe('user-42');

    // Nothing is printed to the page's console (the access key used to be).
    const printed: string[] = [];
    page.on('console', (message) => printed.push(message.text()));
    await page.reload();
    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(3);
    expect(printed.join('\n')).not.toContain('test-key');
  });

  test('never freezes the page while the server is unreachable', async ({
    page,
  }) => {
    await page.route(
      (url) => url.pathname === '/api/v1/event',
      (route) => route.abort('connectionrefused'),
    );
    await page.clock.install();
    await page.goto('./test.html');
    await page.click('#throw-error');

    // Every five minutes the SDK used to go through its failed sends in a
    // loop that never paused: with one in the queue the page stopped
    // answering, a minute at a time. Blocked requests are common (ad blockers
    // block error trackers), and an empty answer counted as a failure too.
    // Move the page's clock past that point, then see whether it still runs.
    await page.clock.fastForward('06:00');
    const ticks = await Promise.race([
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            let count = 0;
            const timer = setInterval(() => (count += 1), 50);
            setTimeout(() => {
              clearInterval(timer);
              resolve(count);
            }, 2000);
          }),
      ),
      new Promise<number>((resolve) => setTimeout(() => resolve(-1), 15000)),
    ]);
    // -1: the page did not answer at all, which is what the old build did.
    expect(ticks).toBeGreaterThan(25);
  });

  test('sends no pings and stores nothing when its tag says so', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./quiet.html');
    await page.click('#plain');
    await page.keyboard.press('Tab');
    await page.click('#throw-error');

    await expect.poll(() => errors(sent).length).toBe(1);
    await page.waitForTimeout(500);
    // data-activity="off": the clicks and the key press send nothing.
    expect(sent.filter((event) => event.body.message === 'ping')).toHaveLength(0);
    // data-remember-visitor="off": nothing is stored, and what an earlier visit
    // stored is gone. The error still names a visitor, for this page only.
    const stored = await page.evaluate(() => ({
      visitor: localStorage.getItem('catchdev.visitorId'),
      user: localStorage.getItem('catchdev.userId'),
    }));
    expect(stored).toEqual({ visitor: null, user: null });
    const [event] = errors(sent);
    expect(event.body.meta.visitorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(event.body.meta.visitorId).not.toBe('left-by-an-earlier-visit');
    expect(event.body.meta.userId).toBeUndefined();
  });

  test('still offers identify() on a page with an element of that id', async ({
    page,
  }) => {
    const sent = await captureEvents(page);
    await page.goto('./named-element.html');
    // window.identify was the <form>, the script took that for the page's own
    // function and left it, and the page's identify('user-42') threw.
    expect(await page.evaluate(() => (window as any).identifyFailure)).toBeUndefined();
    expect(await page.evaluate(() => (window as any).identifyWorked)).toBe(true);

    await page.click('#throw-error');
    await expect.poll(() => errors(sent).length).toBe(1);
    expect(errors(sent)[0].body.meta.userId).toBe('user-42');
  });

  test('reports an error once when the script is on the page twice', async ({
    page,
  }) => {
    const sent = await captureEvents(page);
    await page.goto('./twice.html');
    await page.click('#throw-error');

    await expect.poll(() => errors(sent).length).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(500);
    expect(errors(sent)).toHaveLength(1);
  });

  test('is not redirected by an element named currentScript', async ({ page }) => {
    const sent = await captureEvents(page);
    await page.goto('./clobbered.html');
    // The page really is in the state the attack needs.
    expect(await page.evaluate(() => (window as any).currentScriptIsTheImage)).toBe(
      true,
    );
    await page.click('#throw-error');

    await expect.poll(() => errors(sent).length).toBe(1);
    await page.waitForTimeout(500);
    for (const event of sent) {
      expect(event.url).toBe('https://api.catch.dev/api/v1/event');
      expect(event.body.key).toBe('test-key');
    }
  });
});
