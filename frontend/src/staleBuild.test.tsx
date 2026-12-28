import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lazy, type ReactNode } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "./navigate";
import { isLoadFailure, LazyPages, lazyPart, noteFailedStyles, reloadOnce, whyNotLoaded } from "./staleBuild";

function memory(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 };
}

describe("reloadOnce", () => {
  it("reloads the first time and not again within a minute", () => {
    const reload = vi.fn();
    const s = memory();
    expect(reloadOnce(s, 1000, reload)).toBe(true);
    expect(reloadOnce(s, 5000, reload)).toBe(false);
    expect(reloadOnce(s, 70_000, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
  it("does not reload when the guard cannot be kept", () => {
    const reload = vi.fn();
    const broken = { ...memory(), setItem: () => { throw new Error("full"); } } as Storage;
    expect(reloadOnce(broken, 1, reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

it("knows a failed page load", () => {
  expect(isLoadFailure(new TypeError("error loading dynamically imported module: /assets/A.js"))).toBe(true);
  expect(isLoadFailure(new TypeError("Importing a module script failed."))).toBe(true);
  expect(isLoadFailure(new Error("x is undefined"))).toBe(false);
});

/** An index.html whose build starts with `script`. */
const index = (script: string) => `<!doctype html><head><script>1</script><script type="module" crossorigin src="/assets/${script}.js"></script></head><div id="root"></div>`;
const lost = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: http://localhost/assets/A.js"));

/** The site's answer when it is asked for index.html afresh. */
let site: () => Promise<Response>;
const asked: { url: string; cache?: RequestCache }[] = [];
const reload = vi.spyOn(page, "reload");

beforeEach(() => {
  document.head.innerHTML = '<script type="module" src="/assets/index-old.js"></script>';
  site = async () => new Response(index("index-old"));
  asked.length = 0;
  reload.mockReset();
  sessionStorage.clear();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push({ url, cache: init?.cache });
    return site();
  });
  // React says what it caught.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
});

describe("why a file didn't load (#1679)", () => {
  it("is an update when the site's index.html names another first script", async () => {
    site = async () => new Response(index("index-new"));
    expect(await whyNotLoaded()).toBe("updated");
    // Past the browser's cache and, by the address, the service worker's.
    expect(asked).toEqual([{ url: expect.stringMatching(/^\/index\.html\?fresh=\d+$/), cache: "no-store" }]);
  });
  it("isn't while it names the one running", async () => {
    expect(await whyNotLoaded()).toBe("same");
  });
  it("isn't when something else answers, such as a café's sign-in page", async () => {
    site = async () => new Response('<script type="module" src="/wifi.js"></script>');
    expect(await whyNotLoaded()).toBe("same");
  });
  it("is the connection when the site doesn't answer, or is down", async () => {
    site = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(await whyNotLoaded()).toBe("unreachable");
    site = async () => new Response("Bad Gateway", { status: 502 });
    expect(await whyNotLoaded()).toBe("unreachable");
  });
});

const show = (children: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

describe("a page whose file doesn't load", () => {
  it("says it couldn't load, and doesn't reload by itself, when Horatio is as it was (#1679)", async () => {
    const Page = lazy(lost);
    show(<LazyPages><Page /></LazyPages>);
    expect((await screen.findByRole("alert")).textContent).toContain("This page couldn't load. Check your connection, then try again.");
    expect(reload).not.toHaveBeenCalled();
  });

  it("tries again once the site answers, and says so while it doesn't", async () => {
    site = () => Promise.reject(new TypeError("Failed to fetch"));
    const Page = lazy(lost);
    show(<LazyPages><Page /></LazyPages>);
    await screen.findByRole("alert");
    await press("Try again");
    expect((await screen.findByText(/still/)).textContent).toBe("This page still couldn't load. Check your connection, then try again.");
    expect(reload).not.toHaveBeenCalled();
    site = async () => new Response(index("index-old"));
    await press("Try again");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads once after an update, then says so", async () => {
    site = async () => new Response(index("index-new"));
    const Page = lazy(lost);
    show(<LazyPages><Page /></LazyPages>);
    expect((await screen.findByRole("alert")).textContent).toContain("Horatio has been updated. Reload to continue.");
    expect(reload).toHaveBeenCalledTimes(1);
    cleanup();
    show(<LazyPages><Page /></LazyPages>);
    await screen.findByRole("button", { name: "Reload" });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("doesn't reload the page the person has gone on to meanwhile", async () => {
    let answer = (_: Response) => {};
    site = () => new Promise((done) => (answer = done));
    const Page = lazy(lost);
    show(
      <>
        <Link to="/letters">Letters</Link>
        <LazyPages>
          <Routes>
            <Route path="/" element={<Page />} />
            <Route path="/letters" element={<input aria-label="Subject" />} />
          </Routes>
        </LazyPages>
      </>,
    );
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Letters" }));
    await screen.findByLabelText("Subject");
    await act(async () => answer(new Response(index("index-new"))));
    expect(reload).not.toHaveBeenCalled();
  });

  it("nor if they go on while it tries again", async () => {
    const Page = lazy(lost);
    show(
      <>
        <Link to="/letters">Letters</Link>
        <LazyPages>
          <Routes>
            <Route path="/" element={<Page />} />
            <Route path="/letters" element={<input aria-label="Subject" />} />
          </Routes>
        </LazyPages>
      </>,
    );
    await screen.findByRole("alert");
    let answer = (_: Response) => {};
    site = () => new Promise((done) => (answer = done));
    await press("Try again");
    fireEvent.click(screen.getByRole("link", { name: "Letters" }));
    await screen.findByLabelText("Subject");
    await act(async () => answer(new Response(index("index-new"))));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("a part of a page whose file doesn't load (#1679)", () => {
  const Editor = ({ label }: { label: string }) => <textarea aria-label={label} />;
  /** The part beside a box with words typed in it. */
  async function beside(load: () => Promise<{ default: typeof Editor }>) {
    const Part = lazyPart(load);
    show(<LazyPages><input aria-label="Title" /><Part label="Article" /></LazyPages>);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Elysium" } });
    return screen.findByRole("alert");
  }
  const title = () => (screen.getByLabelText("Title") as HTMLInputElement).value;

  it("says so in its place, and Try again loads it there", async () => {
    let failing = true;
    const alert = await beside(() => (failing ? lost() : Promise.resolve({ default: Editor })));
    expect(alert.textContent).toContain("This part of the page couldn't load. Check your connection, then try again.");
    // A file lost again that is something else's doesn't stop it.
    document.head.insertAdjacentHTML("beforeend", '<link rel="modulepreload" href="/assets/theirs.js">');
    const answers = site;
    site = () => (asked.at(-1)!.url.includes("theirs") ? Promise.reject(new TypeError("Failed to fetch")) : answers());
    await press("Try again");
    // The site answers, so it may be the browser that remembers: reloading is offered, with what it costs.
    expect(alert.textContent).toContain("This part of the page still couldn't load. Try again, or reload the page. Anything you haven't saved will be lost.");
    failing = false;
    await press("Try again");
    expect(await screen.findByLabelText("Article")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(title()).toBe("Elysium");
    expect(reload).not.toHaveBeenCalled();
  });

  it("never reloads by itself, even after an update: it says what a reload would lose", async () => {
    site = async () => new Response(index("index-new"));
    const alert = await beside(lost);
    expect(alert.textContent).toContain("Horatio has been updated. Reload to continue. Anything you haven't saved will be lost.");
    expect(title()).toBe("Elysium");
    expect(reload).not.toHaveBeenCalled();
    await press("Reload");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("asks again the next time it is shown", async () => {
    let failing = true;
    const Part = lazyPart(() => (failing ? lost() : Promise.resolve({ default: Editor })));
    show(<LazyPages><Part label="Article" /></LazyPages>);
    await screen.findByRole("alert");
    cleanup();
    failing = false;
    show(<LazyPages><Part label="Article" /></LazyPages>);
    expect(await screen.findByLabelText("Article")).toBeTruthy();
  });

  it("leaves a fault of its own, once loaded, to the page", async () => {
    const Broken = (_: { label: string }): ReactNode => {
      throw new Error("x is undefined");
    };
    const Part = lazyPart(async () => ({ default: Broken }));
    show(<LazyPages><Part label="Article" /></LazyPages>);
    expect((await screen.findByRole("alert")).textContent).toContain("Something went wrong on this page.");
  });
});

it("asks again for a part's styles that failed, as Vite won't, and for the page's scripts, whose failure Safari remembers (#1679)", async () => {
  noteFailedStyles();
  const styles = new URL("/assets/Editor-1.css", location.href).href;
  document.head.insertAdjacentHTML("beforeend", `<link rel="modulepreload" href="/assets/Editor-1.js"><link rel="stylesheet" href="${styles}">`);
  const links = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  let failing = true;
  const error = new Error(`Unable to preload CSS for ${styles}`);
  const Part = lazyPart(async () => {
    if (!failing) return { default: () => <p>The editor</p> };
    window.dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: error }));
    throw error;
  });
  show(<Part />);
  await screen.findByRole("alert");
  expect(links()).toHaveLength(0);
  asked.length = 0;
  failing = false;
  await press("Try again");
  await vi.waitFor(() => expect(links()).toHaveLength(1));
  expect(asked.slice(1).map((a) => new URL(a.url, location.href).pathname)).toEqual(["/assets/index-old.js", "/assets/Editor-1.js"]);
  expect(screen.queryByText("The editor")).toBeNull();
  await act(async () => void fireEvent.load(links()[0]!));
  expect(await screen.findByText("The editor")).toBeTruthy();
});
