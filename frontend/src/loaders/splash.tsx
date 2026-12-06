import { LoaderMark } from "./art";
import type { Motif } from "./motifs";

/**
 * The loading screen: the logo and Horatio's name, with the loading animation
 * under them. index.html shows it before the app starts, with every motif in it
 * and the one last seen here shown (loaders.css, by the screen's data-motif);
 * components/Splash.tsx shows it with the chosen one while the app checks who
 * is signed in, so one hands over to the other.
 */
export function SplashScreen({ motif, motifs = motif ? [motif] : [] }: { motif?: Motif; motifs?: readonly Motif[] }) {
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
      <p>Loading…</p>
    </div>
  );
}
