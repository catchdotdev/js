import { test, expect } from '@playwright/test';

test.describe('Browser Bundle Script', () => {
  test('should make an API call when an error is thrown', async ({ page }) => {
    await page.route('**/api/v1/event', async (route) => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      expect(request.url()).toBe('https://api.tinycatch.com/api/v1/event');
      expect(await request.postData()).toContain('message');
      expect(await request.postData()).toContain('source');
      expect(await request.postData()).toContain('line');
      expect(await request.postData()).toContain('column');
      expect(await request.postData()).toContain('meta');
      route.fulfill({ status: 200, body: '{}' });
    });
    await page.goto(`./test.html`);
    await page.click('#throw-error');
    await page.click('#throw-error');
    await page.click('#throw-error');
    await page.waitForTimeout(500);
  });
});
