/** What the server said: its status, and how long it asked us to wait, if it did. */
export type Answer = { status: number; retryAfterSeconds?: number };

const TIMEOUT_MS = 10 * 1000;

/**
 * POST one event. Resolves with the status for any answer at all and rejects
 * only when there was none (unreachable, or no answer within ten seconds). The
 * body of the answer is not read.
 */
export async function post(url: string, body: unknown): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  // A request still waiting for its answer must not be what keeps a finished
  // program open.
  (timer as { unref?: () => void }).unref?.();
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const retryAfter = Number(response.headers?.get?.("retry-after"));
    return {
      status: response.status,
      retryAfterSeconds:
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}
