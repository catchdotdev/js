import { test, expect, Page } from '@playwright/test';

// Helper function to set up TinyCatch API route handling and verification
async function setupTinyCatchApiCheck(page: Page) {
  let tinyCatchApiCalled = false;

  await page.route('**/api/v1/event', async (route) => {
    tinyCatchApiCalled = true;

    const req = route.request();
    console.log('TinyCatch API call detected:', {
      url: req.url(),
      method: req.method(),
    });

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });

  return {
    verifyApiCalled: async () => {
      await page.waitForTimeout(1000);
      expect(tinyCatchApiCalled).toBe(true);
    },
    verifyApiNotCalled: async () => {
      await page.waitForTimeout(1000);
      expect(tinyCatchApiCalled).toBe(false);
    },
  };
}

test.describe('Next.js App with TinyCatch Integration', () => {
  test('should load the home page without triggering TinyCatch API', async ({
    page,
  }) => {
    const { verifyApiNotCalled } = await setupTinyCatchApiCheck(page);

    await page.goto('/');
    await expect(page.getByText('TinyCatch Next.js Test')).toBeVisible();

    await verifyApiNotCalled();
  });

  test('should handle client-side errors', async ({ page }) => {
    await page.goto('/');
    const { verifyApiCalled } = await setupTinyCatchApiCheck(page);

    await page.getByText('Trigger Client Error').click();
    await expect(page.getByText('Error: Test client-side error')).toBeVisible();

    await verifyApiCalled();
  });

  test('should handle API errors', async ({ page }) => {
    const { verifyApiCalled } = await setupTinyCatchApiCheck(page);

    await page.goto('/');
    await page.getByText('Trigger API Error').click();
    await page.waitForURL('**/api/error');
    expect(page.url()).toContain('/api/error');

    await verifyApiCalled();
  });

  test('should handle client-side uncaught errors', async ({ page }) => {
    await page.goto('/');
    const { verifyApiCalled } = await setupTinyCatchApiCheck(page);

    await page.getByText('Trigger Uncaught Error').click();
    await verifyApiCalled();
  });
});
