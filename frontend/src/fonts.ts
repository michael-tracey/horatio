/**
 * The app's typefaces (Inter, Cinzel, and Crimson Pro for Jyhad cards), from Google Fonts.
 * index.html asks for their stylesheet without waiting for it (#1760): a page shows in
 * Georgia and the device's own faces, and changes over when the fonts come. What depends
 * on the fonts, printing and the Jyhad card, waits for them here.
 */
export const FONTS_URL =
  "https://fonts.googleapis.com/css2?family=Cinzel:wght@500;700&family=Crimson+Pro:ital,wght@0,400;0,700;1,400&family=Inter:wght@400;500;600&display=swap";

/** How long printing or a card's image waits for fonts that are slow to come. */
const LONGEST_MS = 3000;

/**
 * The script index.html runs in its head. A browser holds up the page for a stylesheet
 * written in it, but not for one a script adds. It marks the link once it has loaded or
 * failed, as nothing on the link itself says so to whoever asks later.
 */
export function fontsOnLoad(): string {
  return `(function(){var l=document.createElement("link");l.rel="stylesheet";l.href=${JSON.stringify(FONTS_URL)};l.setAttribute("data-fonts","");l.onload=l.onerror=function(){l.setAttribute("data-fonts","done")};document.head.appendChild(l)})();`;
}

const waitedFor = () => document.querySelector<HTMLLinkElement>('link[data-fonts=""]');

/** Once the fonts' stylesheet has come, or failed: until then the browser doesn't know of the fonts to load them. */
export function fontStyles(): Promise<void> {
  const link = waitedFor();
  if (!link) return Promise.resolve();
  return new Promise((done) => {
    for (const end of ["load", "error"]) link.addEventListener(end, () => done(), { once: true });
  });
}

/** Loads these faces (as CSS writes a font), once the browser knows of them. One that can't be had is let go. */
export async function loadFaces(faces: readonly string[]): Promise<void> {
  await fontStyles();
  await Promise.all(faces.map((f) => document.fonts?.load(f).catch(() => undefined)));
}

/** `wait`, but no longer than fonts are worth waiting for. */
export function notTooLong(wait: Promise<unknown>): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, LONGEST_MS);
    void wait.finally(() => {
      clearTimeout(timer);
      done();
    });
  });
}

/** Prints the page: at once if its fonts are here, else once they come, or without them if they are slow. */
export async function printPage(): Promise<void> {
  if (waitedFor() || document.fonts?.status === "loading") {
    await notTooLong(fontStyles().then(drawn).then(() => document.fonts?.ready));
    // What is sized to its text, such as a badge, is sized again as the fonts come.
    await drawn();
  }
  window.print();
}

/** Once the page has been drawn again: with new fonts known, it is then that it asks for them. */
const drawn = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
