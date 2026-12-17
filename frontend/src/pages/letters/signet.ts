/**
 * A character's signet (#1475): the seal pressed into the wax of its letters. Its initial in
 * one of three ornate styles, and a wax colour. The server fills in the defaults (the first
 * letter of its name, the decorative style, deep red wax).
 */
import type { Signet } from "../../api/types";

export type SignetStyle = Signet["style"];
export type SignetWax = Signet["wax"];

type StyleChoice = { value: SignetStyle; label: string; font: string };
type WaxChoice = {
  value: SignetWax;
  label: string;
  wax: string;
  shine: string;
  shadow: string;
};

const DECORATIVE: StyleChoice = {
  value: "decorative",
  label: "Decorative",
  font: '"Cinzel Decorative", "Cinzel", Georgia, serif',
};
const DEEP_RED: WaxChoice = {
  value: "red",
  label: "Deep red",
  wax: "#8b1a1a",
  shine: "#c0392b",
  shadow: "#4a0b0b",
};

/** The styles, in the order offered: each an open-licence face, drawn as text. */
export const SIGNET_STYLES: StyleChoice[] = [
  DECORATIVE,
  {
    value: "gothic",
    label: "Gothic",
    font: '"UnifrakturMaguntia", "Cinzel", Georgia, serif',
  },
  { value: "roman", label: "Roman", font: '"Cinzel", Georgia, serif' },
];

/** The wax colours: the wax itself, its shine, and the shadow pressed into it. */
export const SIGNET_WAXES: WaxChoice[] = [
  DEEP_RED,
  {
    value: "black",
    label: "Black",
    wax: "#1f1d1f",
    shine: "#4a464a",
    shadow: "#050405",
  },
  {
    value: "green",
    label: "Dark green",
    wax: "#1f4d2b",
    shine: "#2f7a43",
    shadow: "#0c2413",
  },
  {
    value: "navy",
    label: "Navy",
    wax: "#1c2b4f",
    shine: "#33497f",
    shadow: "#0a1124",
  },
  {
    value: "gold",
    label: "Gold",
    wax: "#a07a1c",
    shine: "#d4af37",
    shadow: "#5a420a",
  },
  {
    value: "purple",
    label: "Purple",
    wax: "#4b1f5c",
    shine: "#74358c",
    shadow: "#230c2c",
  },
];

export function styleOf(style: SignetStyle) {
  return SIGNET_STYLES.find((s) => s.value === style) ?? DECORATIVE;
}

export function waxOf(wax: SignetWax) {
  return SIGNET_WAXES.find((w) => w.value === wax) ?? DEEP_RED;
}

/** What a seal shows: its initial (none for a plain seal), its style and its wax. */
export type SealLook = {
  initial: string | null;
  style: SignetStyle;
  wax: SignetWax;
};

/**
 * The seal a letter goes out under. The sender's own signet; or, for #1474, a letter signed
 * with an alias carries the alias's initial in the default style and wax, and an unsigned one a
 * plain seal: what a recipient sees never shows the real character's signet.
 */
export function sealFor(signet: Pick<Signet, "initial" | "style" | "wax">, as?: { alias?: string | null; unsigned?: boolean }): SealLook {
  if (as?.unsigned) return { initial: null, style: DECORATIVE.value, wax: DEEP_RED.value };
  if (as?.alias)
    return {
      initial: firstLetter(as.alias),
      style: DECORATIVE.value,
      wax: DEEP_RED.value,
    };
  return {
    initial: signet.initial ?? null,
    style: signet.style,
    wax: signet.wax,
  };
}

/** A name's first letter, as a capital; null for a name with none. */
export function firstLetter(name: string): string | null {
  const found = [...name].find((ch) => /\p{L}/u.test(ch));
  return found ? found.toUpperCase() : null;
}

let fontsAsked = false;

/**
 * Load the seals' two faces the app doesn't already have (Cinzel Decorative and
 * UnifrakturMaguntia, both under the SIL Open Font License), once, only where a seal shows.
 */
export function loadSignetFonts() {
  if (fontsAsked || typeof document === "undefined") return;
  fontsAsked = true;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://fonts.googleapis.com/css2?family=Cinzel+Decorative:wght@700&family=UnifrakturMaguntia&display=swap";
  link.dataset.signetFonts = "";
  document.head.appendChild(link);
}
