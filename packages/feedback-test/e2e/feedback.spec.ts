import { test, expect, type Page } from '@playwright/test';

const SEL = {
  launcher: '[data-catchdev="catchdev.launcher"]',
  screenshot: '[data-catchdev="catchdev.reporter.screenshot"]',
  message: '[data-catchdev="catchdev.reporter.message"]',
  send: '[data-catchdev="catchdev.reporter.send"]',
  cancel: '[data-catchdev="catchdev.reporter.cancel"]',
  removeScreenshot: '[data-catchdev="catchdev.reporter.removeScreenshot"]',
};

// Playwright can't click the OS "share screen" picker, so stub getDisplayMedia with a
// real MediaStream from a canvas — grabFrame() then captures a deterministic frame.
async function stubScreenCapture(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 800;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#4338ca';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const stream = (canvas as HTMLCanvasElement & {
      captureStream(fps?: number): MediaStream;
    }).captureStream(10);
    (window as any).captureRequests = 0;
    const getDisplayMedia = async (): Promise<MediaStream> => {
      (window as any).captureRequests += 1;
      return stream;
    };
    if (navigator.mediaDevices) {
      (navigator.mediaDevices as MediaDevices).getDisplayMedia = getDisplayMedia;
    } else {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getDisplayMedia },
      });
    }
  });
}

test.beforeEach(async ({ page }) => {
  await stubScreenCapture(page);
});

test('captures, annotates, and submits a feedback report', async ({ page }) => {
  let received: { token: string | null; body: string } | null = null;
  await page.route('**/api/v1/feedback/report', async (route) => {
    received = {
      token: route.request().headers()['x-access-token'] ?? null,
      body: route.request().postData() ?? '',
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'fb_e2e' }),
    });
  });

  await page.goto('/feedback-test/test.html');

  // The launcher click is the user gesture that authorizes screen capture.
  await page.click(SEL.launcher);

  // The reporter appears with the captured screenshot.
  const shot = page.locator(SEL.screenshot);
  await expect(shot).toBeVisible();

  // Draw an annotation stroke across the screenshot.
  const box = await shot.boundingBox();
  if (box) {
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 90);
    await page.mouse.move(box.x + 200, box.y + 50);
    await page.mouse.up();
  }

  await page.fill(SEL.message, 'The header overlaps the logo on this screen');
  await page.click(SEL.send);

  // The reporter dismisses on success.
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(received).not.toBeNull();
  expect(received!.token).toBe('test-key');
  expect(received!.body).toContain('name="message"');
  expect(received!.body).toContain('The header overlaps the logo');
  expect(received!.body).toContain('name="platform"');
  expect(received!.body).toContain('web');
  expect(received!.body).toContain('name="sdk"');
  expect(received!.body).toContain('catchdev-web');
  expect(received!.body).toContain('name="reportId"');
  expect(received!.body).toContain('name="screenshot"');
});

test("sends the page's trace with the report, the one the page's requests carry", async ({
  page,
}) => {
  let body = '';
  await page.route('**/api/v1/feedback/report', async (route) => {
    body = route.request().postData() ?? '';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'fb_traced' }),
    });
  });
  await page.goto('/feedback-test/test.html');
  // What the app sends its own requests with.
  const header: string = await page.evaluate(() => (window as any).CatchDev.traceparent());
  expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const [, traceId] = header.split('-');

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible();
  await page.fill(SEL.message, 'The total on this page is wrong');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(body).toContain(`name="traceId"\r\n\r\n${traceId}\r\n`);
});

// A browser older than globalThis (Chrome 71, Firefox 65, Safari 12.1) can still
// parse the widget, whose syntax is ES2018: reading globalThis there throws. This
// page has none. It asks for the header itself and writes the answer on <html>:
// page.evaluate needs globalThis in the page, and locators read from a world of
// their own.
test('opens, sends and names the trace in a page without globalThis', async ({ page }) => {
  await page.addInitScript(() => {
    delete (globalThis as { globalThis?: unknown }).globalThis;
    window.addEventListener('load', () => {
      const html = document.documentElement;
      html.setAttribute('data-global-this', typeof globalThis);
      try {
        html.setAttribute('data-traceparent', (window as any).CatchDev.traceparent());
      } catch (error) {
        html.setAttribute('data-traceparent', `threw ${String(error)}`);
      }
    });
  });
  let body = '';
  await page.route('**/api/v1/feedback/report', async (route) => {
    body = route.request().postData() ?? '';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'fb_older' }),
    });
  });
  await page.goto('/feedback-test/test.html');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-global-this', 'undefined');
  await expect(html).toHaveAttribute('data-traceparent', /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const [, traceId] = (await html.getAttribute('data-traceparent'))!.split('-');

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible();
  await page.fill(SEL.message, 'Sent from an older browser');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(body).toContain(`name="traceId"\r\n\r\n${traceId}\r\n`);
});

test('does not submit or dismiss when the message is empty', async ({ page }) => {
  let called = false;
  await page.route('**/api/v1/feedback/report', async (route) => {
    called = true;
    await route.fulfill({ status: 200, body: '{"id":"x"}' });
  });

  await page.goto('/feedback-test/test.html');
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible();

  await page.click(SEL.send);

  // Still open, nothing sent.
  await expect(page.locator(SEL.send)).toHaveCount(1);
  expect(called).toBe(false);
});

test('mounts the launcher when the script runs in <head> (deferred to DOMContentLoaded)', async ({ page }) => {
  await page.goto('/feedback-test/test-head.html');

  // The IIFE auto-started before <body> existed; the launcher must still appear...
  await expect(page.locator(SEL.launcher)).toBeVisible();

  // ...and be fully wired — clicking it opens the reporter.
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible();
});

test('cancel dismisses the reporter', async ({ page }) => {
  await page.goto('/feedback-test/test.html');
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible();

  await page.click(SEL.cancel);
  await expect(page.locator(SEL.send)).toHaveCount(0);
});

test('cancel stops a send that is taking too long, and the app is not told it failed', async ({
  page,
}) => {
  // A server that takes the request and never answers.
  let arrived = false;
  await page.route('**/api/v1/feedback/report', () => {
    arrived = true;
  });
  const stopped: string[] = [];
  page.on('requestfailed', (request) => stopped.push(request.url()));

  await page.goto('/feedback-test/test.html');
  await page.click(SEL.launcher);
  await page.fill(SEL.message, 'This one will not get through');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveText('Sending…');
  await expect.poll(() => arrived).toBe(true);

  // Cancel used to be disabled here and Escape ignored: the dialog stayed over
  // the page for as long as the network said nothing.
  await expect(page.locator(SEL.cancel)).toBeEnabled();
  await page.click(SEL.cancel);

  await expect(page.locator(SEL.send)).toHaveCount(0);
  await expect
    .poll(() => stopped.some((url) => url.includes('/api/v1/feedback/report')))
    .toBe(true);
  // The user changed their mind. That is not a failed report.
  expect(await page.evaluate(() => (window as any).feedbackResults)).toEqual([]);
  // And the widget is usable again straight away.
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible();
});

test('Escape closes the reporter while it is sending', async ({ page }) => {
  await page.route('**/api/v1/feedback/report', () => {});
  await page.goto('/feedback-test/test.html');
  await page.click(SEL.launcher);
  await page.fill(SEL.message, 'Stuck');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveText('Sending…');

  await page.keyboard.press('Escape');
  await expect(page.locator(SEL.send)).toHaveCount(0);
});

test('the user can remove the screenshot before sending', async ({ page }) => {
  let body = '';
  await page.route('**/api/v1/feedback/report', async (route) => {
    body = route.request().postData() ?? '';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'fb_text_only' }),
    });
  });

  await page.goto('/feedback-test/test.html');
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible();

  await page.click(SEL.removeScreenshot);
  await expect(page.locator(SEL.screenshot)).toHaveCount(0);
  await expect(page.getByText('Screenshot removed.')).toBeVisible();

  await page.fill(SEL.message, 'Just the words, please');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(body).toContain('Just the words, please');
  expect(body).not.toContain('name="screenshot"');
  expect(await page.evaluate(() => (window as any).feedbackResults)).toEqual([
    { ok: true, id: 'fb_text_only' },
  ]);
});

test('with screenshots turned off, the screen is never asked for', async ({ page }) => {
  let body = '';
  await page.route('**/api/v1/feedback/report', async (route) => {
    body = route.request().postData() ?? '';
    await route.fulfill({ status: 200, body: '{"id":"fb_off"}' });
  });

  await page.goto('/feedback-test/test-options.html');
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible();

  expect(await page.evaluate(() => (window as any).captureRequests)).toBe(0);
  await expect(page.locator(SEL.screenshot)).toHaveCount(0);
  // Nothing was attempted, so nothing is reported as missing.
  await expect(page.getByText("Couldn't capture a screenshot")).toHaveCount(0);

  await page.fill(SEL.message, 'No picture needed');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);
  expect(body).not.toContain('name="screenshot"');
});

test('mounts and works on a page that requires Trusted Types', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Trusted|Content Security Policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  page.on('pageerror', (error) => violations.push(String(error)));

  await page.goto('/feedback-test/test-strict-csp.html');

  // The launcher used to set its icon as an HTML string, which such a page
  // refuses: the button never appeared.
  const launcher = page.locator(SEL.launcher);
  await expect(launcher).toBeVisible();
  await expect(launcher.locator('svg path')).toHaveCount(1);
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible();
  // Its styles are applied too (they do not go through a <style> element).
  await expect(page.locator(SEL.send)).toHaveCSS('border-radius', '8px');
  expect(violations).toEqual([]);
});

test('is not redirected by markup injected into the page', async ({ page }) => {
  const destinations: { url: string; token: string | null }[] = [];
  await page.route('**/api/v1/feedback/report', async (route) => {
    destinations.push({
      url: route.request().url(),
      token: route.request().headers()['x-access-token'] ?? null,
    });
    await route.fulfill({ status: 200, body: '{"id":"fb_safe"}' });
  });

  await page.goto('/feedback-test/test-clobbered.html');
  // The page really is in the state the attack needs.
  expect(await page.evaluate(() => (window as any).currentScriptIsTheImage)).toBe(true);

  await page.click(SEL.launcher);
  await page.fill(SEL.message, 'Where does this go?');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(destinations).toEqual([
    { url: 'http://localhost:3031/api/v1/feedback/report', token: 'test-key' },
  ]);
});

test('sends to a path on the page\'s own site, whatever the page\'s base address is', async ({
  page,
}) => {
  const destinations: { url: string; token: string | null }[] = [];
  await page.route('**/api/v1/feedback/report', async (route) => {
    destinations.push({
      url: route.request().url(),
      token: route.request().headers()['x-access-token'] ?? null,
    });
    await route.fulfill({ status: 200, body: '{"id":"fb_base"}' });
  });

  await page.goto('/feedback-test/test-base.html');
  // The page really is in the state that moved the report: a path given to
  // fetch as it is would go to the other host.
  expect(
    await page.evaluate(() => new URL('/feedback-proxy', document.baseURI).origin),
  ).toBe('http://files.example.test');

  await page.click(SEL.launcher);
  await page.fill(SEL.message, 'Where does this go?');
  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(destinations).toEqual([
    {
      url: `${new URL(page.url()).origin}/feedback-proxy/api/v1/feedback/report`,
      token: 'test-key',
    },
  ]);
});

test('sending again from the same reporter is the same report, not a second one', async ({
  page,
}) => {
  const ids: string[] = [];
  await page.route('**/api/v1/feedback/report', async (route) => {
    const body = route.request().postData() ?? '';
    ids.push(/name="reportId"\r\n\r\n([^\r\n]+)/.exec(body)?.[1] ?? '');
    // The first try fails on the server; the second gets through.
    await route.fulfill(
      ids.length === 1
        ? { status: 503, body: '' }
        : { status: 200, contentType: 'application/json', body: '{"id":"fb_same"}' },
    );
  });

  await page.goto('/feedback-test/test.html');
  await page.click(SEL.launcher);
  await page.fill(SEL.message, 'Please arrive once');
  await page.click(SEL.send);
  await expect(page.locator('[data-catchdev="catchdev.reporter.error"]')).toBeVisible();

  await page.click(SEL.send);
  await expect(page.locator(SEL.send)).toHaveCount(0);

  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  // A new id on every click made a report that had arrived, but whose answer was
  // lost, arrive a second time.
  expect(ids[1]).toBe(ids[0]);
});

test('closing the reporter gives focus back to the button that opened it', async ({
  page,
}) => {
  await page.goto('/feedback-test/test.html');
  await page.locator(SEL.launcher).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(SEL.send)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator(SEL.send)).toHaveCount(0);

  // The launcher sits in a shadow root; focus used to fall back to <body>.
  const focused = await page.evaluate(() => {
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active?.getAttribute('data-catchdev');
  });
  expect(focused).toBe('catchdev.launcher');
});

