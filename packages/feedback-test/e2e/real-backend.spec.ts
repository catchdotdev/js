import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type Page, type Response } from '@playwright/test';
import { SEL, stubScreenCapture } from './support';

// The widget against a real Catch backend, in a real browser: the built bundle
// on a page, a person opening the reporter and sending, and the backend's own
// answer. Nothing is stood in for but the browser's screen-sharing prompt.
//
// Skipped unless the run is given a backend:
//   CATCH_E2E_ENDPOINT  the API's address, e.g. http://127.0.0.1:4018
//   CATCH_E2E_KEY       an access key of an app there
//   CATCH_E2E_RUN       an id for this run. Each test adds an ending of its own
//                       and names the result in the note it sends.
// The monorepo's SDK e2e job sets them against a local backend, then checks
// what the backend stored for each test's id (the `check:` line above a test).
// This repository's own CI has no backend, and skips them.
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

const REPORT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The test page, told where to send and which run this is. */
function pageFor(run: string, more: Record<string, string> = {}): string {
  const query = new URLSearchParams({ endpoint: ENDPOINT, key: KEY, run, ...more });
  return `/feedback-test/test-real-backend.html?${query}`;
}

/** The backend's answer to a report. */
const isReportAnswer = (response: Response): boolean =>
  response.request().method() === 'POST' &&
  response.url() === `${ENDPOINT}/api/v1/feedback/report`;

const results = (page: Page) => page.evaluate(() => (window as any).feedbackResults);

/** What a site's script tag loads. */
const BUNDLE = new URL('../../feedback/dist/feedback.iife.js', import.meta.url);

/** A value written into an HTML attribute, as text. */
const attribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The one thing stood in for: the picture comes from a canvas, and is a real
// image by the time it is uploaded (see support.ts).
test.beforeEach(async ({ page }) => {
  await stubScreenCapture(page);
});

// The browser, its version and the screen; the system, with its version where the
// browser gives it (asked of Chromium's client hints, which only a real browser has).
// check: web <run>-widget-sent <sdk version> screenName=/feedback-test/test-real-backend.html appVersion=1.2.3 appBuild=45 email=e2e-user@example.test device~="^[A-Za-z][A-Za-z ]*[A-Za-z] \d+ · \d+x\d+@[\d.]+x$" osVersion~="^(macOS \d+\.\d+|Windows 1[01]|Linux|ChromeOS [\d.]+|Android \d+(\.\d+)?)$" traceId~="^[0-9a-f]{32}$"
test('sends a note and the screenshot to a real backend, and tells the app its id', async ({
  page,
}) => {
  const run = `${RUN}-widget-sent`;
  // The trace the report names, as the page sent it. Chromium gives Playwright no
  // body for an upload that carries a file (the screenshot), so it is noted here,
  // from the FormData the widget hands to fetch.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.fetch = (input, init) => {
      if (init?.body instanceof FormData) {
        (window as any).__catchSentTrace = init.body.get('traceId');
      }
      return send.call(window, input, init);
    };
  });
  await page.goto(pageFor(run));
  // The trace the page's own requests carry.
  const trace: string = await page.evaluate(
    () => (window as any).CatchDev.traceparent().split('-')[1],
  );

  // The launcher click is the user gesture that authorizes screen capture.
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible(soon);
  await page.fill(SEL.message, `SDK e2e ${run}: the header overlaps the logo`);
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);

  // The person is told it was sent once the backend has taken it.
  await expect(page.locator(SEL.success)).toContainText('Report sent', soon);
  const answer = await answered;
  expect(answer.status()).toBe(200);
  // The page's address stays home: the report names the page by its path alone.
  expect(await answer.request().headerValue('referer')).toBeNull();
  // The report names the page's trace.
  expect(await page.evaluate(() => (window as any).__catchSentTrace)).toBe(trace);
  const stored = await answer.json();
  expect(stored.id).toMatch(REPORT_ID);
  expect(stored.screenshot).toBe('stored');
  // The app hears of it, with the id the backend gave the report.
  expect(await results(page)).toEqual([{ ok: true, id: stored.id }]);
  // Then the reporter closes by itself.
  await expect(page.locator(SEL.success)).toHaveCount(0, soon);
});

// check: absent <run>-widget-wrong-key
test('says the app is not set up when the backend does not know the key, and keeps the note', async ({
  page,
}) => {
  const run = `${RUN}-widget-wrong-key`;
  const note = `SDK e2e ${run}: nobody should ever read this`;
  await page.goto(pageFor(run, { key: 'not-a-key-of-this-backend' }));

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible(soon);
  await page.fill(SEL.message, note);
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);

  await expect(page.locator(SEL.error)).toBeVisible(soon);
  await expect(page.locator(SEL.error)).toHaveText(
    "Feedback isn't set up correctly for this app. Please contact the developer.",
  );
  expect((await answered).status()).toBe(401);
  // Nothing is lost on the user's side: the reporter is still there with the
  // note in it, and Send can be clicked again.
  await expect(page.locator(SEL.message)).toHaveValue(note);
  await expect(page.locator(SEL.send)).toHaveText('Send');
  await expect(page.locator(SEL.send)).toBeEnabled();
  expect(await results(page)).toEqual([
    { ok: false, error: { kind: 'Server', status: 401 } },
  ]);
});

// check: web <run>-widget-no-picture <sdk version> screenshot=none
test('sends the note alone when the user removed the screenshot', async ({ page }) => {
  const run = `${RUN}-widget-no-picture`;
  await page.goto(pageFor(run));

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible(soon);
  await page.click(SEL.removeScreenshot);
  await expect(page.locator(SEL.screenshot)).toHaveCount(0);
  await page.fill(SEL.message, `SDK e2e ${run}: just the words, please`);
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);

  await expect(page.locator(SEL.send)).toHaveCount(0, soon);
  const answer = await answered;
  expect(answer.status()).toBe(200);
  const stored = await answer.json();
  // No picture was sent, so the backend says nothing about one.
  expect(stored.screenshot).toBeUndefined();
  expect(await results(page)).toEqual([{ ok: true, id: stored.id }]);
});

// check: web <run>-widget-capture-off <sdk version> screenshot=none
test('sends the note alone from an app that turned screenshots off', async ({ page }) => {
  const run = `${RUN}-widget-capture-off`;
  await page.goto(pageFor(run, { screenshot: 'off' }));

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.send)).toBeVisible(soon);
  await expect(page.locator(SEL.screenshot)).toHaveCount(0);
  await page.fill(SEL.message, `SDK e2e ${run}: no picture was ever taken`);
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);

  await expect(page.locator(SEL.send)).toHaveCount(0, soon);
  expect((await answered).status()).toBe(200);
  // The screen was never asked for.
  expect(await page.evaluate(() => (window as any).captureRequests)).toBe(0);
  expect(await results(page)).toEqual([{ ok: true, id: expect.stringMatching(REPORT_ID) }]);
});

// check: web <run>-widget-signed-in <sdk version> userId=e2e-user-2 email=second-user@example.test environment=e2e-preview meta.plan=pro meta.cartId=42
test('carries the user, the environment and the details the app set after it started', async ({
  page,
}) => {
  const run = `${RUN}-widget-signed-in`;
  await page.goto(pageFor(run));
  // What an app does when somebody signs in, some time after the widget started.
  await page.evaluate(() => {
    const widget = (window as any).CatchDev;
    widget.setUser('e2e-user-2', 'second-user@example.test');
    widget.setEnvironment('e2e-preview');
    widget.putMetadata('plan', 'pro');
    widget.putMetadata('cartId', '42');
  });

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible(soon);
  await page.fill(SEL.message, `SDK e2e ${run}: sent by the second user`);
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);

  await expect(page.locator(SEL.send)).toHaveCount(0, soon);
  expect((await answered).status()).toBe(200);
});

// check: web <run>-widget-own-site <sdk version>
test("reaches the backend through a path on the page's own site", async ({ page }) => {
  const run = `${RUN}-widget-own-site`;
  // The site's own proxy to the backend, which is what an endpoint given as a
  // path ("/feedback-proxy") is for. Here the test is that proxy.
  const proxied: string[] = [];
  await page.route('**/feedback-proxy/api/v1/feedback/report', async (route) => {
    proxied.push(route.request().url());
    const response = await route.fetch({ url: `${ENDPOINT}/api/v1/feedback/report` });
    await route.fulfill({ response });
  });
  await page.goto(pageFor(run, { endpoint: '/feedback-proxy' }));

  await page.click(SEL.launcher);
  await expect(page.locator(SEL.screenshot)).toBeVisible(soon);
  await page.fill(SEL.message, `SDK e2e ${run}: through the site's own address`);
  await page.click(SEL.send);

  await expect(page.locator(SEL.send)).toHaveCount(0, soon);
  expect(proxied).toEqual([
    `${new URL(page.url()).origin}/feedback-proxy/api/v1/feedback/report`,
  ]);
  expect(await results(page)).toEqual([{ ok: true, id: expect.stringMatching(REPORT_ID) }]);
});

// check: web <run>-widget-contact-empty <sdk version> email=e2e-user@example.test meta.e2eRun=<run>-widget-contact
// check: web <run>-widget-contact-typed <sdk version> email=reply-here@münchen.example meta.e2eRun=<run>-widget-contact
test("with the Contact email field on, sends the address typed into it in place of the user's, as typed", async ({
  page,
}) => {
  const run = `${RUN}-widget-contact`;
  await page.goto(pageFor(run, { contact: 'on' }));

  // Left empty: the email the app set for its user.
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.contact)).toBeVisible(soon);
  await expect(page.locator(SEL.contact)).toHaveValue('');
  await page.fill(SEL.message, `SDK e2e ${run}-empty: nothing typed in the Contact email field`);
  await page.click(SEL.send);
  await expect(page.locator(SEL.success)).toBeVisible(soon);
  // It closes itself two seconds later. Waiting for that, rather than clicking
  // Done, can't lose a race with it on a busy machine.
  await expect(page.locator(SEL.success)).toHaveCount(0, soon);

  // Typed in: that address, without the spaces around it, and with its domain in
  // its own script as typed, not rewritten as punycode on the way. The user is
  // still named by the id the app set (the check's default).
  await page.click(SEL.launcher);
  await page.fill(SEL.message, `SDK e2e ${run}-typed: please answer me at another address`);
  await page.locator(SEL.contact).pressSequentially(' reply-here@münchen.example ');
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);
  await expect(page.locator(SEL.success)).toBeVisible(soon);
  expect((await answered).status()).toBe(200);
  expect(await results(page)).toEqual([
    { ok: true, id: expect.stringMatching(REPORT_ID) },
    { ok: true, id: expect.stringMatching(REPORT_ID) },
  ]);
});

// check: web <run>-widget-tag-anonymous <sdk version> screenName=/menu userId=- email=- meta.e2eRun=-
// check: web <run>-widget-tag-typed <sdk version> screenName=/menu userId=- email=visitor@example.test meta.e2eRun=-
test('a site with nothing but the script tag, Contact email field on, sends what a visitor typed', async ({
  page,
}) => {
  const run = `${RUN}-widget-tag`;
  // The tag as a site pastes it in, with this run's backend and key, and no script
  // of the site's own: no start(), no user, no details.
  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8" /><title>A site with the widget on it</title></head>',
    '<body>',
    '<h1>A site with the widget on it</h1>',
    `<script src="/feedback.iife.js" data-key="${attribute(KEY)}" data-url="${attribute(ENDPOINT)}" data-environment="e2e" data-contact-field="on"></script>`,
    '</body>',
    '</html>',
  ].join('\n');
  // Served by a real server, as a site is. A page that the test makes up for the browser
  // (page.route) has no address, and Chrome lets no such page send to this machine.
  const site = createServer((request, response) => {
    const script = request.url === '/feedback.iife.js';
    response.writeHead(200, { 'content-type': script ? 'text/javascript' : 'text/html' });
    response.end(script ? readFileSync(BUNDLE) : html);
  });
  site.unref();
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  await page.goto(`http://localhost:${(site.address() as AddressInfo).port}/menu`);

  // A visitor the site has not named, who leaves the field empty: no email at all.
  await page.click(SEL.launcher);
  await expect(page.locator(SEL.contact)).toBeVisible(soon);
  await page.fill(SEL.message, `SDK e2e ${run}-anonymous: nobody to answer`);
  await page.click(SEL.send);
  await expect(page.locator(SEL.success)).toBeVisible(soon);
  // It closes itself (see the test above).
  await expect(page.locator(SEL.success)).toHaveCount(0, soon);

  // One who leaves an address: that address.
  await page.click(SEL.launcher);
  await page.fill(SEL.message, `SDK e2e ${run}-typed: write back to me`);
  await page.fill(SEL.contact, 'visitor@example.test');
  const answered = page.waitForResponse(isReportAnswer, soon);
  await page.click(SEL.send);
  await expect(page.locator(SEL.success)).toBeVisible(soon);
  expect((await answered).status()).toBe(200);
});
