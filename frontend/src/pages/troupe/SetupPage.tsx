import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { SectionLabel } from "../../components/Headings";
import { PartPicker } from "../../components/PartPicker";
import { ChangedMark, SettingCard, SetupMarks, showFound, type SetupMark } from "../../components/SettingCard";
import { Card } from "../../components/ui";
import { useTitle } from "../../title";
import { featureOn } from "./features";
import { GettingReadySetup } from "./GettingReady";
import type { abilities } from "./roles";
import { FeatureSwitch, SETUP_CARDS, type CardProps } from "./SetupCards";
import {
  AT_A_GLANCE,
  changedCount,
  featureSettings,
  sectionSettings,
  settingChanged,
  settingLink,
  settingValue,
  settingWas,
  SETTING_KEYS,
  SETTINGS,
  SETUP_SECTIONS,
  setupLink,
  type SettingKey,
  type SetupData,
  type SetupSection,
} from "./setupRegistry";

type Can = ReturnType<typeof abilities>;

/** The width from which Setup's sections are listed beside the page, not one screen each (Tailwind's `md`). */
const WIDE = "(min-width: 48rem)";

/** Whether the screen is at least `md` wide: always, where there is no `matchMedia` (tests). */
export function useWide(): boolean {
  const subscribe = useCallback((changed: () => void) => {
    const query = typeof matchMedia === "function" ? matchMedia(WIDE) : null;
    query?.addEventListener("change", changed);
    return () => query?.removeEventListener("change", changed);
  }, []);
  return useSyncExternalStore(subscribe, () => (typeof matchMedia === "function" ? matchMedia(WIDE).matches : true));
}

/** How many of the troupe's settings differ from a new troupe or the book, and its other setup (`GET /troupes/{id}/setup`). */
export function useSetup(troupeId: string) {
  return useQuery({
    queryKey: ["setup", troupeId],
    queryFn: () =>
      unwrap(
        api.GET("/api/troupes/{troupe_id}/setup", {
          params: { path: { troupe_id: troupeId } },
        }),
      ),
  });
}

/** The features whose card is its switch alone: off, there is nothing of it to fold away. */
const SWITCH_ONLY = new Set<SettingKey>(["golconda", "production", "itemExpiry", "courtHistory", "chronicle", "nominations", "remembrances"]);

const BY_ANCHOR = new Map(SETTING_KEYS.map((k) => [SETTINGS[k].anchor, k]));

/** "3 changed", for a section in the list. */
const changedText = (n: number) => `${n} changed`;

/**
 * Setup (#1515): every option of the troupe in one place, by what the storyteller is doing,
 * at `setup/<section>`. At a glance comes first: getting the troupe ready, what it uses, and
 * every section's settings with their values, those that differ from a new troupe or the book
 * marked Changed. Each section lists its settings as cards, a feature's switch in its card's
 * header; a setting with a page of its own (Checks, Costs) opens it from its card.
 *
 * On a phone, Setup opens on the list of its sections, each with how many of its settings
 * differ, and a section opens on a screen of its own, its cards in one column, with the way
 * back to the list. Wider, the sections are listed beside the page.
 *
 * Its running staff see it, and the custodian reading the troupe (#1320); its storytellers
 * change it (`canEdit`), assistant storytellers read it and write the setting document.
 */
export function SetupPage({
  troupe,
  can,
  canEdit,
  canEditRules,
}: {
  troupe: TroupeOut;
  can: Can;
  canEdit: boolean;
  canEditRules: boolean;
}) {
  const wide = useWide();
  const setup = useSetup(troupe.id);
  const data: SetupData = { troupe, setup: setup.data };
  const props: CardProps = { troupe, can, canEdit, canEditRules };
  useLandOnCard();

  const marks = (anchor: string): SetupMark | undefined => {
    const key = BY_ANCHOR.get(anchor);
    if (!key) return undefined;
    const s = SETTINGS[key];
    const changed = settingChanged(key, data);
    const on = s.feature ? featureOn(troupe, s.feature) : true;
    return {
      changed,
      was: changed ? settingWas(key, data) : undefined,
      control: s.feature && <FeatureSwitch troupe={troupe} feature={s.feature} title={s.title} canEdit={canEdit} />,
      off: !on && !SWITCH_ONLY.has(key),
    };
  };

  const routes = (
    <SetupMarks.Provider value={marks}>
      <Routes>
        <Route index element={wide ? <Navigate to={AT_A_GLANCE} replace /> : <SectionList data={data} can={can} />} />
        <Route path={AT_A_GLANCE} element={<AtAGlance data={data} can={can} canEdit={canEdit} />} />
        <Route path=":section" element={<SectionPage props={props} data={data} />} />
        <Route path=":section/:page/*" element={<SettingPage props={props} data={data} />} />
        <Route path="*" element={<Navigate to={setupLink(troupe.id)} replace />} />
      </Routes>
    </SetupMarks.Provider>
  );

  return (
    <>
      {wide ? (
        <PartPicker
          label="Setup"
          parts={[
            { to: setupLink(troupe.id, AT_A_GLANCE), label: "At a glance" },
            ...SETUP_SECTIONS.map((s) => ({
              to: setupLink(troupe.id, s.key),
              label: s.label,
              count: setup.data ? changedCount(s.key, data, can) : undefined,
              countLabel: "changed",
            })),
          ]}
        >
          {routes}
        </PartPicker>
      ) : (
        <>
          <BackToList troupeId={troupe.id} />
          {routes}
        </>
      )}
    </>
  );
}

/** On a phone, inside a section: the way back to the list of sections. */
function BackToList({ troupeId }: { troupeId: string }) {
  const { pathname } = useLocation();
  if (pathname.replace(/\/$/, "") === setupLink(troupeId)) return null;
  return (
    <Link to={setupLink(troupeId)} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-mist hover:text-parchment">
      <span aria-hidden>‹</span> Setup
    </Link>
  );
}

/** On a phone, what Setup opens on: its sections, At a glance first, each with how many of its settings differ. */
function SectionList({ data, can }: { data: SetupData; can: Can }) {
  const { troupe } = data;
  const total = SETUP_SECTIONS.reduce((n, s) => n + changedCount(s.key, data, can), 0);
  useTitle("Setup");
  return (
    <nav aria-label="Setup sections" className="flex flex-col gap-2">
      <p className="mb-1 text-sm text-mist">
        Every option for the troupe, by what you're doing.
        {data.setup && ` ${total === 1 ? "1 differs" : `${total} differ`} from a new troupe or the book.`}
      </p>
      <ul className="flex flex-col gap-2">
        {[{ key: AT_A_GLANCE, label: "At a glance" } as const, ...SETUP_SECTIONS].map((s) => {
          const n = s.key === AT_A_GLANCE || !data.setup ? 0 : changedCount(s.key, data, can);
          return (
            <li key={s.key}>
              <Link
                to={setupLink(troupe.id, s.key)}
                className="flex min-h-14 items-center gap-3 rounded-lg border border-ash bg-dusk px-4 py-2 text-base text-parchment hover:border-gold/60"
              >
                <span className="flex-1">{s.label}</span>
                {n > 0 && <span className="rounded-full bg-gold/15 px-2 text-xs text-gold">{changedText(n)}</span>}
                <span aria-hidden className="text-mist">
                  ›
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The troupe's setup on one page: getting it ready, what it uses, and every section's
 * settings with their values, those that differ from a new troupe or the book marked.
 */
function AtAGlance({ data, can, canEdit }: { data: SetupData; can: Can; canEdit: boolean }) {
  const { troupe } = data;
  const total = SETUP_SECTIONS.reduce((n, s) => n + changedCount(s.key, data, can), 0);
  useTitle("At a glance");
  return (
    <div role="group" aria-label="At a glance" className="flex flex-col gap-6">
      <div>
        <SectionLabel as="h2">At a glance</SectionLabel>
        <p className="mt-1 text-sm text-mist">
          How {troupe.name} is set up, on one page.
          {data.setup && ` ${total === 1 ? "1 setting differs" : `${total} settings differ`} from a new troupe or the book.`}{" "}
          <Link to={`/troupes/${troupe.id}/house-rules`} className="inline-flex min-h-11 items-center underline hover:text-parchment">
            Preview the house rules as players read them
          </Link>
        </p>
      </div>
      <GettingReadySetup troupeId={troupe.id} canEdit={canEdit} />
      <Card title="What the troupe uses">
        <ul aria-label="What the troupe uses" className="flex flex-wrap gap-2">
          {featureSettings(troupe, can).map((k) => {
            const on = featureOn(troupe, SETTINGS[k].feature!);
            return (
              <li key={k}>
                <Link
                  to={settingLink(troupe.id, k)}
                  className={`inline-flex min-h-11 items-center rounded-full border px-3 text-sm ${
                    on ? "border-gold/60 bg-gold/10 text-parchment" : "border-ash text-mist hover:text-parchment"
                  }`}
                >
                  {SETTINGS[k].title} · {on ? "On" : "Off"}
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
      {SETUP_SECTIONS.map((s) => (
        <Card
          key={s.key}
          title={
            <Link to={setupLink(troupe.id, s.key)} className="hover:underline">
              {s.label}
            </Link>
          }
        >
          <ul aria-label={s.label} className="divide-y divide-ash">
            {sectionSettings(s.key, troupe, can).map((k) => (
              <GlanceRow key={k} setting={k} data={data} />
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

/** A setting on At a glance: its name, its value now, and whether it differs, linked to its card. */
function GlanceRow({ setting, data }: { setting: SettingKey; data: SetupData }) {
  const value = settingValue(setting, data);
  return (
    <li>
      <Link to={settingLink(data.troupe.id, setting)} className="flex min-h-11 flex-wrap items-baseline gap-x-4 gap-y-0.5 py-2 text-sm hover:text-gold">
        <span className="min-w-0 flex-[1_1_12rem] text-parchment">{SETTINGS[setting].title}</span>
        {value && <span className="text-gold">{value}</span>}
        {settingChanged(setting, data) && <ChangedMark />}
      </Link>
    </li>
  );
}

const sectionOf = (key: string | undefined) => SETUP_SECTIONS.find((s) => s.key === key);

/** A section's heading, and the line on what it holds and how many of its settings differ. */
function SectionHeading({ section, data, can }: { section: (typeof SETUP_SECTIONS)[number]; data: SetupData; can: Can }) {
  const n = sectionSettings(section.key, data.troupe, can);
  const changed = changedCount(section.key, data, can);
  return (
    <div className="mb-4">
      <SectionLabel as="h2">{section.label}</SectionLabel>
      <p className="mt-1 text-sm text-mist">
        {section.intro}
        {data.setup && ` ${changed} of ${n.length} differ from a new troupe or the book.`}
      </p>
    </div>
  );
}

/** A section: its settings as cards, in one column on a phone. */
function SectionPage({ props, data }: { props: CardProps; data: SetupData }) {
  const section = sectionOf(useParams().section);
  useTitle(section?.label);
  if (!section) return <Navigate to={setupLink(data.troupe.id)} replace />;
  return (
    <div role="group" aria-label={section.label}>
      <SectionHeading section={section} data={data} can={props.can} />
      <div className="grid items-start gap-6 md:grid-cols-2">
        {sectionSettings(section.key as SetupSection, data.troupe, props.can).map((k) => (
          <SectionCard key={k} setting={k} props={props} data={data} />
        ))}
      </div>
    </div>
  );
}

/** A setting's card in its section: the card itself, or for a setting with a page of its own, its value and the way in. */
function SectionCard({ setting, props, data }: { setting: SettingKey; props: CardProps; data: SetupData }): ReactNode {
  const s = SETTINGS[setting];
  const draw = SETUP_CARDS[setting];
  if (!draw) return null;
  if (!s.page) return draw(props);
  const value = settingValue(setting, data);
  return (
    <SettingCard
      setting={s}
      actions={
        <Link
          to={settingLink(data.troupe.id, setting)}
          className="inline-flex min-h-11 items-center text-sm text-mist underline hover:text-parchment"
          aria-label={`Open ${s.title}`}
        >
          Open ›
        </Link>
      }
    >
      {value && <p className="text-sm text-gold">{value}</p>}
    </SettingCard>
  );
}

/** A setting with a page of its own, under its section: Checks, Costs, the setting document. */
function SettingPage({ props, data }: { props: CardProps; data: SetupData }) {
  const params = useParams();
  const section = sectionOf(params.section);
  const key = SETTING_KEYS.find((k) => SETTINGS[k].section === section?.key && SETTINGS[k].page === params.page);
  useTitle(key && SETTINGS[key].title);
  if (!section || !key || !SETUP_CARDS[key]) return <Navigate to={setupLink(data.troupe.id, section?.key)} replace />;
  const s = SETTINGS[key];
  return (
    <div role="group" aria-label={s.title} className="flex flex-col gap-4">
      <div>
        <Link to={setupLink(data.troupe.id, section.key)} className="inline-flex min-h-11 items-center gap-1 text-sm text-mist hover:text-parchment">
          <span aria-hidden>‹</span> {section.label}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg text-gold">{s.title}</h2>
          {settingChanged(key, data) && <ChangedMark />}
        </div>
        <p className="mt-1 text-sm text-mist">{s.about}</p>
      </div>
      {SETUP_CARDS[key]!(props)}
    </div>
  );
}

/**
 * Landing on a card's anchor (`setup/court#setting-seats`), scrolls to it once the cards
 * above it have loaded and taken their height: again each time a load ends, until none is
 * left. The card glows a moment as it is found (#1047), each time it is landed on.
 */
function useLandOnCard() {
  const { hash, key } = useLocation();
  const client = useQueryClient();
  const fetching = useIsFetching();
  const landed = useRef<string | null>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!hash || landed.current === key) return;
    const card = document.getElementById(hash.slice(1));
    if (!card) return;
    card.scrollIntoView({ block: "start" });
    if (shown.current !== key) {
      shown.current = key;
      showFound(card);
    }
    if (client.isFetching() === 0) landed.current = key;
  }, [key, hash, fetching, client]);
}
