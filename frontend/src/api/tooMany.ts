/**
 * nginx turns away a request over its limit on how many one person may send in a short
 * time (#1601, deploy/README.md "Limits on requests"), with a 429 marked by this header.
 * Such a request never reached the app, so nothing was done with it, and sending it again
 * is safe whatever it was: a change too. The app's own 429s (too many sign-ins, say)
 * don't carry the header, and are never sent again.
 */
const TURNED_AWAY = "X-Horatio-Too-Many";

/** How long to wait before each try, in ms. They fit well inside a person's patience, and what is turned away fits again within seconds. */
const WAITS = [1000, 2000, 4000];

export function turnedAway(response: Response): boolean {
  return response.status === 429 && response.headers.has(TURNED_AWAY);
}

/** Waits `ms`, or fails as a fetch does once the request is called off. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    if (signal.aborted) return fail(signal.reason);
    const off = () => {
      clearTimeout(timer);
      fail(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", off);
      done();
    }, ms);
    signal.addEventListener("abort", off, { once: true });
  });
}

/** `fetch`, but a request nginx turned away is sent again a few times before its 429 is given. */
export async function patientFetch(request: Request): Promise<Response> {
  let next = request;
  for (const ms of WAITS) {
    // A request's body can be sent only once, so a copy is kept for the next try.
    const again = next.clone();
    const response = await fetch(next);
    if (!turnedAway(response)) return response;
    // Spread out, so that everything turned away together doesn't come back together.
    await wait(ms * (1 + Math.random() / 2), request.signal);
    next = again;
  }
  return fetch(next);
}
