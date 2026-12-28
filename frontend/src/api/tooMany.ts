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

const bodies = new WeakMap<Request, BodyInit>();

/**
 * The client's requests, whose bodies are kept so that they can be made again: a body can be
 * sent only once. Not a `clone()` of each request before it goes, which has the browser send
 * every body as a stream, hidden from its developer tools and the e2e tests.
 */
export class KeptRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, init);
    if (init?.body != null) bodies.set(this, init.body);
  }
}

/** The same request, to send once more. */
function madeAgain(request: Request): Request {
  const body = bodies.get(request);
  if (body === undefined) return request;
  const headers = new Headers(request.headers);
  // A form's names the boundary between its parts, which is new each time it is sent.
  if (body instanceof FormData) headers.delete("Content-Type");
  return new Request(request, { body, headers });
}

/** `fetch`, but a request nginx turned away is sent again a few times before its 429 is given. */
export async function patientFetch(request: Request): Promise<Response> {
  let response = await fetch(request);
  for (const ms of WAITS) {
    if (!turnedAway(response)) break;
    // Spread out, so that everything turned away together doesn't come back together.
    await wait(ms * (1 + Math.random() / 2), request.signal);
    response = await fetch(madeAgain(request));
  }
  return response;
}
