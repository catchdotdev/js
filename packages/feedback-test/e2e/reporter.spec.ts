import { test, expect as patiently, type Page, type Route } from '@playwright/test';
import { SEL, field, focused, stubScreenCapture } from './support';

// More of the widget in a real browser: what the user is told when a report
// does not get through, the ways an app can open the reporter, the keyboard
// and the mouse inside it, and what a report carries. The server is a route
// answered here, because a real one cannot be made to fail on demand.

const REPORT = '**/api/v1/feedback/report';

// A machine that is busy with something else takes its time over a page.
test.describe.configure({ timeout: 90_000 });
const expect = patiently.configure({ timeout: 20_000 });

test.beforeEach(async ({ page }) => {
  await stubScreenCapture(page);
});

/** What the app's `onFeedbackSent` was called with, without the error objects inside. */
const results = (page: Page) =>
  page.evaluate(() =>
    (window as any).feedbackResults.map((result: any) =>
      result.ok
        ? { ok: true, id: result.id }
        : { ok: false, kind: result.error.kind, status: result.error.status },
    ),
  );

/** Open the reporter from the launcher, write a note and click Send. */
async function send(page: Page, note: string): Promise<void> {
  await page.click(SEL.launcher);
  await page.fill(SEL.message, note);
  await page.click(SEL.send);
}

test.describe('when a report does not get through', () => {
  const NOT_SET_UP =
    "Feedback isn't set up correctly for this app. Please contact the developer.";
  const WENT_WRONG = 'Something went wrong. Please try again.';
  const NOT_REACHED = "Couldn't reach the server. Check your connection and try again.";

  for (const [status, text] of [
    [401, NOT_SET_UP],
    [403, NOT_SET_UP],
    [429, WENT_WRONG],
    [503, WENT_WRONG],
  ] as const) {
    test(`a ${status} from the server: the user is told so in plain words, and nothing is lost`, async ({
      page,
    }) => {
      let attempts = 0;
      await page.route(REPORT, async (route) => {
        attempts += 1;
        await route.fulfill({ status, body: '' });
      });
      await page.goto('/feedback-test/test.html');
      await send(page, 'This one is refused');

      await expect(page.locator(SEL.error)).toBeVisible();
      await expect(page.locator(SEL.error)).toHaveText(text);
      // The reporter is still there, with the note, ready for another try.
      await expect(page.locator(SEL.message)).toHaveValue('This one is refused');
      await expect(page.locator(SEL.message)).toBeEnabled();
      await expect(page.locator(SEL.send)).toHaveText('Send');
      await expect(page.locator(SEL.send)).toBeEnabled();
      // The server answered: asking again by itself would get the same answer.
      expect(attempts).toBe(1);
      // And the app hears what happened.
      expect(await results(page)).toEqual([{ ok: false, kind: 'Server', status }]);
    });
  }

  test('no answer at all: the user is told the server could not be reached, after one more try', async ({
    page,
  }) => {
    let attempts = 0;
    await page.route(REPORT, async (route) => {
      attempts += 1;
      await route.abort('connectionrefused');
    });
    await page.goto('/feedback-test/test.html');
    await send(page, 'This one never arrives');

    await expect(page.locator(SEL.error)).toHaveText(NOT_REACHED);
    await expect(page.locator(SEL.message)).toHaveValue('This one never arrives');
    await expect(page.locator(SEL.send)).toBeEnabled();
    expect(attempts).toBe(2);
    expect(await results(page)).toEqual([{ ok: false, kind: 'Transport' }]);
  });

  test('a second Send after a failure gets through, and the app hears of both', async ({
    page,
  }) => {
    let attempts = 0;
    await page.route(REPORT, async (route) => {
      attempts += 1;
      await route.fulfill(
        attempts === 1
          ? { status: 503, body: '' }
          : { status: 200, contentType: 'application/json', body: '{"id":"fb_second_try"}' },
      );
    });
    await page.goto('/feedback-test/test.html');
    await send(page, 'Second time lucky');
    await expect(page.locator(SEL.error)).toHaveText(WENT_WRONG);

    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(await results(page)).toEqual([
      { ok: false, kind: 'Server', status: 503 },
      { ok: true, id: 'fb_second_try' },
    ]);
  });

  test('a redirect is a failure: the report is not sent on to where it points', async ({
    page,
  }) => {
    let followed = 0;
    await page.route('**/somewhere-else/**', async (route) => {
      followed += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_moved"}' });
    });
    await page.route(REPORT, async (route: Route) => {
      await route.fulfill({
        status: 302,
        headers: { location: '/somewhere-else/api/v1/feedback/report' },
        body: '',
      });
    });
    await page.goto('/feedback-test/test.html');
    await send(page, 'Where does this end up?');

    await expect(page.locator(SEL.error)).toHaveText(NOT_REACHED);
    // Following it would have handed the access key and the screenshot over.
    expect(followed).toBe(0);
    expect(await results(page)).toEqual([{ ok: false, kind: 'Transport' }]);
  });
});

test.describe('the screenshot', () => {
  test('when the screen is not shared, the user is told so and the note is sent alone', async ({
    page,
  }) => {
    // What the browser does when the user says no to the prompt.
    await page.addInitScript(() => {
      (navigator.mediaDevices as MediaDevices).getDisplayMedia = async () => {
        throw new DOMException('Permission denied', 'NotAllowedError');
      };
    });
    let body = '';
    await page.route(REPORT, async (route) => {
      body = route.request().postData() ?? '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_no_shot"}' });
    });
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);

    await expect(
      page.getByText("Couldn't capture a screenshot — your note will still be sent."),
    ).toBeVisible();
    await expect(page.locator(SEL.screenshot)).toHaveCount(0);
    await page.fill(SEL.message, 'No picture, but still worth saying');
    await page.click(SEL.send);

    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(field(body, 'message')).toBe('No picture, but still worth saying');
    expect(body).not.toContain('name="screenshot"');
    expect(await results(page)).toEqual([{ ok: true, id: 'fb_no_shot' }]);
  });

  test('is uploaded as a WebP image, named for what it is', async ({ page }) => {
    let body = '';
    await page.route(REPORT, async (route) => {
      body = route.request().postData() ?? '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_shot"}' });
    });
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    await page.fill(SEL.message, 'With a picture');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);

    expect(body).toMatch(
      /name="screenshot"; filename="screenshot\.webp"\r\nContent-Type: image\/webp\r\n/,
    );
  });

  test('carries what the user drew on it, and not what they took back with Undo or Clear', async ({
    page,
  }) => {
    // The picture in each report, as it was uploaded.
    const pictures: Buffer[] = [];
    await page.route(REPORT, async (route) => {
      const body = route.request().postDataBuffer()!;
      const header = 'Content-Type: image/webp\r\n\r\n';
      const from = body.indexOf(header) + header.length;
      // A part ends where the next line is the boundary the body began with.
      const boundary = body.subarray(0, body.indexOf('\r\n'));
      const to = body.indexOf(Buffer.concat([Buffer.from('\r\n'), boundary]), from);
      pictures.push(body.subarray(from, to));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_drawn"}' });
    });
    /** Whether the uploaded picture is the red of the pen at this point (fractions of its size). */
    const drawnOn = (picture: Buffer, x: number, y: number): Promise<boolean> =>
      page.evaluate(
        async ([encoded, atX, atY]) => {
          const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }));
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 0, 0);
          const [red, green, blue] = ctx.getImageData(
            Math.round(atX * image.width),
            Math.round(atY * image.height),
            1,
            1,
          ).data;
          return red > 200 && green < 120 && blue < 120;
        },
        [picture.toString('base64'), x, y] as const,
      );
    /** A line across the screenshot, a quarter in from each side, this far down it. */
    const draw = async (down: number): Promise<void> => {
      const box = (await page.locator(SEL.screenshot).boundingBox())!;
      const y = box.y + box.height * down;
      await page.mouse.move(box.x + box.width * 0.25, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
      await page.mouse.move(box.x + box.width * 0.75, y, { steps: 5 });
      await page.mouse.up();
    };
    const sendReport = async (note: string): Promise<Buffer> => {
      const before = pictures.length;
      await page.fill(SEL.message, note);
      await page.click(SEL.send);
      await expect(page.locator(SEL.send)).toHaveCount(0);
      expect(pictures).toHaveLength(before + 1);
      return pictures[before];
    };
    await page.goto('/feedback-test/test.html');

    // Two lines: both are in the picture that is sent.
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    await draw(0.25);
    await draw(0.5);
    const both = await sendReport('Two lines drawn');
    expect(await drawnOn(both, 0.5, 0.25)).toBe(true);
    expect(await drawnOn(both, 0.5, 0.5)).toBe(true);
    // And only where they were drawn.
    expect(await drawnOn(both, 0.5, 0.75)).toBe(false);

    // Undo takes back the last one.
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    await draw(0.25);
    await draw(0.5);
    await page.click(SEL.undo);
    const first = await sendReport('The second line taken back');
    expect(await drawnOn(first, 0.5, 0.25)).toBe(true);
    expect(await drawnOn(first, 0.5, 0.5)).toBe(false);

    // Clear takes back all of them.
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    await draw(0.25);
    await draw(0.5);
    await page.click(SEL.clear);
    const none = await sendReport('Everything taken back');
    expect(await drawnOn(none, 0.5, 0.25)).toBe(false);
    expect(await drawnOn(none, 0.5, 0.5)).toBe(false);
  });
});

test.describe('opening the reporter', () => {
  test("an app can hide the launcher and open the reporter from a button of its own", async ({
    page,
  }) => {
    await page.goto('/feedback-test/test-host.html');
    // `launcher: false`: the floating button is on the page, and not shown.
    await expect(page.locator(SEL.launcher)).toBeHidden();

    await page.click('#report-a-problem');
    await expect(page.locator(SEL.send)).toBeVisible();
    await expect(page.locator(SEL.screenshot)).toBeVisible();

    // Closed, the keyboard is back on the app's button.
    await page.keyboard.press('Escape');
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(await focused(page)).toBe('report-a-problem');
  });

  test('opens from the keyboard shortcut the app chose, and from nothing less', async ({
    page,
  }) => {
    await page.goto('/feedback-test/test-host.html');
    await page.locator('h1').click();

    // Part of the shortcut is not the shortcut. (Opening the reporter starts by
    // asking for the screen, in the same turn as the key: nothing asked, nothing opening.)
    const screenAskedFor = () => page.evaluate(() => (window as any).captureRequests);
    await page.keyboard.press('Control+F');
    await page.keyboard.press('Shift+F');
    await page.keyboard.press('F');
    expect(await screenAskedFor()).toBe(0);
    await expect(page.locator(SEL.send)).toHaveCount(0);

    await page.keyboard.press('Control+Shift+F');
    await expect(page.locator(SEL.send)).toBeVisible();
    expect(await screenAskedFor()).toBe(1);
  });

  test('the launcher can be taken away and brought back while the page is open', async ({
    page,
  }) => {
    await page.goto('/feedback-test/test.html');
    await expect(page.locator(SEL.launcher)).toBeVisible();

    await page.evaluate(() => ((window as any).CatchDev.isLauncherEnabled = false));
    await expect(page.locator(SEL.launcher)).toBeHidden();
    expect(await page.evaluate(() => (window as any).CatchDev.isLauncherEnabled)).toBe(false);

    await page.evaluate(() => ((window as any).CatchDev.isLauncherEnabled = true));
    await expect(page.locator(SEL.launcher)).toBeVisible();
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();
  });

  test('asked for before start(), it opens nothing and tells the app why', async ({ page }) => {
    await page.goto('/feedback-test/test-not-started.html');
    // Loaded and never started: no launcher either.
    await expect(page.locator(SEL.launcher)).toHaveCount(0);

    await page.click('#report-a-problem');
    await expect
      .poll(() => results(page))
      .toEqual([{ ok: false, kind: 'NotStarted' }]);
    await expect(page.locator(SEL.send)).toHaveCount(0);
  });
});

test.describe('inside the reporter', () => {
  test('a click outside the dialog closes it; a click inside does not', async ({ page }) => {
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();

    await page.getByText('Report a problem').click();
    await expect(page.locator(SEL.send)).toBeVisible();

    // The corner of the window: the dimmed page around the dialog.
    await page.mouse.click(5, 5);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    // Closed that way too, the widget can be opened again.
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();
  });

  test('a click outside does not throw away a report that is on its way', async ({ page }) => {
    // A server that takes the request and never answers.
    await page.route(REPORT, () => {});
    await page.goto('/feedback-test/test.html');
    await send(page, 'Still being sent');
    await expect(page.locator(SEL.send)).toHaveText('Sending…');

    await page.mouse.click(5, 5);
    await expect(page.locator(SEL.send)).toHaveText('Sending…');
    // Cancel is how a send is stopped.
    await page.click(SEL.cancel);
    await expect(page.locator(SEL.send)).toHaveCount(0);
  });

  test('Tab goes round the controls of the reporter and never out to the page', async ({
    page,
  }) => {
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    // It opens with the keyboard in the note.
    expect(await focused(page)).toBe('catchdev.reporter.message');

    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('catchdev.reporter.cancel');
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('catchdev.reporter.send');
    // Past the last control: back to the first, not on to the page behind.
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('catchdev.reporter.undo');
    // And backwards from the first, to the last.
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toBe('catchdev.reporter.send');
  });
});

test.describe('what a report carries', () => {
  /** Answer every report, and keep what was posted. */
  async function captureReports(page: Page): Promise<{ token: string | null; body: string }[]> {
    const reports: { token: string | null; body: string }[] = [];
    await page.route(REPORT, async (route) => {
      reports.push({
        token: route.request().headers()['x-access-token'] ?? null,
        body: route.request().postData() ?? '',
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: `fb_${reports.length}` }),
      });
    });
    return reports;
  }

  test('what start() was given: the key, the user, the environment, the release, and the page', async ({
    page,
  }) => {
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-host.html');
    await page.click('#report-a-problem');
    await page.fill(SEL.message, 'From an app that set everything at the start');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);

    const [{ token, body }] = reports;
    expect(token).toBe('test-key');
    expect(field(body, 'userId')).toBe('user-1');
    expect(field(body, 'email')).toBe('user-1@example.test');
    expect(field(body, 'environment')).toBe('staging');
    expect(field(body, 'appVersion')).toBe('2.4.0');
    expect(field(body, 'appBuild')).toBe('310');
    // The page the user was on, without its query string.
    expect(field(body, 'screenName')).toBe('/feedback-test/test-host.html');
    expect(field(body, 'platform')).toBe('web');
    expect(field(body, 'locale')).toBe(await page.evaluate(() => navigator.language));
    // Nothing the app did not set.
    expect(body).not.toContain('name="meta"');
  });

  test('what the app set later: another user, another environment, and details of its own', async ({
    page,
  }) => {
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-host.html?tab=billing');
    await page.evaluate(() => {
      const widget = (window as any).CatchDev;
      widget.setUser('user-2', 'user-2@example.test');
      widget.setEnvironment('preview');
      widget.setMetadata({ plan: 'pro', account: 'a-1' });
      widget.putMetadata('cartId', '42');
    });
    await page.click('#report-a-problem');
    await page.fill(SEL.message, 'From the second user');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);

    const [{ body }] = reports;
    expect(field(body, 'userId')).toBe('user-2');
    expect(field(body, 'email')).toBe('user-2@example.test');
    expect(field(body, 'environment')).toBe('preview');
    // One JSON object, its keys in order.
    expect(field(body, 'meta')).toBe('{"account":"a-1","cartId":"42","plan":"pro"}');
    expect(field(body, 'screenName')).toBe('/feedback-test/test-host.html');
    expect(body).not.toContain('tab=billing');

    // Signed out: the next report names nobody, and setMetadata starts over.
    await page.evaluate(() => {
      const widget = (window as any).CatchDev;
      widget.setUser();
      widget.setMetadata({ plan: 'free' });
    });
    await page.click('#report-a-problem');
    await page.fill(SEL.message, 'From nobody in particular');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(reports).toHaveLength(2);
    expect(reports[1].body).not.toContain('name="userId"');
    expect(reports[1].body).not.toContain('name="email"');
    expect(field(reports[1].body, 'meta')).toBe('{"plan":"free"}');
  });

  test('a page set up by its script tag alone: its environment, and no screenshot', async ({
    page,
  }) => {
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-tag.html');
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();

    // data-screenshot="off": the screen is never asked for, and nothing is said to be missing.
    expect(await page.evaluate(() => (window as any).captureRequests)).toBe(0);
    await expect(page.locator(SEL.screenshot)).toHaveCount(0);
    await expect(page.getByText("Couldn't capture a screenshot")).toHaveCount(0);

    await page.fill(SEL.message, 'From a page with only the tag');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    const [{ token, body }] = reports;
    expect(token).toBe('test-key');
    expect(field(body, 'environment')).toBe('staging');
    expect(body).not.toContain('name="screenshot"');
  });

  test('the Contact email field is shown only while the app has it turned on', async ({
    page,
  }) => {
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-host.html');
    const turn = (on: boolean) =>
      page.evaluate((value) => ((window as any).CatchDev.isContactFieldEnabled = value), on);

    // Off unless the app asks for it: no field, and the report carries the email
    // the app set (start() was given user-1@example.test).
    expect(await page.evaluate(() => (window as any).CatchDev.isContactFieldEnabled)).toBe(false);
    await page.click('#report-a-problem');
    await expect(page.locator(SEL.send)).toBeVisible();
    await expect(page.locator(SEL.contact)).toHaveCount(0);
    await page.fill(SEL.message, 'From an app that does not ask for an address');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(field(reports[0].body, 'email')).toBe('user-1@example.test');

    // Turned on: the next reporter has it.
    await turn(true);
    await page.click('#report-a-problem');
    await expect(page.locator(SEL.contact)).toBeVisible();
    await page.click(SEL.cancel);

    // Turned off again: the next one does not.
    await turn(false);
    await page.click('#report-a-problem');
    await expect(page.locator(SEL.send)).toBeVisible();
    await expect(page.locator(SEL.contact)).toHaveCount(0);
  });

  test("with the Contact email field on: left empty, the user's email is sent; typed in, the typed address is sent in its place", async ({
    page,
  }) => {
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-host.html');
    await page.evaluate(() => ((window as any).CatchDev.isContactFieldEnabled = true));

    // Named "Contact email", marked optional, and empty, as on iOS and Android: the
    // email the app set is what an empty field stands for, not text written into it.
    await page.click('#report-a-problem');
    const contact = page.getByLabel('Contact email');
    await expect(contact).toBeVisible();
    await expect(contact).toHaveAttribute('data-catchdev', 'catchdev.reporter.contact');
    await expect(contact).toHaveAttribute('placeholder', 'you@email.com');
    await expect(contact).toHaveValue('');
    await expect(page.getByText('optional', { exact: true })).toBeVisible();

    // Left empty: the email the app set.
    await page.fill(SEL.message, 'Nothing typed in the Contact email field');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(field(reports[0].body, 'email')).toBe('user-1@example.test');

    // Typed in: what the user typed, in place of the app's, and as they typed it (a
    // domain in its own script is not rewritten as punycode, as an <input
    // type="email"> would have it in Chrome). From the note, the keyboard goes to
    // the field next.
    await page.click('#report-a-problem');
    await page.fill(SEL.message, 'Please answer me at another address');
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('catchdev.reporter.contact');
    await page.keyboard.type('reply-here@münchen.example');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(reports).toHaveLength(2);
    expect(field(reports[1].body, 'email')).toBe('reply-here@münchen.example');
    // The user is still named by the id the app set.
    expect(field(reports[1].body, 'userId')).toBe('user-1');
  });

  test('a page set up by its script tag alone can turn the Contact email field on', async ({
    page,
  }) => {
    const reports = await captureReports(page);
    // data-contact-field="on", on a page that names no user (nobody signs in to it).
    await page.goto('/feedback-test/test-tag.html');

    await page.click(SEL.launcher);
    await expect(page.locator(SEL.contact)).toBeVisible();
    // Left empty, there is no email to send.
    await page.fill(SEL.message, 'Nobody to answer');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(reports[0].body).not.toContain('name="email"');

    await page.click(SEL.launcher);
    await page.fill(SEL.message, 'Write back to me');
    await page.fill(SEL.contact, 'visitor@example.test');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(field(reports[1].body, 'email')).toBe('visitor@example.test');
  });
});
