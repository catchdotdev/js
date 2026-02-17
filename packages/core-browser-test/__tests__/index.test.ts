import { init, log } from '@catch.dev/core/browser';
import { jest } from '@jest/globals';

describe('Express v5 Unit Tests (jest.fn)', () => {
    beforeEach(() => {
        window.fetch = jest.fn() as any
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });
    it('should call fetch with the correct parameters after initialization and an error is simulated', async () => {
        const givenKey = 'test-key';
        const givenVersion = '1.0.0';
        const givenEnvironment = 'test';
        const givenBaseUrl = 'https://test-url.com';
        init(givenKey, givenVersion, givenEnvironment, givenBaseUrl);
        try {
            throw new Error('Test error');
        } catch (err: any) {
            await log(err.message, 'test.js', 123, 45, err);
        }
        expect(window.fetch).toHaveBeenCalledTimes(1);
        expect(window.fetch).toHaveBeenCalledWith(
            `${givenBaseUrl}/api/v1/event`,
            expect.objectContaining({
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: expect.any(String),
            })
        );
        // Optional: Check the body contents
        // const fetchCallArgs = (window.fetch as jest.Mock).mock.calls[0];
        // const requestBody = JSON.parse(fetchCallArgs[1].body);
        // expect(requestBody).toMatchObject({
        //     message: 'Test error',
        //     file: 'test.js',
        //     line: 123,
        //     column: 45,
        // });
    });
});
