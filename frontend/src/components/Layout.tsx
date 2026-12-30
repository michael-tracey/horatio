import { useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { useMe } from "../hooks";
import { useWriter } from "../pages/blog/writer";
import { useAppearance } from "../loaders/useMotif";
import { useNext, withNext } from "../next";
import { OfflineEntry } from "../offline/KeptEntry";
import { OfflineStrip, useSendWaiting, useSignOut } from "../offline/Offline";
import { HomeLink } from "./Logo";
import { NotificationBell } from "./NotificationBell";
import { PasskeyOffer } from "./PasskeyOffer";
import { SiteSearch } from "./SiteSearch";
import { Splash } from "./Splash";
import { ErrorText } from "./ui";
import { usePageWidth, WidePages } from "./widePage";

export function Layout() {
  const me = useMe();
  // Asked at once, beside who is signed in, for the loading animation (#568).
  useAppearance();
  // Signing out clears what is kept on this device for the person (#502).
  const signOut = useSignOut();
  // Taps still waiting on this device go, or it says they can't (#1747).
  const lostTaps = useSendWaiting();
  // Table pages ask to be wider (#913); the header and footer follow, to stay aligned.
  const page = usePageWidth();

  const link = ({ isActive }: { isActive: boolean }) =>
    isActive ? "text-parchment" : "text-mist hover:text-parchment";

  // Until we know who is signed in, carry on the loading screen from index.html;
  // offline, with nothing kept here, there is no knowing: the characters kept here, if
  // a list of them is (#1462), or that the page needs a connection.
  if (me.isPending && me.fetchStatus === "paused")
    return (
      <main className="mx-auto max-w-5xl px-4 py-6 pt-safe-6">
        <OfflineEntry />
      </main>
    );
  if (me.isPending) return <Splash />;

  return (
    <div className="min-h-screen">
      {/* Its ground goes on under an installed iPhone app's status bar (#1535). */}
      <header className="relative z-20 border-b border-ash bg-dusk/80 pt-safe backdrop-blur">
        <div className={`mx-auto flex ${page.width} items-center justify-between gap-3 px-4 py-3`}>
          <HomeLink className="flex items-center font-display text-xl tracking-wider text-parchment lg:shrink-0" />
          {/* Signed out: the manual, which is for anyone, and the ways in (#907). */}
          {!me.data && <SignedOutLinks link={link} />}
          {/* Until they set up two-step sign-in, only a way out (#1057), and their bell, which
              may say why: their troupe asking it of its staff (#1111). */}
          {me.data?.two_step_needed && (
            <div className="flex items-center gap-1 sm:gap-4">
              <NotificationBell beforeSetup />
              <button className="text-sm text-mist hover:text-parchment" onClick={signOut.signOut}>
                Sign out
              </button>
            </div>
          )}
          {me.data && !me.data.two_step_needed && (
            <div className="flex min-w-0 items-center gap-1 lg:gap-4">
              {/* Search everything (#1046), on every screen, before the bar's links. */}
              <SiteSearch />
              {/* The whole bar from lg up; below it, the bell and a menu, so the bar stays one line (#746).
                  Where even that is too wide, as with Large text at 1024px, the name gives way (#1190),
                  and a custodian's "(custodian)" leaves it room (#1198). */}
              <nav aria-label="Main" className="hidden min-w-0 items-center gap-x-4 text-sm whitespace-nowrap lg:flex">
                <SiteLinks isCustodian={me.data.is_custodian} link={link} />
                <NotificationBell />
                <AccountLink name={me.data.display_name} isCustodian={me.data.is_custodian} className={(state) => `inline-flex min-w-0 items-center gap-1.5 ${link(state)}`} short />
                <button className="text-mist hover:text-parchment" onClick={signOut.signOut}>
                  Sign out
                </button>
              </nav>
              <div className="flex items-center gap-1 lg:hidden">
                <NotificationBell />
                <SiteMenu name={me.data.display_name} isCustodian={me.data.is_custodian} onSignOut={signOut.signOut} />
              </div>
            </div>
          )}
        </div>
        {signOut.error !== null && (
          <div className={`mx-auto ${page.width} px-4 pb-3`}>
            <ErrorText error={signOut.error} />
          </div>
        )}
      </header>
      <OfflineStrip />
      {signOut.dialog}
      {lostTaps}
      <main className={`mx-auto ${page.width} px-4 py-6 sm:py-8`}>
        {/* After a password sign-in, once on each device (#1193). */}
        <PasskeyOffer />
        <WidePages ask={page.ask}>
          <Outlet />
        </WidePages>
      </main>
      <SiteFooter width={page.width} signedIn={!!me.data} />
    </div>
  );
}

/**
 * The Dark Pack Agreement's notices, on every page (in full on About), About and the
 * blog (#1162; signed in too, #1181). Signed out, on a narrow phone, Help, which is
 * then not in the header.
 */
export function SiteFooter({ width, signedIn }: { width: string; signedIn: boolean }) {
  return (
    <footer className={`mx-auto ${width} px-4 pt-2 pb-8 text-center text-xs text-mist`}>
      Unofficial fan-made material under Paradox Interactive's Dark Pack Agreement. Portions © Paradox Interactive AB, used with permission. ·{" "}
      <Link to="/about" className="underline hover:text-parchment">
        About Horatio
      </Link>{" "}
      ·{" "}
      <Link to="/blog" className="underline hover:text-parchment">
        Blog
      </Link>
      {!signedIn && (
        <span className="min-[26rem]:hidden">
          {" "}
          ·{" "}
          <Link to="/help" className="underline hover:text-parchment">
            Help
          </Link>
        </span>
      )}
    </footer>
  );
}

type LinkClass = (state: { isActive: boolean }) => string;

/** The sign-in pages, whose own `?next=` the header passes on. */
const SIGN_IN_PAGES = /^\/(sign-in|sign-up|forgot-password)(\/|$)/;
/** Links from an email that are spent once used: nowhere to come back to. */
const SPENT_LINKS = /^\/(reset-password|confirm-email|unsubscribe)\//;

/**
 * Help, Sign in and a primary Create account, for someone signed out (#907). Both
 * ways in come back to this page afterwards, as the sign-in page does for a page
 * that needs it; from the sign-in pages, to where those were going.
 */
function SignedOutLinks({ link }: { link: LinkClass }) {
  const { pathname, search, hash } = useLocation();
  const passedOn = useNext();
  const next = SIGN_IN_PAGES.test(pathname) ? passedOn : SPENT_LINKS.test(pathname) || pathname === "/" ? null : pathname + search + hash;
  // One red button a screen (#920): it steps back where the page has its own, the
  // sign-in pages', a troupe's public page's and the landing page's (#1164).
  const ownPrimary = SIGN_IN_PAGES.test(pathname) || pathname.startsWith("/t/") || pathname === "/";
  return (
    <nav aria-label="Main" className="flex items-center gap-3 text-sm whitespace-nowrap sm:gap-4">
      {/* Too narrow for all three, the footer has Help instead. */}
      <NavLink to="/help" className={(state) => `hidden min-[26rem]:inline ${link(state)}`}>
        Help
      </NavLink>
      <NavLink to={withNext("/sign-in", next)} className={link}>
        Sign in
      </NavLink>
      <Link
        to={withNext("/sign-up", next)}
        className={`inline-flex min-h-9 items-center rounded-md px-3 font-medium text-parchment ${ownPrimary ? "border border-ash bg-dusk hover:border-mist" : "bg-blood hover:bg-blood-bright"}`}
      >
        {/* On the narrowest phones, under 22rem, the short word, so the bar fits (#1297). */}
        <span className="min-[22rem]:hidden">Sign up</span>
        <span className="hidden min-[22rem]:inline">Create account</span>
      </Link>
    </nav>
  );
}

/** The places every signed-in person can go, then Custodian for the custodian. */
function SiteLinks({ isCustodian, link, onPick, blog = false }: { isCustodian: boolean; link: LinkClass; onPick?: () => void; blog?: boolean }) {
  return (
    <>
      <NavLink to="/characters" className={link} onClick={onPick}>
        Characters
      </NavLink>
      <NavLink to="/troupes" className={link} onClick={onPick}>
        Troupes
      </NavLink>
      {/* The book's rules: named apart from a troupe's own Rules and House rules (#778). */}
      <NavLink to="/rules" className={link} onClick={onPick}>
        Rulebook
      </NavLink>
      <NavLink to="/help" className={link} onClick={onPick}>
        Help
      </NavLink>
      {/* In the menu only: the bar is full at its narrowest (#1181), so there the footer has it. */}
      {blog && (
        <NavLink to="/blog" className={link} onClick={onPick}>
          Blog
        </NavLink>
      )}
      {isCustodian && (
        <NavLink to="/custodian" className={link} onClick={onPick}>
          Custodian
        </NavLink>
      )}
    </>
  );
}

/**
 * The person's own name, which opens their account; "(custodian)" after it for the custodian.
 * `short` cuts a long name short, and shorter still where the bar has no room for it (#1190),
 * to keep the bar to one line; its tooltip has it whole.
 */
function AccountLink({ name, isCustodian, className, short = false, onPick }: { name: string; isCustodian: boolean; className: LinkClass; short?: boolean; onPick?: () => void }) {
  const label = isCustodian ? " (custodian)" : "";
  return (
    <NavLink to="/account" className={className} onClick={onPick} title={short ? name + label : undefined}>
      <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" strokeLinecap="round" />
      </svg>
      <span className="sr-only">Your account: </span>
      {short ? (
        // One line, clipped. Where the name would get less than 10ch beside "(custodian)", the
        // label wraps onto a second line, out of sight, and the name has its room (#1198). The
        // label stays in the link's name and tooltip. Pure CSS, so it follows Large text.
        <span className="flex h-lh min-w-0 flex-wrap content-start gap-x-1.5 overflow-hidden">
          <span className="flex max-w-max min-w-0 grow basis-[10ch]">
            <span className="min-w-0 max-w-48 truncate">{name}</span>
          </span>
          {isCustodian && <span>{label}</span>}
        </span>
      ) : (
        <>
          <span className="min-w-0 break-words">{name}</span>
          {isCustodian && <span className="shrink-0">{label}</span>}
        </>
      )}
    </NavLink>
  );
}

/**
 * Below lg, the bar's links behind a menu button (#746): it opens over the page under
 * the bar, one link to a line. Choosing a link, Escape, a press outside it or moving
 * to another page closes it; it takes focus as it opens and gives it back to the
 * button when Escape closes it.
 */
export function SiteMenu({ name, isCustodian, onSignOut }: { name: string; isCustodian: boolean; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const writer = useWriter(open);

  // Moving to another page closes it, however the move came about.
  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open]);

  const item = ({ isActive }: { isActive: boolean }) =>
    `px-4 py-3 text-base ${isActive ? "bg-ash/40 text-parchment" : "text-mist hover:bg-ash/40 hover:text-parchment"}`;
  const close = () => setOpen(false);

  return (
    <>
      <button
        ref={button}
        aria-label="Menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="grid h-9 w-9 place-items-center rounded-full text-mist hover:bg-ash/60 hover:text-parchment print:hidden"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
        </svg>
      </button>
      {open && (
        <div ref={panel} id={id} className="absolute inset-x-0 top-full z-30 border-b border-ash bg-dusk shadow-xl print:hidden">
          <nav aria-label="Main" className="mx-auto flex max-w-5xl flex-col divide-y divide-ash/60 py-1">
            <SiteLinks isCustodian={isCustodian} link={(state) => `block ${item(state)}`} onPick={close} blog />
            <AccountLink name={name} isCustodian={isCustodian} className={(state) => `flex items-center gap-2 ${item(state)}`} onPick={close} />
            {/* For staff and the custodian (#1157); asked only once the menu is open. */}
            {writer.data?.can_write && (
              <NavLink to="/blog/write" className={(state) => `block ${item(state)}`} onClick={close}>
                Write for the blog
              </NavLink>
            )}
            <button
              className="block px-4 py-3 text-left text-base text-mist hover:bg-ash/40 hover:text-parchment"
              onClick={() => {
                close();
                onSignOut();
              }}
            >
              Sign out
            </button>
          </nav>
        </div>
      )}
    </>
  );
}
