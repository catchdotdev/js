import { test, expect, Page } from '@playwright/test';

// Helper function to set up Catch API route handling and verification
async function setupCatchApiCheck(page: Page) {
  let catchApiCalled = false;

  await page.route('**/api/v1/event', async (route) => {
    catchApiCalled = true;

    const req = route.request();
    console.log('Catch API call detected:', {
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
      expect(catchApiCalled).toBe(true);
    },
    verifyApiNotCalled: async () => {
      await page.waitForTimeout(1000);
      expect(catchApiCalled).toBe(false);
    },
  };
}

test.describe('Next.js App with Catch Integration', () => {
  test('should load the home page without triggering Catch API', async ({
    page,
  }) => {
    const { verifyApiNotCalled } = await setupCatchApiCheck(page);

    await page.goto('/');
    await expect(page.getByText('Catch Next.js Test')).toBeVisible();

    await verifyApiNotCalled();
  });

  test('should handle client-side errors', async ({ page }) => {
    await page.goto('/');
    const { verifyApiCalled } = await setupCatchApiCheck(page);

    await page.getByText('Trigger Client Error').click();
    await expect(page.getByText('Error: Test client-side error')).toBeVisible();

    await verifyApiCalled();
  });

  test('should handle API errors', async ({ page }) => {
    const { verifyApiCalled } = await setupCatchApiCheck(page);

    await page.goto('/');
    await page.getByText('Trigger API Error').click();
    await page.waitForURL('**/api/error');
    expect(page.url()).toContain('/api/error');

    await verifyApiCalled();
  });

  test('should handle client-side uncaught errors', async ({ page }) => {
    await page.goto('/');
    const { verifyApiCalled } = await setupCatchApiCheck(page);

    await page.getByText('Trigger Uncaught Error').click();
    await verifyApiCalled();
  });
});
