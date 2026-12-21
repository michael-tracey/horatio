import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { TroupeOut } from "../../api/types";
import { Icon } from "../../components/Icon";
import { cx, Input } from "../../components/ui";
import { useCustodian } from "../../custodianAccess";
import { SHORTEST } from "../../search/search";
import type { abilities } from "./roles";
import { findPages, troupeSettings } from "./troupeFind";
import { findSettings } from "./setupRegistry";
import type { TabGroup } from "./troupeTabs";

/** Pages, and settings, shown at once; a word more narrows them. */
const SHOWN = 6;

/**
 * The troupe's own search (#1517), in the staff's sidebar and, on a phone, under the top
 * bar: part of a page's name or of what it is, or of a setting's (#1047), and choose one to
 * go there. Enter opens the first; Up and Down go through them; Escape clears. It takes no
 * shortcut key: `/` and Ctrl+K are the site search's.
 */
export function TroupeFind({
  troupe,
  can,
  groups,
  autoFocus = false,
  onPick,
  popoverClassName,
}: {
  troupe: TroupeOut;
  can: ReturnType<typeof abilities>;
  groups: TabGroup[];
  autoFocus?: boolean;
  /** After a page or setting is chosen, as to shut the phone's search. */
  onPick?: () => void;
  /** Where the list of what is found sits, under the box. */
  popoverClassName?: string;
}) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const words = text.trim();
  const searching = words.length >= SHORTEST;
  const pages = searching ? findPages(groups, words) : [];
  const custodian = useCustodian();
  const settings = searching ? findSettings(troupeSettings(troupe, can, custodian), words) : [];
  const showing = open && searching;
  const first = pages[0]?.tab.to ?? settings[0]?.to;
  const count = pages.length + settings.length;

  const pick = () => {
    setText("");
    setOpen(false);
    onPick?.();
  };

  // Up and Down go from the box through what was found, in order.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && showing) {
      e.preventDefault();
      setText("");
      setOpen(false);
      box.current?.querySelector("input")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const stops = [...(box.current?.querySelectorAll<HTMLElement>("input, a") ?? [])];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = stops[e.key === "ArrowDown" ? Math.min(at + 1, stops.length - 1) : Math.max(at - 1, 0)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  const row = "flex min-h-11 items-center gap-3 rounded-md px-3 py-1.5 hover:bg-ash/40 focus:bg-ash/40 focus:outline-none";
  return (
    <div
      ref={box}
      role="search"
      aria-label="Find a page or setting"
      onKeyDown={onKeyDown}
      // Closed once the focus leaves the box and what it found.
      onBlur={(e) => {
        if (!box.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      className="relative print:hidden"
    >
      <Input
        type="search"
        aria-label="Find a page or setting"
        aria-controls={showing ? listId : undefined}
        placeholder="Find a page or setting…"
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !first) return;
          e.preventDefault();
          pick();
          navigate(first);
        }}
        // 16px on a phone, so iOS doesn't zoom in on it.
        className="w-full max-md:min-h-11 max-md:text-base md:text-sm"
      />
      {showing && (
        <div
          id={listId}
          className={cx("absolute top-full z-30 mt-1 max-h-[60dvh] overflow-y-auto rounded-md border border-ash bg-dusk p-1 shadow-lg", popoverClassName ?? "inset-x-0")}
        >
          {count === 0 ? (
            <p role="status" className="px-3 py-2 text-sm text-mist">
              Nothing found for “{words}”.
            </p>
          ) : (
            <>
              <p role="status" className="sr-only">
                {count === 1 ? "1 found." : `${count} found.`}
              </p>
              {pages.length > 0 && (
                <>
                  <p className="px-3 pt-1 text-[11px] font-semibold tracking-widest text-mist uppercase">Pages</p>
                  <ul aria-label="Pages found" className="flex flex-col">
                    {pages.slice(0, SHOWN).map(({ tab, group }) => (
                      <li key={tab.to}>
                        <Link to={tab.to} aria-label={tab.ariaLabel} onClick={pick} className={row}>
                          <Icon name={tab.icon} className="text-gold" />
                          <span className="flex min-w-0 flex-col">
                            <span className="text-parchment wrap-anywhere">{tab.label}</span>
                            <span className="line-clamp-2 text-xs text-mist wrap-anywhere">
                              {group} · {tab.about}
                            </span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {settings.length > 0 && (
                <>
                  <p className="px-3 pt-1 text-[11px] font-semibold tracking-widest text-mist uppercase">Settings</p>
                  <ul aria-label="Settings found" className="flex flex-col">
                    {settings.slice(0, SHOWN).map((s) => (
                      <li key={s.to}>
                        <Link to={s.to} onClick={pick} className={cx(row, "flex-col items-start justify-center gap-0")}>
                          <span className="text-parchment wrap-anywhere">{s.title}</span>
                          <span className="line-clamp-2 text-xs text-mist wrap-anywhere">{[s.where, s.hint].filter(Boolean).join(" · ")}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {(pages.length > SHOWN || settings.length > SHOWN) && <p className="px-3 py-1 text-xs text-mist">More than these: add a word to narrow them.</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
