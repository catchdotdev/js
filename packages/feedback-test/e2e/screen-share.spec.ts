import { test, expect as patiently, type Page } from '@playwright/test';
import { SEL, look, pictureIn, sharing } from './support';

// In the other tests a canvas stands in for the screen. Here the browser shares its own tab, and what
// it sends is what the widget has to live with: a frame when something on the page is drawn anew, and
// none from a page that stands still. What it asks a person before it shares, it answers by itself.

test.use({
  // The whole of Chrome, without its window. The headless browser of the other tests can't share a screen.
  channel: 'chromium',
  launchOptions: {
    args: ['--auto-accept-this-tab-capture'],
    // Above a tab that is shared is a bar that says so. Told to show none, the browser crashes there.
    ignoreDefaultArgs: ['--disable-infobars'],
  },
  // The page is as large as the window leaves it, also while the bar is there.
  viewport: null,
});

// A machine that is busy with something else takes its time over a page.
test.describe.configure({ timeout: 90_000 });
const expect = patiently.configure({ timeout: 20_000 });

/** The page, with a colour in each of three corners, and the widget's button in the fourth. */
async function open(page: Page): Promise<void> {
  // Kept, to see that the sharing ends.
  await page.addInitScript(() => {
    const media = navigator.mediaDevices as MediaDevices;
    const share = media.getDisplayMedia.bind(media);
    media.getDisplayMedia = async (options) => ((window as any).shared = await share(options));
  });
  await page.goto('/feedback-test/test.html');
  await page.evaluate(() => {
    for (const [colour, corner] of [
      ['rgb(200, 30, 30)', 'left: 0; top: 0'],
      ['rgb(30, 150, 30)', 'right: 0; top: 0'],
      ['rgb(30, 30, 200)', 'left: 0; bottom: 0'],
    ]) {
      const box = document.body.appendChild(document.createElement('div'));
      box.style.cssText = `position: fixed; width: 90px; height: 90px; background: ${colour}; ${corner}`;
    }
  });
}

test('the picture is of the page, with neither the launcher nor the reporter on it', async ({ page }) => {
  const bodies: Buffer[] = [];
  await page.route('**/api/v1/feedback/report', async (route) => {
    bodies.push(route.request().postDataBuffer()!);
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"fb_shared"}' });
  });
  await open(page);
  await page.click(SEL.launcher);
  await page.fill(SEL.message, 'As I see it');
  await page.click(SEL.send);
  await expect(page.locator(SEL.success)).toBeVisible();

  const points: [number, number][] = [[0.02, 0.03], [0.98, 0.03], [0.02, 0.97], [0.5, 0.5]];
  const picture = pictureIn(bodies[0]);
  const { size, colours } = await look(page, picture, ...points);
  // As wide as the page: a tab is shared at its own size, up to the screen's.
  expect(size[0]).toBe(await page.evaluate(() => innerWidth * devicePixelRatio));
  const [topLeft, topRight, bottomLeft, middle] = colours;
  expect(topLeft[0], `the red corner: ${topLeft}`).toBeGreaterThan(topLeft[2] + 100);
  expect(topRight[1], `the green corner: ${topRight}`).toBeGreaterThan(topRight[0] + 80);
  expect(bottomLeft[2], `the blue corner: ${bottomLeft}`).toBeGreaterThan(bottomLeft[0] + 100);
  // Neither the reporter nor what it lays over the page.
  expect(Math.min(...middle), `the middle of the page: ${middle}`).toBeGreaterThan(240);
  // Where the launcher is on the page, 31 points from the two edges.
  const [width, height] = size;
  const { colours: corner } = await look(page, picture, [1 - 31 / width, 1 - 31 / height]);
  expect(Math.min(...corner[0]), `the launcher's corner: ${corner[0]}`).toBeGreaterThan(240);
  expect(await sharing(page)).toEqual(['ended']);
});

test('on a page where nothing moves, the reporter opens each time somebody asks for it', async ({ page }) => {
  await open(page);
  for (let time = 1; time <= 12; time++) {
    await page.click(SEL.launcher);
    await expect(page.locator(SEL.screenshot), `the reporter, time ${time}`).toBeVisible({ timeout: 4_000 });
    expect(await sharing(page)).toEqual(['ended']);
    await page.keyboard.press('Escape');
    await expect(page.locator(SEL.message)).toBeHidden();
  }
});

// Chrome scales such a page up to the size of the screen as it begins to share it, and sends pictures while
// it does: the page small in a corner and the rest black, or a part of it magnified. Without a graphics chip,
// as on GitHub's machines, it doesn't scale it: there only the stand-in in reporter.spec.ts shows the fault.
test('on a screen larger than the window, each picture is of the whole page', async ({ playwright, baseURL }) => {
  const browser = await playwright.chromium.launch({
    channel: 'chromium',
    args: ['--auto-accept-this-tab-capture', '--window-size=1280,860', '--screen-info={1920x1080}'],
    ignoreDefaultArgs: ['--disable-infobars'],
  });
  try {
    const page = await browser.newPage({ baseURL, viewport: null });
    await open(page);
    for (let time = 1; time <= 12; time++) {
      await page.click(SEL.launcher);
      const shot = page.locator(SEL.screenshot);
      await expect(shot, `the reporter, time ${time}`).toBeVisible();
      const [topRight, bottomLeft] = await shot.evaluate((element) => {
        const canvas = element as HTMLCanvasElement;
        const ctx = canvas.getContext('2d')!;
        const at = (x: number, y: number) =>
          [...ctx.getImageData(Math.round(x * canvas.width), Math.round(y * canvas.height), 1, 1).data].slice(0, 3);
        return [at(0.98, 0.03), at(0.02, 0.97)];
      });
      expect(topRight[1], `time ${time}, the green corner: ${topRight}`).toBeGreaterThan(topRight[0] + 80);
      expect(bottomLeft[2], `time ${time}, the blue corner: ${bottomLeft}`).toBeGreaterThan(bottomLeft[0] + 100);
      await page.keyboard.press('Escape');
      await expect(page.locator(SEL.message)).toBeHidden();
    }
  } finally {
    await browser.close();
  }
});
