/** Where Horatio's source is, as the About page links it. */
export const SOURCE = "https://github.com/michael-tracey/horatio";

const SKULL = ["   _____", "  /     \\", " | () () |", "  \\  ^  /", "   |||||"].join("\n");

// Dark's colours, fixed rather than the theme's: the console has a light or a dark
// background of its own, so the words bring the night with them and read on either.
const NIGHT = "#141016";
const BLOOD = `color: #e96278; background: ${NIGHT}; font-family: monospace; font-weight: bold; line-height: 1.1;`;
const PARCHMENT = `color: #ede4d3; background: ${NIGHT}; font-family: Georgia, serif; padding: 2px 4px;`;

/** Kept on the window, not in this module, so a hot reload that runs it again does not print again. */
const PRINTED = Symbol.for("horatio.consoleSkull");

type Options = {
  log?: (...data: unknown[]) => void;
  mode?: string;
  /** True when a browser is driven by a test (Playwright sets navigator.webdriver). */
  automated?: boolean;
  seen?: Record<symbol, unknown>;
};

/**
 * An Easter egg (#929): once, as the app starts, a skull in the browser's console and
 * where the source is. Never under vitest or a driven browser. main.tsx calls it, outside
 * React, so StrictMode's second mount cannot print it twice. True when it printed.
 */
export function greetInConsole({
  log = (...data) => console.log(...data),
  mode = import.meta.env.MODE,
  automated = globalThis.navigator?.webdriver === true,
  seen = globalThis as unknown as Record<symbol, unknown>,
}: Options = {}): boolean {
  if (mode === "test" || automated || seen[PRINTED]) return false;
  seen[PRINTED] = true;
  log(`%c${SKULL}\n%cCurious, childe? The source is AGPL.\n${SOURCE}`, BLOOD, PARCHMENT);
  return true;
}
