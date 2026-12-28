import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, unwrap } from "./client";
import { KeptRequest, patientFetch, turnedAway } from "./tooMany";

const DETAIL = "Too many requests at once from this device or connection. Wait a few seconds, then try again.";
const nginxs = () => new Response(JSON.stringify({ detail: DETAIL }), { status: 429, headers: { "Content-Type": "application/json", "X-Horatio-Too-Many": "1", "Retry-After": "1" } });
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** What was sent, with each request's body, and an answer for each in turn (the last again and again). */
let sent: { method: string; body: string }[];
function answers(...given: (() => Response)[]) {
  sent = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    sent.push({ method: request.method, body: await request.text() });
    return given[Math.min(sent.length, given.length) - 1]!();
  });
}

// The client's addresses are relative, which only a page can ask for. It keeps the Request
// there is as it is made, so this comes before it.
vi.hoisted(() => {
  const Real = globalThis.Request;
  globalThis.Request = class extends Real {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
    }
  };
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const makeOne = () => unwrap(api.POST("/api/characters", { body: { splat: "vampire", name: "Wren" } }));

describe("a request nginx turned away as one of too many (#1601)", () => {
  it("is sent again, a change too, with the same body", async () => {
    answers(nginxs, nginxs, () => answer(201, { id: "c1" }));
    const made = makeOne();
    await vi.advanceTimersByTimeAsync(900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await made).toEqual({ id: "c1" });
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((s) => s.body)).size).toBe(1);
    expect(JSON.parse(sent[0]!.body)).toEqual({ splat: "vampire", name: "Wren" });
  });

  it("is sent again with its files, each time under the boundary its form is sent with", async () => {
    const got: string[] = [];
    let tries = 0;
    vi.stubGlobal("fetch", async (request: Request) => {
      const form = await request.formData();
      got.push(`${String(form.get("kind"))} ${await (form.get("file") as File).text()} ${request.headers.get("X-Horatio")}`);
      return ++tries < 3 ? nginxs() : answer(200, {});
    });
    const form = new FormData();
    form.set("kind", "rock");
    form.set("file", new File(["a picture"], "rock.webp"));
    const request = new KeptRequest("http://localhost/api/troupes/t1/portrait", { method: "POST", body: form });
    request.headers.set("X-Horatio", "1");
    const sending = patientFetch(request);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await sending).status).toBe(200);
    expect(got).toEqual(Array(3).fill("rock a picture 1"));
  });

  it("says so plainly once it has been turned away every time", async () => {
    answers(nginxs);
    const failed = makeOne().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(20_000);
    const error = await failed;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).message).toBe(DETAIL);
    expect(sent).toHaveLength(4);
  });

  it("isn't sent again once called off", async () => {
    answers(nginxs);
    const off = new AbortController();
    const failed = api.GET("/api/troupes", { signal: off.signal }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    off.abort();
    expect(((await failed) as Error).name).toBe("AbortError");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(1);
  });
});

describe("any other failure", () => {
  it.each([
    ["the app's own 429", 429],
    ["a refusal", 403],
    ["the app failing", 500],
  ])("is never sent again: %s", async (_what, status) => {
    answers(() => answer(status, { detail: "No." }));
    await expect(makeOne()).rejects.toMatchObject({ status, message: "No." });
    expect(sent).toHaveLength(1);
  });

  it("tells nginx's 429 by its header", () => {
    expect(turnedAway(nginxs())).toBe(true);
    expect(turnedAway(answer(429, {}))).toBe(false);
  });
});
