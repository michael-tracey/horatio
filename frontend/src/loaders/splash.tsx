import type { ReactNode } from "react";
import { LoaderMark } from "./art";
import { couldntLoad } from "./failed";
import type { Motif } from "./motifs";

/**
 * The loading screen: the logo and Horatio's name, with the loading animation
 * under them. index.html shows it before the app starts, with every motif in it
 * and the one last seen here shown (loaders.css, by the screen's data-motif);
 * components/Splash.tsx shows it with the chosen one while the app checks who
 * is signed in, so one hands over to the other. `children` go under it all.
 */
export function SplashScreen({ motif, motifs = motif ? [motif] : [], children }: { motif?: Motif; motifs?: readonly Motif[]; children?: ReactNode }) {
  return (
    <div className="splash" role="status" aria-label="Loading" data-motif={motif}>
      {/* The theme's logo (logos.ts), drawn by the theme's CSS (splashLogoCss), as index.html
          shows this before the app knows the theme. It has no lettering: the name is under it,
          so the picture says nothing more. */}
      <div className="splash-logo" />
      <p className="splash-name">Horatio</p>
      {motifs.map((m) => (
        <LoaderMark key={m} motif={m} size="full" />
      ))}
      <p className="splash-loading">Loading…</p>
      {children}
    </div>
  );
}

/** What index.html's loading screen says if the app's first scripts don't load, hidden until then (failed.ts). */
export function SplashFailed() {
  return (
    <div className="splash-failed" role="alert" hidden>
      <p>{couldntLoad("Horatio")}</p>
      <button type="button">Try again</button>
    </div>
  );
}
