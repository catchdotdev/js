import { createRequire } from 'node:module';
import path from 'node:path';
import { test, expect as patiently, type Page, type Route } from '@playwright/test';
import {
  SEL,
  field,
  focused,
  look,
  pictureIn,
  sharing,
  stubScreenCapture,
  type Picture,
} from './support';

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

/** The colour of one pixel of the page as it is drawn, as [red, green, blue]. */
async function pixel(page: Page, x: number, y: number): Promise<number[]> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
  }, png.toString('base64'));
}

/** A line across the screenshot, a quarter in from each side, this far down it. */
async function drawAcross(page: Page, down: number): Promise<void> {
  const box = (await page.locator(SEL.screenshot).boundingBox())!;
  const y = box.y + box.height * down;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 5 });
  await page.mouse.up();
}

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
  const RATE_LIMITED = 'Too many reports were sent just now. Please try again in a moment.';

  for (const [status, text] of [
    [401, NOT_SET_UP],
    [403, NOT_SET_UP],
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

  test("a 429: the user is told to try again in a moment, and Send waits out the server's pause", async ({
    page,
  }) => {
    let attempts = 0;
    await page.route(REPORT, async (route) => {
      attempts += 1;
      await route.fulfill(
        attempts === 1
          ? {
              status: 429,
              headers: { 'retry-after': '3' },
              contentType: 'application/json',
              body: '{"message":"Too many reports for this key. Try again in a minute."}',
            }
          : { status: 200, contentType: 'application/json', body: '{"id":"fb_after_the_pause"}' },
      );
    });
    await page.goto('/feedback-test/test.html');
    await send(page, 'Sent at a busy moment');

    await expect(page.locator(SEL.error)).toHaveText(RATE_LIMITED);
    await expect(page.locator(SEL.send)).toBeDisabled();
    await expect(page.locator(SEL.message)).toHaveValue('Sent at a busy moment');
    expect(await results(page)).toEqual([{ ok: false, kind: 'Server', status: 429 }]);
    // Pressed again at once (it used to go out 49 ms later): nothing goes.
    await page.locator(SEL.send).click({ force: true });

    // Once the pause is over Send works again, and nothing went out by itself.
    await expect(page.locator(SEL.send)).toBeEnabled({ timeout: 10_000 });
    await expect(page.locator(SEL.error)).toBeHidden();
    expect(attempts).toBe(1);
    await page.click(SEL.send);
    await expect(page.locator(SEL.success)).toBeVisible();
    expect(attempts).toBe(2);
  });

  test("an answer that is not the API's (a proxy's page) is not taken for a report that arrived", async ({
    page,
  }) => {
    await page.route(REPORT, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Sign in</title>' }),
    );
    await page.goto('/feedback-test/test.html');
    await send(page, 'Did this arrive?');

    await expect(page.locator(SEL.error)).toHaveText(WENT_WRONG);
    await expect(page.locator(SEL.message)).toHaveValue('Did this arrive?');
    await expect(page.locator(SEL.success)).toHaveCount(0);
    expect(await results(page)).toEqual([{ ok: false, kind: 'Server', status: 200 }]);
  });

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

test.describe('when a report gets through', () => {
  test('the user is told so, then the reporter closes by itself', async ({ page }) => {
    await page.route(REPORT, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_sent"}' }),
    );
    await page.goto('/feedback-test/test.html');
    await send(page, 'The header overlaps the logo');

    // It used to just close, and people sent the same report again.
    const sent = page.locator(SEL.success);
    await expect(sent).toBeVisible();
    await expect(sent).toContainText('Report sent');
    await expect(sent).toContainText('Thanks for helping make this better.');
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(await focused(page)).toBe('catchdev.reporter.success.done');
    expect(await results(page)).toEqual([{ ok: true, id: 'fb_sent' }]);

    await expect(sent).toHaveCount(0, { timeout: 10_000 });
    expect(await focused(page)).toBe('catchdev.launcher');
  });

  test('the report does not carry the address of the page it was sent from', async ({ page }) => {
    const referers: (string | null)[] = [];
    await page.route(REPORT, async (route) => {
      referers.push(await route.request().headerValue('referer'));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_no_referer"}' });
    });
    // An address with something in it that is nobody else's business.
    await page.goto('/feedback-test/test.html?invite=TOKEN123');
    await send(page, 'Where was I?');
    await expect(page.locator(SEL.success)).toBeVisible();

    expect(referers).toEqual([null]);
  });

  test('closing the page while a report is on its way asks first', async ({ page }) => {
    // A server that takes the request and never answers: a slow upload.
    await page.route(REPORT, () => {});
    await page.goto('/feedback-test/test.html');
    await send(page, 'Sent from a train');
    await expect(page.locator(SEL.send)).toHaveText('Sending…');

    const asked = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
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

  test('of a page that stands still is there as well: the widget has it drawn anew', async ({
    page,
  }) => {
    await stubScreenCapture(page, { sends: 'on a change' });
    // What is set to happen again and again, and not stopped.
    await page.addInitScript(() => {
      const going = ((window as any).going = new Set<number>());
      const { setInterval: start, clearInterval: stop } = window;
      (window as any).setInterval = (...what: Parameters<typeof start>) => {
        const id = start(...what) as unknown as number;
        going.add(id);
        return id;
      };
      (window as any).clearInterval = (id: number) => {
        going.delete(id);
        stop(id);
      };
    });
    const going = () => page.evaluate(() => ((window as any).going as Set<number>).size);
    await page.goto('/feedback-test/test.html');
    const before = await going();
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    expect(await going()).toBe(before);
    expect(await sharing(page)).toEqual(['ended']);
  });

  // Where a page's <body> has a transform or a filter, "fixed" is measured from the body.
  for (const [where, style] of Object.entries({
    'one screen tall, and scrolled away': 'html, body { height: 100% } body { filter: grayscale(1) }',
    'larger than the window': 'body { transform: scale(1.3) }',
    'larger than the window, and scrolled': 'body { transform: scale(1.3); height: 9000px }',
  })) {
    test(`is there also on a page whose <body> is ${where}: the widget draws where it is seen`, async ({ page }) => {
      await stubScreenCapture(page, { sends: 'on a change' });
      await page.goto('/feedback-test/test.html');
      await page.addStyleTag({ content: style });
      await page.evaluate((scrolls) => {
        if (!scrolls) return;
        document.body.appendChild(document.createElement('div')).style.cssText = 'height: 9000px';
        scrollTo(0, 5000);
      }, where.includes('scrolled'));
      const body = await page.evaluate(() => document.body.getBoundingClientRect().toJSON());
      expect(Math.min(body.left, body.top), 'the corner of <body> is out of view').toBeLessThan(0);

      // Where the page has put the button as well: so not with the mouse, which would scroll to it.
      await page.locator(SEL.launcher).evaluate((button) => (button as HTMLElement).click());
      await expect(page.locator(SEL.screenshot)).toBeVisible();
    });
  }

  test('what the widget draws for it takes up no room on the page', async ({ page }) => {
    await stubScreenCapture(page, { sends: 'on a change' });
    await page.goto('/feedback-test/test.html');
    // Such a page would have the widget's own "fixed" mean nothing.
    await page.addStyleTag({ content: 'html, body { height: 100% } body > * { position: relative !important }' });
    const size = () =>
      page.evaluate(() => {
        const { scrollWidth, scrollHeight } = document.documentElement;
        return { scrollWidth, scrollHeight, inBody: document.body.children.length };
      });
    const { inBody, ...before } = await size();
    await page.click(SEL.launcher);
    await page.waitForFunction((least) => document.body.children.length > least, inBody);
    expect(await size()).toEqual({ ...before, inBody: inBody + 1 });
    await expect(page.locator(SEL.screenshot)).toBeVisible();
  });

  test('is of the whole page, also where the first one the browser sends has it small in a corner', async ({
    page,
  }) => {
    await stubScreenCapture(page, { sends: 'small at first' });
    const bodies: Buffer[] = [];
    await page.route(REPORT, async (route) => {
      bodies.push(route.request().postDataBuffer()!);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_whole"}' });
    });
    await page.goto('/feedback-test/test.html');
    for (const note of ['The first', 'and one after it']) {
      await send(page, note);
      await expect(page.locator(SEL.success)).toBeVisible();
      await page.click(SEL.successDone);
      // The page is orange there. With the page small in the other corner it is black.
      const { colours } = await look(page, pictureIn(bodies.at(-1)!), [0.98, 0.98]);
      expect(colours[0][0], `${note}: ${colours[0]}`).toBeGreaterThan(200);
    }
  });

  test('when somebody ends the sharing before one came, the reporter opens without, and says so', async ({
    page,
  }) => {
    await stubScreenCapture(page, { sends: 'nothing' });
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await page.waitForFunction(() => (window as any).shared);
    await page.evaluate(() => {
      for (const track of ((window as any).shared as MediaStream).getTracks()) track.stop();
    });

    // At once: not after the five seconds that a browser has for its picture.
    await expect(
      page.getByText("Couldn't capture a screenshot — your note will still be sent."),
    ).toBeVisible({ timeout: 3_000 });
    await expect(page.locator(SEL.screenshot)).toHaveCount(0);
  });

  test('when the browser never sends one, the reporter opens without, and nothing stays shared', async ({
    page,
  }) => {
    await stubScreenCapture(page, { sends: 'nothing' });
    await page.goto('/feedback-test/test.html');
    const onThePage = () => page.evaluate(() => document.body.children.length);
    const before = await onThePage();
    await page.click(SEL.launcher);

    await expect(
      page.getByText("Couldn't capture a screenshot — your note will still be sent."),
    ).toBeVisible();
    expect(await sharing(page)).toEqual(['ended']);
    await page.keyboard.press('Escape');
    await expect(page.locator(SEL.message)).toHaveCount(0);
    // The button is back, and the widget has left nothing else behind.
    await expect(page.locator(SEL.launcher)).toBeVisible();
    expect(await onThePage()).toBe(before);
  });

  test('is there when the page is in the background, where no animation frame comes', async ({
    page,
  }) => {
    // Somebody shared another tab, and the browser took them to it.
    await page.addInitScript(() => {
      window.requestAnimationFrame = () => 0;
    });
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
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

  /** Open the reporter on this screen, draw one line across its middle, send, and get the picture. */
  async function reportOf(page: Page): Promise<Picture> {
    const bodies: Buffer[] = [];
    await page.route(REPORT, async (route) => {
      bodies.push(route.request().postDataBuffer()!);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_shot"}' });
    });
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot)).toBeVisible();
    await drawAcross(page, 0.5);
    await page.fill(SEL.message, 'With a picture');
    await page.click(SEL.send);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect(bodies).toHaveLength(1);
    return pictureIn(bodies[0]);
  }
  const isPen = ([red, green, blue]: number[]) => red > 200 && green < 120 && blue < 120;

  test('of a 5K screen is uploaded 2560 pixels wide: all of it, with the drawing in its place', async ({
    page,
  }) => {
    await stubScreenCapture(page, { width: 5120, height: 2880 });
    const picture = await reportOf(page);

    const { size, colours } = await look(page, picture, [0.01, 0.005], [0.99, 0.99], [0.5, 0.5]);
    expect(size).toEqual([2560, 1440]);
    const [topLeft, bottomRight, middle] = colours;
    expect(topLeft[2], 'the blue corner of the page').toBeGreaterThan(150);
    expect(bottomRight[0], 'the orange corner of the page').toBeGreaterThan(200);
    expect(bottomRight[2], 'the orange corner of the page').toBeLessThan(60);
    expect(isPen(middle), `the line that was drawn: ${middle}`).toBe(true);
  });

  test.describe('in a browser that writes no WebP, as Safari', () => {
    // Asked for a type it can't write, a browser hands over a PNG.
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => {
        const toBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
          toBlob.call(this, done, type === 'image/webp' ? 'image/png' : type, quality);
        };
      });
    });

    test('is uploaded as a PNG, named for what it is', async ({ page }) => {
      const picture = await reportOf(page);

      expect([picture.filename, picture.type]).toEqual(['screenshot.png', 'image/png']);
      expect(picture.bytes.subarray(0, 4).toString('latin1')).toBe('\x89PNG');
      const { size, colours } = await look(page, picture, [0.5, 0.5]);
      expect(size).toEqual([1280, 800]);
      expect(isPen(colours[0]), `the line that was drawn: ${colours[0]}`).toBe(true);
    });

    test('is uploaded as a JPEG when the server would refuse the PNG for its size', async ({
      page,
    }) => {
      // The largest picture the widget makes, and one that a PNG can't make small. The server takes
      // 8 MB, and stores the report without a picture that is larger.
      await stubScreenCapture(page, { width: 2560, height: 2560, noise: true });
      const picture = await reportOf(page);

      expect([picture.filename, picture.type]).toEqual(['screenshot.jpg', 'image/jpeg']);
      expect(picture.bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
      expect(picture.bytes.length).toBeLessThan(8 * 1024 * 1024);
      const { size, colours } = await look(page, picture, [0.5, 0.5]);
      expect(size).toEqual([2560, 2560]);
      expect(isPen(colours[0]), `the line that was drawn: ${colours[0]}`).toBe(true);
    });
  });

  test('carries what the user drew on it, and not what they took back with Undo or Clear', async ({
    page,
  }) => {
    // The picture in each report, as it was uploaded.
    const pictures: Picture[] = [];
    await page.route(REPORT, async (route) => {
      pictures.push(pictureIn(route.request().postDataBuffer()!));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_drawn"}' });
    });
    const drawnOn = async (picture: Picture, x: number, y: number): Promise<boolean> =>
      isPen((await look(page, picture, [x, y])).colours[0]);
    const draw = (down: number): Promise<void> => drawAcross(page, down);
    const sendReport = async (note: string): Promise<Picture> => {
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

  test('a click outside keeps a note that has been written', async ({ page }) => {
    await page.goto('/feedback-test/test.html');
    await page.click(SEL.launcher);
    await page.fill(SEL.message, 'A long, careful description of the bug');

    await page.mouse.click(5, 5);
    await expect(page.locator(SEL.message)).toHaveValue('A long, careful description of the bug');
    // Cancel is how it is thrown away.
    await page.click(SEL.cancel);
    await expect(page.locator(SEL.send)).toHaveCount(0);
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

  test('names the browser, and the OS version where the browser gives it', async ({ page }) => {
    // What Chrome 131 on macOS 15.1 says when asked. Its user agent says neither: it
    // reads "Mac OS X 10_15_7" on every macOS.
    await page.addInitScript(() => {
      const fullVersionList = [
        { brand: 'Google Chrome', version: '131.0.6778.86' },
        { brand: 'Chromium', version: '131.0.6778.86' },
        { brand: 'Not_A Brand', version: '24.0.0.0' },
      ];
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        configurable: true,
        get: () => ({
          platform: 'macOS',
          mobile: false,
          brands: fullVersionList.map(({ brand, version }) => ({ brand, version: version.split('.')[0] })),
          getHighEntropyValues: async () => ({ platform: 'macOS', platformVersion: '15.1.0', fullVersionList }),
        }),
      });
    });
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-host.html');
    await page.click('#report-a-problem');
    await page.fill(SEL.message, 'Which browser is this?');
    await page.click(SEL.send);
    await expect(page.locator(SEL.success)).toBeVisible();

    const [{ body }] = reports;
    expect(field(body, 'osVersion')).toBe('macOS 15.1');
    expect(field(body, 'device')).toMatch(/^Chrome 131 · \d+x\d+@[\d.]+x$/);
  });

  test('the script tag loaded twice puts one launcher on the page: the first', async ({ page }) => {
    const reports = await captureReports(page);
    await page.goto('/feedback-test/test-twice.html');
    await expect(page.locator(SEL.launcher)).toHaveCount(1);

    await page.click(SEL.launcher);
    await page.fill(SEL.message, 'Which key does this go with?');
    await page.click(SEL.send);
    await expect(page.locator(SEL.success)).toBeVisible();
    expect(reports.map((report) => report.token)).toEqual(['test-key']);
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

test.describe('on pages that do things of their own', () => {
  test("opened from the page's own modal dialog, the reporter is on top and takes the typing", async ({
    page,
  }) => {
    await page.goto('/feedback-test/test-dialog.html');
    await page.click('#open-settings');
    await page.click('#report-a-problem');
    await expect(page.locator(SEL.send)).toBeVisible();

    // On top: what is under the middle of the note is the reporter, not the page's dialog.
    const onTop = await page.evaluate(() => {
      const host = document.querySelector('[data-catchdev-host="reporter"]')!;
      const note = host.shadowRoot!.querySelector('textarea')!.getBoundingClientRect();
      return document.elementFromPoint(note.x + note.width / 2, note.y + note.height / 2) === host;
    });
    expect(onTop).toBe(true);
    // A real click into the note, and real typing: it used to go nowhere.
    await page.locator(SEL.message).click();
    await page.keyboard.type('help me');
    await expect(page.locator(SEL.message)).toHaveValue('help me');

    // Escape closes the reporter and nothing else: the page's dialog stays open, and the
    // page's own Escape handling never hears of it.
    await page.keyboard.press('Escape');
    await expect(page.locator(SEL.send)).toHaveCount(0);
    await expect(page.locator('#settings')).toHaveAttribute('open', '');
    expect(await page.evaluate(() => (window as any).pageHeardEscape)).toBe(0);
  });

  test('on a page whose body has a transform, launcher and reporter stay in the window, and the launcher stays when the body is replaced', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/feedback-test/test-transform.html');
    /** Whether the launcher's host is in <body>, where React 18's hydration leaves it alone. */
    const inBody = () =>
      page.evaluate(
        () => document.querySelector('[data-catchdev-host="launcher"]')?.parentElement === document.body,
      );
    expect(await inBody()).toBe(true);
    /** The launcher, near the bottom right of the window (not of the 3000px body). */
    const inTheCorner = async () => {
      const box = (await page.locator(SEL.launcher).boundingBox())!;
      expect(box.x + box.width).toBeGreaterThan(1280 - 80);
      expect(box.x + box.width).toBeLessThanOrEqual(1280);
      expect(box.y + box.height).toBeGreaterThan(720 - 80);
      expect(box.y + box.height).toBeLessThanOrEqual(720);
    };
    await inTheCorner();
    await page.evaluate(() => window.scrollTo(0, 1500));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    await inTheCorner();

    // The reporter too, scrolled down as it is: it used to open far above the window.
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();
    const dialog = (await page.locator('.cd-dialog').boundingBox())!;
    expect(dialog.y).toBeGreaterThanOrEqual(0);
    expect(dialog.y + dialog.height).toBeLessThanOrEqual(720);
    await page.keyboard.press('Escape');
    await expect(page.locator(SEL.send)).toHaveCount(0);

    // What Turbo and pjax do on every navigation: the launcher used to go with the body.
    await page.evaluate(() => (window as any).nextPage());
    await expect(page.locator(SEL.launcher)).toHaveCount(1);
    expect(await inBody()).toBe(true);
    await inTheCorner();
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();
  });

  test('an open reporter stays open and on top, with what was typed, when the page replaces its body', async ({
    page,
  }) => {
    await page.route(REPORT, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_after_the_swap"}' }),
    );
    await page.goto('/feedback-test/test-transform.html');
    await page.click(SEL.launcher);
    await page.fill(SEL.message, 'Written before the page changed under it');

    // A navigation of the page's own, while the reporter is open.
    await page.evaluate(() => (window as any).nextPage());
    // Back in the new body, and a modal dialog again: leaving the page took it out of
    // the top layer.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const host = document.querySelector('[data-catchdev-host="reporter"]');
          return (
            host?.parentElement === document.body &&
            host.shadowRoot!.querySelector('dialog')!.matches(':modal')
          );
        }),
      )
      .toBe(true);
    await expect(page.locator(SEL.message)).toHaveValue('Written before the page changed under it');
    await page.click(SEL.send);
    await expect(page.locator(SEL.success)).toBeVisible();
  });

  /**
   * React 18 itself hydrating the whole page, as Remix and any hydrateRoot(document, ...)
   * do: React finds nothing it did not render, and the launcher is still there, at the
   * end of <body>, and works. Put in <html> beside the body, or in the middle of it by a
   * tag that ran while the page was parsed, the launcher made React give up hydrating,
   * log errors, render the page again and drop it.
   */
  async function hydratesWithTheLauncher(page: Page, address: string): Promise<void> {
    const require = createRequire(import.meta.url);
    const umd = (pkg: string, file: string) =>
      path.join(path.dirname(require.resolve(`${pkg}/package.json`)), 'umd', file);
    await page.route('**/vendor/react.js', (route) =>
      route.fulfill({ path: umd('react', 'react.development.js'), contentType: 'text/javascript' }),
    );
    await page.route('**/vendor/react-dom.js', (route) =>
      route.fulfill({ path: umd('react-dom', 'react-dom.development.js'), contentType: 'text/javascript' }),
    );
    const complaints: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && /hydrat|server HTML|did not (expect|match)/i.test(message.text())) {
        complaints.push(message.text());
      }
    });
    // The <html> the server sent, as the parser puts it in: React 18 renders a new one
    // when hydrating fails.
    await page.addInitScript(() => {
      const record = () => {
        if (!(window as any).sentHtml && document.documentElement) {
          (window as any).sentHtml = document.documentElement;
        }
      };
      record();
      new MutationObserver(record).observe(document, { childList: true });
    });
    await page.goto(address);

    // Hydrated: React has taken the server's <main> for its own.
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(document.querySelector('main')!).some((key) => key.startsWith('__reactFiber')),
        ),
      )
      .toBe(true);
    expect(await page.evaluate(() => (window as any).hydrationErrors)).toEqual([]);
    expect(complaints).toEqual([]);
    expect(await page.evaluate(() => (window as any).sentHtml === document.documentElement)).toBe(true);
    await expect(page.locator(SEL.launcher)).toHaveCount(1);
    expect(
      await page.evaluate(
        () => document.querySelector('[data-catchdev-host="launcher"]')!.parentElement === document.body,
      ),
    ).toBe(true);
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();
  }

  test('a page React 18 hydrates as a whole keeps the launcher, and React finds nothing it did not render', async ({
    page,
  }) => {
    await hydratesWithTheLauncher(page, '/feedback-test/test-hydrate.html');
  });

  test('the same, with the tag React rendered at the start of <body>, where it runs while the page is parsed', async ({
    page,
  }) => {
    await hydratesWithTheLauncher(page, '/feedback-test/test-hydrate-start.html');
  });

  test('the same, with the tag React rendered in <head>', async ({ page }) => {
    await hydratesWithTheLauncher(page, '/feedback-test/test-hydrate-head.html');
  });

  test("a page whose CSS styles every ::backdrop and [popover] is neither dimmed nor covered by the launcher", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/feedback-test/test-page-styles.html');
    await expect(page.locator(SEL.launcher)).toBeVisible();

    // The middle of the white page is white. A ::backdrop rule meant for the page's own
    // dialogs reached the launcher's popover too, and dimmed the whole page to grey.
    expect(await pixel(page, 640, 400)).toEqual([255, 255, 255]);
    // The page's Chat button near the corner takes its click. A [popover] rule made the
    // launcher's host a 240 by 80 box over it, which took the click instead.
    await page.click('#chat', { timeout: 5_000 });
    expect(await page.evaluate(() => (window as any).chats)).toBe(1);
    // And the launcher is in its corner, and works.
    const box = (await page.locator(SEL.launcher).boundingBox())!;
    expect(box.x + box.width).toBeGreaterThan(1280 - 80);
    expect(box.y + box.height).toBeGreaterThan(720 - 80);
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.send)).toBeVisible();
  });

  test('a page that hides every empty <div> still shows the launcher and the reporter, and answers after', async ({
    page,
  }) => {
    await page.goto('/feedback-test/test-empty-divs.html');
    // The launcher: drawn, and it opens the reporter. It was neither, and Tab skipped it.
    await expect(page.locator(SEL.launcher)).toBeVisible();
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.message)).toBeVisible();
    await page.click(SEL.cancel);
    await expect(page.locator(SEL.send)).toHaveCount(0);

    // The app's own button: the reporter is drawn and takes typing. It was a modal
    // dialog nobody could see, over a page that no longer answered (on a phone, with no
    // Escape key, until a reload).
    await page.click('#report-a-problem');
    await expect(page.locator(SEL.message)).toBeVisible();
    await page.fill(SEL.message, 'Seen, and typed in');
    await page.click(SEL.cancel);
    await expect(page.locator(SEL.send)).toHaveCount(0);
    // Closed, the page answers again.
    await page.click('#pay', { timeout: 5_000 });
    expect(await page.evaluate(() => (window as any).payments)).toBe(1);
  });

  test("typing in the reporter does not set off the page's own keyboard shortcuts", async ({
    page,
  }) => {
    await page.goto('/feedback-test/test-host.html');
    // Shortcuts as a video player has them: any key, unless it is typed into a text field.
    await page.evaluate(() => {
      (window as any).shortcuts = [];
      for (const type of ['keydown', 'keypress', 'keyup']) {
        document.addEventListener(type, (event) => {
          const target = event.target as HTMLElement;
          if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
            return;
          }
          (window as any).shortcuts.push(`${event.type} ${(event as KeyboardEvent).key}`);
        });
      }
    });
    const shortcuts = () => page.evaluate(() => (window as any).shortcuts as string[]);
    // On the page itself they work.
    await page.keyboard.press('f');
    expect(await shortcuts()).toEqual(['keydown f', 'keypress f', 'keyup f']);
    await page.evaluate(() => ((window as any).shortcuts = []));

    // In the note they did too: out of the reporter's shadow root a key comes from a
    // <div>, not from a text field.
    await page.click('#report-a-problem');
    await expect(page.locator(SEL.message)).toBeVisible();
    expect(await focused(page)).toBe('catchdev.reporter.message');
    await page.keyboard.type('fk m');
    await expect(page.locator(SEL.message)).toHaveValue('fk m');
    // The reporter's own keys still work: Tab moves on inside it.
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('catchdev.reporter.cancel');
    expect(await shortcuts()).toEqual([]);

    // And Escape closes it without the page hearing it go down.
    await page.keyboard.press('Escape');
    await expect(page.locator(SEL.send)).toHaveCount(0);
    expect((await shortcuts()).filter((key) => !key.startsWith('keyup'))).toEqual([]);
  });
});
