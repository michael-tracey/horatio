import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import type { TroupeOut } from "../../api/types";
import { Icon } from "../../components/Icon";
import { SideBySideFrom } from "../../components/SidePanel";
import { CountBubble, cx, type Tab } from "../../components/ui";
import { useWidePage } from "../../components/widePage";
import { openTab, tabOpens, useTitle } from "../../title";
import type { abilities } from "./roles";
import { TroupeFind } from "./TroupeFind";
import { shortcuts, type TabGroup, type TroupeTab } from "./troupeTabs";

/**
 * The troupe's pages for its staff (#1517), and for the custodian reading it: from 768 px
 * up a sidebar with every group of tabs at once; on a phone a top bar, a bottom bar of
 * shortcuts and a full-screen menu. Players keep `GroupedTabs`.
 */

/** Where a phone's top bar goes back to, in place of its menu button. */
export type TroupeBack = { to: string; label: string };

const SetBack = createContext<(back: TroupeBack | null) => void>(() => {});

/**
 * For a page that is a level below a list of its own on a phone, as a Setup section is below
 * Setup's list of sections (#1515): the top bar's menu button becomes a back arrow to `back`
 * while the page is shown. Null leaves the menu button.
 */
export function useTroupeBack(back: TroupeBack | null) {
  const set = useContext(SetBack);
  const to = back?.to;
  const label = back?.label;
  useEffect(() => {
    set(to && label ? { to, label } : null);
    return () => set(null);
  }, [set, to, label]);
}

/** Every link of the groups, nested ones too, for finding the one open. */
function everyTab(groups: TabGroup[]): TroupeTab[] {
  return groups.flatMap((g) => g.tabs.flatMap((t) => [t, ...(t.children ?? [])]));
}

/**
 * The staff's frame around a troupe's page: `heading` (the troupe's name, as before) above
 * the page, the sidebar beside them from md up, and the phone's bars below md. The open tab
 * names the browser's tab after the heading, as `GroupedTabs` does.
 */
export function StaffTroupeFrame({
  troupe,
  can,
  role,
  groups,
  recent,
  heading,
  children,
}: {
  troupe: TroupeOut;
  can: ReturnType<typeof abilities>;
  /** Who they are here, under the troupe's name: their role, or the custodian. */
  role: string;
  groups: TabGroup[];
  recent: Tab[];
  heading: ReactNode;
  children: ReactNode;
}) {
  // Room for the sidebar beside the page from lg up.
  useWidePage();
  const { pathname } = useLocation();
  const shown = groups.filter((g) => g.tabs.length > 0);
  const open = openTab(everyTab(shown), pathname);
  const [back, setBack] = useState<TroupeBack | null>(null);
  const [menu, setMenu] = useState(false);
  const titleAt = useRef<HTMLSpanElement>(null);
  useTitle(open?.label.replace(/ ↗$/, ""), titleAt);
  // The page's foot clear of the bottom bar on a phone.
  useEffect(() => {
    document.documentElement.classList.add("troupe-bottom-bar");
    return () => document.documentElement.classList.remove("troupe-bottom-bar");
  }, []);

  return (
    <SetBack value={setBack}>
      {/* A list and its side panel (the boon ledger's) sit side by side only from xl, beside the sidebar. */}
      <SideBySideFrom value="(min-width: 80rem)">
        <div className="md:flex md:items-start md:gap-6 lg:gap-8">
          <TroupeSidebar troupe={troupe} can={can} role={role} groups={shown} pathname={pathname} />
          <div className="min-w-0 flex-1">
            <TroupeTopBar troupe={troupe} can={can} groups={shown} page={open?.label} back={back} menuOpen={menu} onMenu={() => setMenu(true)} />
            {heading}
            <span ref={titleAt} hidden />
            {children}
          </div>
        </div>
        <TroupeBottomBar troupe={troupe} can={can} groups={shown} pathname={pathname} menuOpen={menu} onMenu={() => setMenu(true)} />
      </SideBySideFrom>
      <TroupeMenu troupe={troupe} role={role} groups={shown} recent={recent} pathname={pathname} open={menu} onClose={() => setMenu(false)} />
    </SetBack>
  );
}

/** A group's heading, small and spaced, over its links. */
const HEADING = "px-2.5 pb-1 text-[11px] font-semibold tracking-widest text-mist uppercase";

/** A link of the sidebar or the menu: its icon, its name and its count. */
function NavRow({ tab, open, big, onChoose }: { tab: TroupeTab; open: boolean; big?: boolean; onChoose?: () => void }) {
  return (
    <Link
      to={tab.to}
      title={tab.about}
      aria-label={tab.ariaLabel}
      aria-current={open ? "page" : undefined}
      onClick={onChoose}
      className={cx(
        "flex items-center gap-3 rounded-md px-2.5",
        big ? "min-h-12 text-base" : "min-h-9 text-sm pointer-coarse:min-h-11",
        open ? "bg-ash font-semibold text-parchment" : "text-parchment/80 hover:bg-ash/50 hover:text-parchment",
      )}
    >
      <Icon name={tab.icon} className={open ? "text-gold" : "text-mist"} />
      <span className="min-w-0 flex-1 wrap-anywhere">{tab.label}</span>
      {tab.count !== undefined && <CountBubble count={tab.count} label={tab.countLabel ?? "waiting"} />}
    </Link>
  );
}

/** The groups, each a list under its heading; the sidebar nests a link's own links under it while it is open. */
function NavGroups({ groups, pathname, big, nested, onChoose }: { groups: TabGroup[]; pathname: string; big?: boolean; nested?: boolean; onChoose?: () => void }) {
  const id = useId();
  const open = openTab(everyTab(groups), pathname);
  return (
    <div className={cx("flex flex-col", big ? "gap-5" : "gap-4")}>
      {groups.map((g, i) => (
        <div key={g.label}>
          <p id={`${id}-${i}`} className={HEADING}>
            {g.label}
          </p>
          <ul aria-labelledby={`${id}-${i}`} className="flex flex-col gap-px">
            {g.tabs.map((tab) => {
              const within = (tab.children ?? []).some((c) => tabOpens(c, pathname));
              return (
                <li key={tab.to}>
                  <NavRow tab={tab} open={tab === open || (within && !nested)} big={big} onChoose={onChoose} />
                  {nested && tab.children && (tab === open || within) && (
                    <ul aria-label={tab.label} className="mt-px flex flex-col gap-px">
                      {tab.children.map((child) => (
                        <li key={child.to}>
                          <Link
                            to={child.to}
                            title={child.about}
                            aria-current={child === open ? "page" : undefined}
                            className={cx(
                              "flex min-h-8 items-center gap-2 rounded-md py-1 pr-2.5 pl-10.5 text-[13px] pointer-coarse:min-h-11",
                              child === open ? "bg-ash font-semibold text-parchment" : "text-mist hover:text-parchment",
                            )}
                          >
                            <span className="min-w-0 flex-1 wrap-anywhere">{child.label}</span>
                            {child.count !== undefined && <CountBubble count={child.count} label={child.countLabel ?? "waiting"} />}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * The sidebar, from md up: the troupe's name and who they are here, the troupe's search, and
 * every group of links under its heading, with their counts and, on hover, a line on each.
 * It stays in sight as the page scrolls, and scrolls by itself when taller than the window.
 */
function TroupeSidebar({ troupe, can, role, groups, pathname }: { troupe: TroupeOut; can: ReturnType<typeof abilities>; role: string; groups: TabGroup[]; pathname: string }) {
  return (
    <aside className="sticky top-safe-4 z-10 flex max-h-[calc(100dvh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] w-56 shrink-0 flex-col rounded-lg border border-ash bg-dusk max-md:hidden lg:w-60 print:hidden">
      <div className="flex flex-col gap-0.5 px-4 pt-4 pb-3">
        <span className="font-display text-lg leading-tight text-gold wrap-anywhere">{troupe.name}</span>
        {role && <span className="text-xs text-mist">You: {role}</span>}
      </div>
      <div className="px-2 pb-2">
        <TroupeFind troupe={troupe} can={can} groups={groups} popoverClassName="left-0 w-[min(26rem,calc(100vw-2rem))]" />
      </div>
      <nav aria-label="Troupe" className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-4">
        <NavGroups groups={groups} pathname={pathname} nested />
      </nav>
    </aside>
  );
}

/** A square button of the phone's bars, 44 px each way. */
const BAR_BUTTON = "grid size-11 shrink-0 place-items-center rounded-md text-parchment hover:bg-ash/50";

/**
 * The phone's top bar: the menu button (or a back arrow, `useTroupeBack`), the troupe's name
 * over the page's, and a search button that opens the troupe's search across the screen.
 * It stays at the top as the page scrolls.
 */
function TroupeTopBar({
  troupe,
  can,
  groups,
  page,
  back,
  menuOpen,
  onMenu,
}: {
  troupe: TroupeOut;
  can: ReturnType<typeof abilities>;
  groups: TabGroup[];
  page: string | undefined;
  back: TroupeBack | null;
  menuOpen: boolean;
  onMenu: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const { pathname } = useLocation();
  // Shut when the page changes underneath it.
  useEffect(() => setSearching(false), [pathname]);
  return (
    <div className="sticky top-safe z-20 -mx-4 -mt-6 mb-4 border-b border-ash bg-dusk/95 backdrop-blur sm:-mt-8 md:hidden print:hidden">
      <div className="flex min-h-14 items-center gap-1 px-1">
        {back ? (
          <Link to={back.to} aria-label={`Back to ${back.label}`} className={BAR_BUTTON}>
            <Icon name="back" strokeWidth={2} />
          </Link>
        ) : (
          <button type="button" aria-label="Open the troupe menu" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={onMenu} className={BAR_BUTTON}>
            <Icon name="menu" strokeWidth={2} />
          </button>
        )}
        <div className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate text-xs text-mist">{troupe.name}</span>
          <span className="truncate font-semibold text-parchment">{page?.replace(/ ↗$/, "") ?? troupe.name}</span>
        </div>
        <button type="button" aria-label="Find a page or setting" aria-expanded={searching} onClick={() => setSearching(!searching)} className={BAR_BUTTON}>
          <Icon name="search" strokeWidth={2} />
        </button>
      </div>
      {searching && (
        <div className="border-t border-ash px-3 py-2">
          <TroupeFind troupe={troupe} can={can} groups={groups} autoFocus onPick={() => setSearching(false)} />
        </div>
      )}
    </div>
  );
}

/**
 * The phone's bottom bar: the role's four shortcuts (`shortcuts`), each with its count,
 * then Menu. It sits above the home indicator.
 */
function TroupeBottomBar({
  troupe,
  can,
  groups,
  pathname,
  menuOpen,
  onMenu,
}: {
  troupe: TroupeOut;
  can: ReturnType<typeof abilities>;
  groups: TabGroup[];
  pathname: string;
  menuOpen: boolean;
  onMenu: () => void;
}) {
  const open = openTab(everyTab(groups), pathname);
  const cell = (on: boolean) =>
    cx("relative flex min-h-15 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px]", on ? "text-gold" : "text-mist hover:text-parchment");
  return (
    <nav aria-label="Shortcuts" className="troupe-shortcuts fixed inset-x-0 bottom-0 z-30 flex border-t border-ash bg-dusk px-safe pb-safe md:hidden print:hidden">
      {shortcuts(groups, troupe.id, can).map(({ tab, short }) => {
        const on = !menuOpen && tab === open;
        return (
          <Link key={tab.to} to={tab.to} aria-current={on ? "page" : undefined} className={cell(on)}>
            <Icon name={tab.icon} className="size-6" />
            <span className="max-w-full truncate">{short}</span>
            {tab.count !== undefined && tab.count > 0 && (
              <span className="absolute top-1 left-1/2 ml-1.5">
                <CountBubble count={tab.count} label={tab.countLabel ?? "waiting"} />
              </span>
            )}
          </Link>
        );
      })}
      <button type="button" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={onMenu} className={cell(menuOpen)}>
        <Icon name="menu" className="size-6" />
        <span>Menu</span>
      </button>
    </nav>
  );
}

/**
 * The phone's menu: the whole screen, with the tabs opened last at the top, then every group
 * as in the sidebar, in rows 48 px high. The focus stays inside it; Escape or × shuts it and
 * gives the focus back to the button that opened it, as a modal dialog does.
 */
function TroupeMenu({
  troupe,
  role,
  groups,
  recent,
  pathname,
  open,
  onClose,
}: {
  troupe: TroupeOut;
  role: string;
  groups: TabGroup[];
  recent: Tab[];
  pathname: string;
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const recentId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  // Shut when the page changes underneath it, as by the browser's Back.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => close.current(), [pathname]);

  return (
    <dialog
      ref={ref}
      aria-label="Troupe menu"
      onClose={onClose}
      className="m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-dusk p-0 px-safe pt-safe text-parchment backdrop:bg-black/60 open:flex open:flex-col md:hidden"
    >
      <div className="flex items-center gap-2 border-b border-ash py-1 pr-1 pl-4">
        <div className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="font-display text-xl text-gold wrap-anywhere">{troupe.name}</span>
          {role && <span className="text-xs text-mist">You: {role}</span>}
        </div>
        <button type="button" aria-label="Close the menu" onClick={onClose} className={BAR_BUTTON}>
          <Icon name="close" strokeWidth={2} />
        </button>
      </div>
      {open && (
        <nav aria-label="Troupe" className="flex-1 overflow-y-auto px-3 pt-3 pb-safe-8">
          {recent.length > 0 && (
            <div className="mb-5">
              <p id={recentId} className={HEADING}>
                Recent
              </p>
              <ul aria-labelledby={recentId} className="flex flex-wrap gap-2 px-1">
                {recent.map((t) => (
                  <li key={t.to}>
                    <Link
                      to={t.to}
                      aria-label={t.ariaLabel}
                      onClick={onClose}
                      className="inline-flex min-h-11 items-center rounded-full border border-ash bg-night px-4 text-sm text-parchment hover:border-mist"
                    >
                      {t.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <NavGroups groups={groups} pathname={pathname} big onChoose={onClose} />
        </nav>
      )}
    </dialog>
  );
}
