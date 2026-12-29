import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { SettingCard } from "../../components/SettingCard";
import { useToast } from "../../components/Toast";
import { Toggle } from "../../components/Toggle";
import { Badge, ErrorText } from "../../components/ui";
import { useRulesAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { AbbreviationSetting } from "./AbbreviationSetting";
import { AllowancesSection } from "./AllowancesSection";
import { ArchiveTroupe } from "./ArchiveTroupe";
import { AskStorytellersSetting } from "./AskStorytellersSetting";
import { BackstoryQuestions, BackstoryQuestionsSummary, BackstorySettings } from "./BackstorySettings";
import { BadgeSetting } from "./BadgeSetting";
import { BetweenCharacters } from "./BetweenCharacters";
import { BloodBondsSetting } from "./BloodBondsSetting";
import { BookTraitsSection } from "./BookTraitsSection";
import { BoonLedgerSetting } from "./BoonLedgerSetting";
import { CatchUpXp } from "./CatchUpXp";
import { ChecksSection } from "./ChecksSection";
import { ClanNamesSetting } from "./ClanNamesSetting";
import { ClanRarity } from "./ClanRarity";
import { ClanWeaknesses } from "./ClanWeaknesses";
import { ConnectorsTab } from "./ConnectorsTab";
import { CostsSection } from "./CostsSection";
import { DefaultBloodlines } from "./DefaultBloodlines";
import { DiablerieFlaws } from "./DiablerieFlaws";
import { featureOn, setFeature, type FeatureKey } from "./features";
import { FeedingSetting } from "./FeedingSetting";
import { FreeChangesSettings } from "./FreeChangesSettings";
import { GameXpCard } from "./GameXpSettings";
import { HouseTraitsSection } from "./HouseTraitsSection";
import { InfluenceLookback } from "./InfluenceLookback";
import { SectsCard, SplatsCard } from "./JoiningCards";
import { KeywordsSection } from "./KeywordsSection";
import { LanguagesSection } from "./LanguagesSection";
import { LocationRulesSection } from "./LocationRulesSection";
import { ClanColoursSetting } from "./ClanColoursSetting";
import { SectColoursSetting } from "./SectColoursSetting";
import { MapNewsSetting } from "./MapNewsSetting";
import { MapPastSetting } from "./MapPastSetting";
import { MapsSetting } from "./MapsSetting";
import { NewCharacterIncentive } from "./NewCharacterIncentive";
import { PlayTabsSetting } from "./PlayTabsSetting";
import { QuestSettings } from "./QuestSettings";
import { RareDisciplinesSetting } from "./RareDisciplinesSetting";
import { NameSetting } from "./RenameTroupe";
import { RetainerRules } from "./RetainerRules";
import type { abilities } from "./roles";
import { SeatsSetting } from "./SeatsSetting";
import { SettingStyle } from "./SettingStyle";
import { SETTINGS, type SettingKey } from "./setupRegistry";
import { ShareSettingsTab } from "./ShareSettingsTab";
import { SpecializationsTab } from "./SpecializationsTab";
import { StaffTwoStep } from "./StaffTwoStep";
import { StartingBlood, StartingSection, StartingXp, XpAwarded } from "./StartingSection";
import { StatusBanClans } from "./StatusBanClans";
import { StatusAtCheckinSetting, StatusSetting, TitlesSetting } from "./StatusSetting";
import { StockNpcSettings } from "./StockNpcSettings";
import { TeacherRules } from "./TeacherRules";
import { ThrowImagesSetting } from "./ThrowImagesSetting";
import { TimeZoneSetting } from "./TimeZoneSetting";
import { WhosWhoSetting } from "./WhosWhoSetting";
import { WrittenRulesSection } from "./WrittenRulesSection";
import { XpRangeCard } from "./XpRange";

/**
 * What a card in Setup is drawn with: the troupe, who is looking, and whether they change
 * the troupe's settings (`canEdit`: its storytellers, and the custodian, while it isn't
 * archived) and its house rules (`canEditRules`, archived or not, as House rules had it).
 */
export type CardProps = {
  troupe: TroupeOut;
  can: ReturnType<typeof abilities>;
  canEdit: boolean;
  canEditRules: boolean;
};

type Draw = (p: CardProps) => ReactNode;

/** A link at the foot of a card, at least 44 px tall to tap. */
function CardLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex min-h-11 items-center text-sm text-mist underline hover:text-parchment">
      {children}
    </Link>
  );
}

/** A feature that is a switch and nothing more, with the way to its tab while it is on. */
function FeatureCard({ setting, troupe, tab }: { setting: SettingKey; troupe: TroupeOut; tab?: { to: string; label: string } }) {
  const on = featureOn(troupe, SETTINGS[setting].feature!);
  return <SettingCard setting={SETTINGS[setting]}>{on && tab && <CardLink to={`/troupes/${troupe.id}/${tab.to}`}>Open {tab.label}</CardLink>}</SettingCard>;
}

/** A card for what is kept on a page of the troupe's own, which it opens. */
function ElsewhereCard({ setting, troupe, to, label, children }: { setting: SettingKey; troupe: TroupeOut; to: string; label: string; children?: ReactNode }) {
  return (
    <SettingCard setting={SETTINGS[setting]}>
      {children}
      <CardLink to={`/troupes/${troupe.id}/${to}`}>{label}</CardLink>
    </SettingCard>
  );
}

/** Two-step sign-in for the staff, with who hasn't set it up. */
function TwoStepCard({ troupeId }: { troupeId: string }) {
  const staff = useQuery({
    queryKey: ["staff", troupeId],
    queryFn: () =>
      unwrap(
        api.GET("/api/troupes/{troupe_id}/staff", {
          params: { path: { troupe_id: troupeId } },
        }),
      ),
  });
  const loaded = useLoaded(staff, { compact: true });
  if (loaded.instead) return loaded.instead;
  return <StaffTwoStep troupeId={troupeId} staff={loaded.data} />;
}

/**
 * Each setting's card, by its key in the registry (setupRegistry.ts): one for every setting,
 * so a setting can't be listed without one. A setting with a page of its own (`page`) is drawn
 * here as that page, which its section's card opens. `null`: drawn by the card before it in
 * its section (Locations draws its control limit and qualities), each a card of its own.
 */
export const SETUP_CARDS: Record<SettingKey, Draw | null> = {
  // Troupe
  name: ({ troupe }) => <NameSetting troupe={troupe} />,
  abbreviation: ({ troupe }) => <AbbreviationSetting troupe={troupe} />,
  timeZone: ({ troupe, canEdit }) => <TimeZoneSetting troupe={troupe} canEdit={canEdit} />,
  staff: ({ troupe }) => <ElsewhereCard setting="staff" troupe={troupe} to="staff" label="Open Staff" />,
  twoStep: ({ troupe }) => <TwoStepCard troupeId={troupe.id} />,
  connectors: ({ troupe, can }) => <ConnectorsTab troupeId={troupe.id} canEdit={can.storyteller} />,
  exportImport: ({ troupe, can }) => <ShareSettingsTab troupe={troupe} canImport={can.storyteller && !troupe.archived} />,
  archive: ({ troupe }) => <ArchiveTroupe troupe={troupe} />,
  // The world
  settingDocument: ({ troupe }) => <SettingStyle troupeId={troupe.id} />,
  whereRead: null,
  titleTeaser: null,
  scope: null,
  themes: null,
  moods: null,
  storytellerNotes: null,
  clanNames: ({ troupe, canEdit }) => <ClanNamesSetting troupeId={troupe.id} canEdit={canEdit} />,
  specialisations: ({ troupe, can }) => <SpecializationsTab troupeId={troupe.id} canEdit={can.storyteller} />,
  maps: ({ troupe, can }) => <MapsSetting troupe={troupe} canEdit={can.running && !troupe.archived} />,
  clanColours: ({ troupe, can }) => <ClanColoursSetting troupeId={troupe.id} canEdit={can.running && !troupe.archived} />,
  sectColours: ({ troupe, can }) => <SectColoursSetting troupeId={troupe.id} canEdit={can.running && !troupe.archived} />,
  mapNews: ({ troupe, canEdit }) => <MapNewsSetting troupe={troupe} canEdit={canEdit} />,
  mapPast: ({ troupe, canEdit }) => <MapPastSetting troupe={troupe} canEdit={canEdit} />,
  // Joining & creation
  splats: ({ troupe, canEdit }) => <SplatsCard troupe={troupe} canEdit={canEdit} />,
  sects: ({ troupe, canEdit }) => <SectsCard troupe={troupe} canEdit={canEdit} />,
  startingXp: ({ troupe, canEdit }) => <StartingXp troupeId={troupe.id} canEdit={canEdit} />,
  newCharacterIncentive: ({ troupe, canEdit }) => <NewCharacterIncentive troupeId={troupe.id} canEdit={canEdit} />,
  startingPoints: ({ troupe, canEditRules }) => <StartingSection troupeId={troupe.id} canEdit={canEditRules} />,
  clanRarity: ({ troupe, canEditRules }) => <ClanRarity troupeId={troupe.id} canEdit={canEditRules} />,
  defaultBloodlines: ({ troupe, canEditRules }) => <DefaultBloodlines troupeId={troupe.id} canEdit={canEditRules} />,
  backstoryRules: ({ troupe }) => <BackstorySettings troupeId={troupe.id} />,
  backstoryQuestions: ({ troupe }) => <BackstoryQuestions troupeId={troupe.id} />,
  freeChangeRules: ({ troupe, can }) => <FreeChangesSettings troupeId={troupe.id} canEdit={can.storyteller} />,
  // Advancement
  xpAwarded: ({ troupe, canEdit }) => <XpAwarded troupeId={troupe.id} canEdit={canEdit} />,
  xpRange: ({ troupe, canEdit }) => (
    <XpRangeCard troupeId={troupe.id} canEdit={canEdit} link={<CardLink to={`/troupes/${troupe.id}/award-xp`}>Award XP</CardLink>} />
  ),
  catchUpXp: ({ troupe, canEdit }) => <CatchUpXp troupeId={troupe.id} canEdit={canEdit} />,
  gameXp: ({ troupe, canEdit }) => <GameXpCard troupeId={troupe.id} canEdit={canEdit} sessionXp={troupe.session_xp} />,
  costs: ({ troupe, canEditRules }) => <CostsSection troupeId={troupe.id} canEdit={canEditRules} />,
  teacherRules: ({ troupe, can }) => <TeacherRules troupeId={troupe.id} canEdit={can.storyteller} />,
  // Rules played differently
  checks: ({ troupe, canEditRules }) => <ChecksSection troupeId={troupe.id} canEdit={canEditRules} />,
  houseTraits: ({ troupe, canEditRules }) => <HouseTraitsSection troupeId={troupe.id} canEdit={canEditRules} />,
  bookTraits: ({ troupe, canEditRules }) => <BookTraitsSection troupeId={troupe.id} canEdit={canEditRules} />,
  languages: ({ troupe, canEditRules }) => <LanguagesSection troupeId={troupe.id} canEdit={canEditRules} />,
  writtenRules: ({ troupe, canEditRules }) => <WrittenRulesSection troupeId={troupe.id} canEdit={canEditRules} />,
  clanWeaknesses: ({ troupe, canEdit }) => <ClanWeaknesses troupeId={troupe.id} canEdit={canEdit} />,
  diablerie: ({ troupe, canEdit }) => <DiablerieFlaws troupeId={troupe.id} canEdit={canEdit} />,
  golconda: ({ troupe }) => <FeatureCard setting="golconda" troupe={troupe} />,
  stockNpcs: ({ troupe, can }) => <StockNpcSettings troupeId={troupe.id} canEdit={can.storyteller} />,
  retainerRules: ({ troupe, can }) => <RetainerRules troupeId={troupe.id} canEdit={can.storyteller} />,
  // Game nights
  playTabs: ({ troupe, canEdit }) => <PlayTabsSetting troupe={troupe} canEdit={canEdit} />,
  nightsStatus: ({ troupe, canEdit }) => <StatusAtCheckinSetting troupe={troupe} canEdit={canEdit} />,
  askStorytellers: ({ troupe, canEdit }) => <AskStorytellersSetting troupe={troupe} canEdit={canEdit} />,
  startingBlood: ({ troupe, canEdit }) => <StartingBlood troupeId={troupe.id} canEdit={canEdit} />,
  badges: ({ troupe, canEdit }) => <BadgeSetting troupe={troupe} canEdit={canEdit} />,
  throwPictures: ({ troupe, canEdit }) => <ThrowImagesSetting troupe={troupe} canEdit={canEdit} />,
  // Between games
  downtimeActions: ({ troupe, canEditRules }) => <AllowancesSection troupeId={troupe.id} canEdit={canEditRules} />,
  keywords: ({ troupe, canEditRules }) => <KeywordsSection troupeId={troupe.id} canEdit={canEditRules} />,
  rareDisciplines: ({ troupe, canEditRules }) => <RareDisciplinesSetting troupeId={troupe.id} canEdit={canEditRules} />,
  influenceLookups: ({ troupe, canEditRules }) => <InfluenceLookback troupeId={troupe.id} canEdit={canEditRules} />,
  feeding: ({ troupe, canEdit }) => <FeedingSetting troupeId={troupe.id} canEdit={canEdit} />,
  quests: ({ troupe, can }) => <QuestSettings troupeId={troupe.id} canEdit={can.storyteller} />,
  production: ({ troupe }) => <FeatureCard setting="production" troupe={troupe} />,
  itemExpiry: ({ troupe }) => <FeatureCard setting="itemExpiry" troupe={troupe} />,
  locationOptions: ({ troupe, can }) => <LocationRulesSection troupeId={troupe.id} canEdit={can.storyteller} />,
  controlLimit: null,
  ownQualities: null,
  qualityCatalogue: null,
  // Court
  statusOnSheets: ({ troupe, canEdit }) => <StatusSetting troupe={troupe} canEdit={canEdit} />,
  titlesOnSheets: ({ troupe, canEdit }) => <TitlesSetting troupe={troupe} canEdit={canEdit} />,
  statusBans: ({ troupe, canEdit }) => <StatusBanClans troupeId={troupe.id} canEdit={canEdit} />,
  seats: ({ troupe, canEdit }) => <SeatsSetting troupeId={troupe.id} canEdit={canEdit} />,
  boonLedger: ({ troupe, canEdit }) => <BoonLedgerSetting troupe={troupe} canEdit={canEdit} />,
  bloodBonds: ({ troupe, canEdit }) => <BloodBondsSetting troupe={troupe} canEdit={canEdit} />,
  whosWho: ({ troupe, canEdit }) => <WhosWhoSetting troupe={troupe} canEdit={canEdit} />,
  courtHistory: ({ troupe }) => <FeatureCard setting="courtHistory" troupe={troupe} tab={{ to: "court-over-time", label: "Court over time" }} />,
  // Community
  newsAgencies: ({ troupe }) => <ElsewhereCard setting="newsAgencies" troupe={troupe} to="news/agencies" label="Open News › Agencies" />,
  chronicle: ({ troupe }) => <FeatureCard setting="chronicle" troupe={troupe} tab={{ to: "chronicle", label: "Chronicle" }} />,
  nominations: ({ troupe }) => <FeatureCard setting="nominations" troupe={troupe} tab={{ to: "nominations", label: "Nominations" }} />,
  remembrances: ({ troupe }) => (
    <FeatureCard
      setting="remembrances"
      troupe={troupe}
      tab={{
        to: "nominations",
        label: troupe.player_nominations ? "Nominations" : "Remembrances",
      }}
    />
  ),
  conversations: ({ troupe, canEdit }) => <BetweenCharacters troupeId={troupe.id} canEdit={canEdit} />,
  letters: null,
  contactStopped: null,
};

/**
 * What the card of a setting with a page of its own shows, where its value in a few words
 * (`value` in the registry) says less than it could: each set of backstory questions, and
 * how many questions it asks (#1551).
 */
export const SETUP_SUMMARIES: Partial<Record<SettingKey, Draw>> = {
  backstoryQuestions: ({ troupe }) => <BackstoryQuestionsSummary troupeId={troupe.id} />,
};

/**
 * A feature's switch, in the header of its card: its storytellers switch it on and off there,
 * the one place (#1515); others see whether it is on.
 */
export function FeatureSwitch({ troupe, feature, title, canEdit }: { troupe: TroupeOut; feature: FeatureKey; title: string; canEdit: boolean }) {
  const toast = useToast();
  // Feeding and Golconda change what the rules allow, so the rules are asked again too.
  const save = useRulesAction(async (on: boolean) => {
    await setFeature(troupe, feature, on);
    toast({ message: `${title}: ${on ? "switched on" : "switched off"}.` });
  });
  const on = featureOn(troupe, feature);
  if (!canEdit) return <Badge tone={on ? "gold" : "mist"}>{on ? "On" : "Off"}</Badge>;
  return (
    <span className="flex flex-col items-end">
      <Toggle
        end
        label={on ? "On" : "Off"}
        aria-label={title}
        checked={on}
        disabled={save.isPending}
        onChange={(next) => save.mutate(next)}
        className="min-h-11"
      />
      <ErrorText error={save.error} />
    </span>
  );
}
