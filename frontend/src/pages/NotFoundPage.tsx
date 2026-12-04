import type { CSSProperties } from "react";
import { Link } from "react-router";
import { PageTitle } from "../components/ui";
import { useMe } from "../hooks";

const link = "text-gold underline hover:text-parchment";

/**
 * The drawing (#926): a stick figure in Hamlet's pose, public/alas.png. The file
 * is only its ink, on nothing, so it is drawn as a mask over the page's own
 * parchment: light lines on the dark page in every theme, never a white box.
 */
const drawing: CSSProperties = {
  maskImage: "url(/alas.png)",
  maskSize: "contain",
  maskRepeat: "no-repeat",
  maskPosition: "center",
  WebkitMaskImage: "url(/alas.png)",
  WebkitMaskSize: "contain",
  WebkitMaskRepeat: "no-repeat",
  WebkitMaskPosition: "center",
};

/**
 * An address that leads nowhere (#907): says so, and offers the ways on. Signed
 * in, the person's characters and troupes; signed out, signing in. Help either way.
 * Above the ways on, Hamlet's line to Yorick, changed for a page (#926). It doesn't
 * move, so reduce motion needs nothing.
 */
export function NotFoundPage() {
  const signedIn = !!useMe().data;
  return (
    <>
      <PageTitle>Nothing here</PageTitle>
      <p className="text-mist">There is no page at this address: the link may be wrong, or the page may have gone.</p>
      <figure className="mt-6">
        <div
          role="img"
          aria-label="A stick figure with one foot on a box, declaiming to a skull held up in one hand"
          className="aspect-square w-36 bg-parchment forced-color-adjust-none sm:w-48"
          style={drawing}
        />
        <figcaption className="mt-3 font-display text-lg text-parchment">Alas, poor page! I knew it, Horatio.</figcaption>
      </figure>
      <nav aria-label="Ways on" className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
        {signedIn ? (
          <>
            <Link to="/characters" className={link}>
              Characters
            </Link>
            <Link to="/troupes" className={link}>
              Troupes
            </Link>
          </>
        ) : (
          <Link to="/sign-in" className={link}>
            Sign in
          </Link>
        )}
        <Link to="/help" className={link}>
          Help
        </Link>
      </nav>
    </>
  );
}
