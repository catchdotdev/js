import { init, log } from '@catch.dev/core';
import fetchMock from 'fetch-mock';
import { CallLog } from 'fetch-mock';

describe('Express v5 Unit Tests (fetch-mock v12)', () => {
    beforeEach(() => {
        fetchMock.mockGlobal();
    });

    afterEach(() => {
        fetchMock.hardReset();
    });

    it('should call fetch with the correct parameters after initialization and an error is simulated', async () => {
        const givenKey = 'test-key';
        const givenVersion = '1.0.0';
        const givenEnvironment = 'test';
        const givenBaseUrl = 'https://test-url.com';
        // Answered here, so that nothing is left queued for a retry that would
        // go to a real host once the mock is gone.
        fetchMock.post('https://test-url.com/api/v1/event', 200);
        init(givenKey, givenVersion, givenEnvironment, givenBaseUrl);
        try {
            throw new Error('Test error');
        } catch (err: any) {
            await log(err.message, 'test.js', 123, 45, err);
        }
        const callLog = fetchMock.callHistory.lastCall();
        expect((callLog as CallLog).url).toBe('https://test-url.com/api/v1/event');
    });
});
