import { test, expect } from '@playwright/test';

test.describe('Next.js App with TinyCatch Integration', () => {
  test('should load the home page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('TinyCatch Next.js Test')).toBeVisible();
  });

  test('should handle client-side errors', async ({ page }) => {
    // Navigate to the home page
    await page.goto('/');

    // Intercept network requests to the TinyCatch API
    await page.route('**/api/v1/event', async (route) => {
      const request = route.request();

      // Log the request details for verification
      console.log('TinyCatch API called with:', {
        url: request.url(),
        method: request.method(),
        headers: request.headers(),
        postData: request.postDataJSON(),
      });

      // Mock the response
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });

    // Click the button that triggers a client-side error
    await page.getByText('Trigger Client Error').click();

    // Verify the error message is displayed
    await expect(page.getByText('Error: Test client-side error')).toBeVisible();
  });

  test('should handle API errors', async ({ page, request }) => {
    // Intercept network requests to the TinyCatch API
    await page.route('**/api/v1/event', async (route) => {
      const req = route.request();

      // Log the request details for verification
      console.log('TinyCatch API called with:', {
        url: req.url(),
        method: req.method(),
        headers: req.headers(),
        postData: req.postDataJSON(),
      });

      // Mock the response
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });

    // Navigate to the home page
    await page.goto('/');

    // Click the link that triggers an API error
    await page.getByText('Trigger API Error').click();

    // Wait for navigation to complete
    await page.waitForURL('**/api/error');

    // Verify the error response (this will be a 500 page)
    expect(page.url()).toContain('/api/error');
  });
});
