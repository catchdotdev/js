import { test, expect, type Page } from '@playwright/test';

const SEL = {
  launcher: '[data-catchdev="catchdev.launcher"]',
  screenshot: '[data-catchdev="catchdev.reporter.screenshot"]',
  message: '[data-catchdev="catchdev.reporter.message"]',
  send: '[data-catchdev="catchdev.reporter.send"]',
  cancel: '[data-catchdev="catchdev.reporter.cancel"]',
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
    const getDisplayMedia = async (): Promise<MediaStream> => stream;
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
