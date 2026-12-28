import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { useLocation } from "react-router";
import { Button, Loader, Loading } from "./components/ui";
import { ASKED_FOR, couldntLoad, FRESH_INDEX, FRESH_INDEX_MS, TRYING_AGAIN } from "./loaders/failed";
import { page } from "./navigate";

// After a deploy, a tab opened before it asks for page files that no longer
// exist. Reloading fetches the new index.html, which names the new ones. The browser
// gives the same error for a file lost to a bad connection, where reloading helps
// nothing: so the site is asked which it was (#1679).

const FLAG = "horatio-reloaded-for-update";
const WINDOW_MS = 60_000;

/** Reload, once a minute at most. False when it did not (it just did, or the
 *  guard cannot be kept), so a file that is really missing cannot loop. */
export function reloadOnce(storage: Storage | undefined = globalThis.sessionStorage, now = Date.now(), reload = () => page.reload()): boolean {
  try {
    if (!storage) return false;
    const last = Number(storage.getItem(FLAG));
    if (last && now - last < WINDOW_MS) return false;
    storage.setItem(FLAG, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

export function isLoadFailure(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /dynamically imported module|Importing a module script failed|Failed to fetch dynamically|Unable to preload|error loading dynamically/i.test(text);
}

/** The app's own scripts that a page starts with. Their names change with every build. */
function firstScripts(doc: Document): string[] {
  return [...doc.querySelectorAll('script[type="module"][src]')].map((s) => s.getAttribute("src")!).filter((src) => src.startsWith("/assets/"));
}

/** Why a file didn't load: Horatio has been updated since this page was opened; it hasn't, so the file was lost on the way; or the site can't be reached. */
export type Why = "updated" | "same" | "unreachable";

/** Asks for the site's index.html afresh, and compares the script it starts with to the one running. */
export async function whyNotLoaded(running: Document = document): Promise<Why> {
  try {
    const answer = await fetch(`${FRESH_INDEX}${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(FRESH_INDEX_MS) });
    if (!answer.ok) return "unreachable";
    const now = firstScripts(new DOMParser().parseFromString(await answer.text(), "text/html"));
    const was = firstScripts(running);
    return now.length > 0 && !now.some((src) => was.includes(src)) ? "updated" : "same";
  } catch {
    return "unreachable";
  }
}

/** The stylesheets that failed to load: Vite asks for each only once, so trying again has to. */
const failedStyles = new Set<string>();

/** Vite says so when a page's file will not load. */
export function noteFailedStyles(): void {
  window.addEventListener("vite:preloadError", (event) => {
    const failed = /Unable to preload CSS for (\S+)/.exec(event.payload.message)?.[1];
    if (!failed) return;
    failedStyles.add(failed);
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) if (link.href === failed) link.remove();
  });
}

function loadStyles(href: string): Promise<void> {
  return new Promise((done, fail) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => {
      failedStyles.delete(href);
      done();
    };
    link.onerror = () => {
      link.remove();
      fail(new Error(`Unable to preload CSS for ${href}`));
    };
    document.head.append(link);
  });
}

/**
 * Asks for the page's scripts again, the ones the browser has kept costing nothing, before
 * they are tried: Safari remembers that one failed, even through a reload, until it is
 * asked for in some other way. One lost again may not be the page's own: it goes on to try.
 */
async function askAgain(): Promise<void> {
  const files = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(ASKED_FOR)].map((f) => ("src" in f ? f.src : f.href));
  await Promise.allSettled(files.map(async (file) => void (await (await fetch(file)).blob())));
}

/**
 * A page, or with `retry` a part of one, whose files didn't load: why, and a way on. A
 * page reloads by itself after an update, once a minute at most: nothing typed is on it
 * to lose. Nothing else reloads unless asked to. `retry` loads the part where it is, as
 * there may be words not saved beside it.
 */
function LoadFailed({ retry }: { retry?: () => Promise<void> }) {
  const [why, setWhy] = useState<Why | null>(null);
  const [tries, setTries] = useState(0);
  const [trying, setTrying] = useState(false);
  // Gone from the page before an answer comes, the person is on another, perhaps writing: it mustn't reload.
  const here = useRef(true);
  const part = !!retry;

  useEffect(() => {
    here.current = true;
    void whyNotLoaded().then((found) => {
      if (!here.current) return;
      if (found === "updated" && !part) reloadOnce();
      setWhy(found);
    });
    return () => {
      here.current = false;
    };
  }, [part]);

  if (!why) return <Loader />;

  const tryAgain = async () => {
    if (trying) return;
    setTrying(true);
    const found = await whyNotLoaded();
    if (found === "same") await askAgain();
    if (!here.current) return;
    if (!retry && found !== "unreachable") return page.reload();
    if (retry && found !== "updated") {
      try {
        await Promise.all([...failedStyles].map(loadStyles));
        return await retry();
      } catch {
        // Lost on the way again: said below.
      }
    }
    setWhy(found);
    setTries((n) => n + 1);
    setTrying(false);
  };

  const updated = why === "updated";
  // Some browsers remember that a file failed until the page is reloaded (Firefox did until lately).
  const stuck = part && why === "same" && tries > 0;
  const lost = "Anything you haven't saved will be lost.";
  const says = updated
    ? `Horatio has been updated. Reload to continue.${part ? ` ${lost}` : ""}`
    : stuck
      ? `This part of the page still couldn't load. Try again, or reload the page. ${lost}`
      : couldntLoad(part ? "This part of the page" : "This page", tries > 0);
  return (
    <div role="alert" className={part ? "flex flex-col items-center gap-3 px-3 py-4 text-center text-sm" : "flex flex-col items-center gap-4 px-4 py-8 pt-safe-8 text-center"}>
      <p>{trying ? TRYING_AGAIN : says}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {!updated && (
          <Button type="button" variant={part ? "secondary" : "primary"} onClick={() => void tryAgain()}>
            Try again
          </Button>
        )}
        {(updated || stuck) && (
          <Button type="button" variant={part ? "secondary" : "primary"} onClick={() => page.reload()}>
            Reload
          </Button>
        )}
      </div>
    </div>
  );
}

/** A page that failed: its files didn't load, or it broke. */
export function PageFailed({ error }: { error: unknown }) {
  if (isLoadFailure(error)) return <LoadFailed />;
  return (
    <div role="alert" className="py-8 pt-safe-8 text-center">
      <p className="mb-4">Something went wrong on this page.</p>
      <Button onClick={() => page.reload()}>Reload</Button>
    </div>
  );
}

/** Shows `failed` in place of what broke, until `resetKey` changes. */
class Boundary extends Component<{ children: ReactNode; resetKey: unknown; failed: (error: unknown) => ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: undefined };
  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("failed") };
  }
  componentDidUpdate(previous: { resetKey: unknown }) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: undefined });
  }
  render() {
    return this.state.error === undefined ? this.props.children : this.props.failed(this.state.error);
  }
}

/** Round the lazy pages: loading, and a message instead of a blank screen when a page fails. */
export function LazyPages({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Boundary resetKey={pathname} failed={(error) => <PageFailed error={error} />}>
      <Suspense fallback={<Loader />}>{children}</Suspense>
    </Boundary>
  );
}

/**
 * A part of a page that loads when it is first shown, such as a form's editor or a map:
 * `lazy`, with its own `loading`. If its file doesn't load, it says so in its own place
 * and tries again there, so what is typed beside it stays (#1679).
 */
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>, loading: ReactNode = <Loading />): (props: ComponentProps<T>) => ReactNode {
  // A lazy component keeps its failure for good, so the next to show the part gets a new one.
  const ask = () =>
    lazy(() =>
      load().catch((error: unknown) => {
        latest = ask();
        throw error;
      }),
    );
  let latest = ask();
  return function Part(props) {
    const [Loaded, setLoaded] = useState(() => latest);
    const retry = async () => {
      const loaded = await load();
      latest = lazy(() => Promise.resolve(loaded));
      setLoaded(() => latest);
    };
    const failed = (error: unknown) => {
      // What broke once loaded is the page's to say.
      if (!isLoadFailure(error)) throw error;
      return <LoadFailed retry={retry} />;
    };
    return (
      <Boundary resetKey={Loaded} failed={failed}>
        <Suspense fallback={loading}>
          <Loaded {...props} />
        </Suspense>
      </Boundary>
    );
  };
}
