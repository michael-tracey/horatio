import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useMatch, useParams, useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CatalogueOut, CharacterOut, SheetOut, SheetTraitOut } from "../../api/types";
import { NotOpenHere } from "../../components/NotOpenHere";
import { Badge, ErrorText, Loading, PageTitle, Tabs } from "../../components/ui";
import { LinkButton } from "../../components/LinkButton";
import { BackLink } from "../../components/BackLink";
import { Breadcrumb, type Crumb } from "../../components/Breadcrumb";
import { useMe } from "../../hooks";
import { BackstoryTab, useBackstoryStanding } from "./BackstoryTab";
import { characterTabGroups, type TabGroup } from "./characterTabs";
import { CreationWizard } from "./creation/Wizard";
import { choiceName } from "./creation/logic";
import { abilities, roleLabel } from "../troupe/roles";
import { SectionPicker } from "../../components/SectionPicker";
import { DowntimeTab } from "./DowntimeTab";
import { EquipmentTab } from "./EquipmentTab";
import { GiveEquipment } from "./GiveEquipment";
import { StatBlockButton } from "../statBlocks/NpcStatBlock";
import { InCharacterTab } from "./InCharacter";
import { InfluenceTab } from "./InfluenceTab";
import { CharacterLogTab } from "./LogTab";
import { NpcBuilder } from "./NpcBuilder";
import { KindBadge } from "./NpcKindBadge";
import { CharacterMenu } from "./Actions";
import { givable } from "../troupe/GiveNpc";
import { ArchivedCard } from "./Archive";
import { LeavingCard } from "./Leaving";
import { RenameCharacter } from "./Rename";
import { CharacterPronouns } from "./Pronouns";
import { CharacterSire } from "./Sire";
import { Pronouns } from "../../components/PronounsInput";
import { AtHandle } from "../../components/PersonPicker";
import { CharacterPicture } from "./Picture";
import { QuestsTab } from "./QuestsTab";
import { ResultsTab } from "./ResultsTab";
import { ProjectsCard } from "./Projects";
import { newResults, useSeenUpTo } from "./resultsSeen";
import { CharacterShared } from "../troupe/SharedBackground";
import { useCharacterTrail } from "./characterTrail";
import { ChoiceInfo } from "./Info";
import { useClanName } from "../../components/ClanNames";
import { SheetTab } from "./SheetTab";
import { editsForPlayer } from "./sheetAccess";
import { NpcAssignmentsCard } from "../troupe/NpcAssignments";
import { StatBlock } from "../troupe/StockNpcBuilder";
import { NextForCharacter } from "./NextSteps";
import { NominationsAbout } from "../nominations/NominationsAbout";
import { RemembrancesCard } from "../nominations/Remembrances";
import { StatusTitlesTab } from "./StatusTitlesTab";
import { TroupesTab } from "./TroupesTab";
import { CharacterConversations, useCharacterConversations } from "../conversations/TalkPrivately";
import { CharacterLetters, CharacterWriteLetter, NeverLoaded, showsLetters, useCharacterLetters } from "../letters/CharacterLetters";
import { goneOf } from "../letters/letters";
import { KeepsUnsent, UnsentLetter, useUnsent } from "../letters/unsent";
import { XpTab } from "./XpTab";
import { useSevenTaps } from "../jyhad/taps";
import { useCharacterCatalogue } from "../../catalogue";
import { useCustodianOn } from "../../custodianAccess";

/** A character's page. Staff of the troupe it is being built for, who see its sheet and
 * nothing else of it, have a page of just that (#1677). */
export function CharacterPage() {
  return (
    <KeepsUnsent>
      <CharacterFound />
    </KeepsUnsent>
  );
}

/**
 * The page once the character has come. A refresh of it that fails leaves the page as it is, or
 * what is being written on it would go (#1678). But once the answer is that it is gone, or no
 * longer theirs, nothing of it stays on screen, only a letter they were writing, to copy, until
 * the character comes again: a passing fault after that doesn't bring the page back.
 */
function CharacterFound() {
  const { characterId = "" } = useParams();
  const character = useQuery({
    queryKey: ["character", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}", { params: { path: { character_id: characterId } } })),
  });
  const [gone, setGone] = useState<Error | null>(null);
  const now = character.error ? (goneOf(character.error) ?? gone) : null;
  if (now !== gone) setGone(now);
  if (character.isPending) return <Loading />;
  // Said here: the whole page would ask again as it opens, and be put away while it waits.
  if (now || !character.data)
    return (
      <div className="flex flex-col gap-4">
        <NeverLoaded query={{ error: now ?? character.error, refetch: character.refetch }} />
        <UnsentLetter />
      </div>
    );
  return character.data.sheet_only ? <BuiltForTroupe character={character.data} /> : <WholeCharacter />;
}

function WholeCharacter() {
  const { characterId = "" } = useParams();
  // The Downtime and Backstory tabs have their own main button (Submit, Approve), so
  // Play steps back there (#920).
  const onDowntime = !!useMatch("/characters/:characterId/downtime");
  const onBackstory = !!useMatch("/characters/:characterId/backstory");
  // In the wizard, Continue creating would only lead back to where the player is.
  const onCreate = !!useMatch("/characters/:characterId/create/*");
  const me = useMe();
  const custodianOn = useCustodianOn();
  const character = useQuery({
    queryKey: ["character", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}", { params: { path: { character_id: characterId } } })),
  });
  const [renaming, setRenaming] = useState(false);
  const [saying, setSaying] = useState(false);
  const [siring, setSiring] = useState(false);
  // A vampire's sire (#707): whether the caller may give it puts Sire… in the menu.
  const sireOf = useQuery({
    queryKey: ["sire", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/sire", { params: { path: { character_id: characterId } } })),
    enabled: character.data?.splat === "vampire",
  });
  // The Shared backgrounds tab shows once the character has put dots in one.
  const shared = useQuery({
    queryKey: ["character-shared", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/shared-backgrounds", { params: { path: { character_id: characterId } } })),
    enabled: character.data?.kind === "pc",
  });
  // A PC's influence is for its player and its home troupe's storytellers and assistants.
  const homeId = character.data?.kind === "pc" && character.data.player_id !== me.data?.id ? character.data.home_troupe_id : null;
  const home = useQuery({
    queryKey: ["troupe", homeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: homeId! } } })),
    enabled: !!homeId,
  });
  // The Quests tab shows to its player while a troupe it is in runs quests, and to its
  // home troupe's storytellers and assistants while that troupe runs them (#614).
  const staffQuests = !!home.data?.quests_enabled && abilities(home.data.my_role, custodianOn).running;
  const quests = useQuery({
    queryKey: ["character-quests", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/quests", { params: { path: { character_id: characterId } } })),
    enabled: character.data?.kind === "pc" && (character.data.player_id === me.data?.id || staffQuests),
  });

  // An NPC's storytellers can give it to a player (#481).
  const npcTroupeId = character.data?.kind === "npc" ? character.data.home_troupe_id : null;
  const npcTroupe = useQuery({
    queryKey: ["troupe", npcTroupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: npcTroupeId! } } })),
    enabled: !!npcTroupeId,
  });

  // The Backstory tab shows to its player and the storytellers deciding on or keeping it.
  const backstory = useBackstoryStanding(characterId, !!character.data);
  // Its private Discord conversations (#1465): a tab where one of its troupes offers
  // them to the viewer, or it is in any.
  const talks = useCharacterConversations(characterId);
  const talking = !!talks.data && (talks.data.conversations.length > 0 || talks.data.troupes.some((t) => !t.unavailable && (t.as_player || t.on_behalf)));
  // Its letters (#1473): a tab where one of its troupes uses them, or it has any.
  const mail = useCharacterLetters(characterId);
  const writes = showsLetters(mail.data);
  // One being written stays, its form saying why it can't be sent, though the tab goes (#1678).
  const writing = !!useUnsent().unsent || writes;
  // The counts on Downtime and Results, for its player once the character is in play; and
  // for a sheeted NPC, which takes part in downtimes while it is assigned (#1361).
  const sheetedNpc = character.data?.kind === "npc" && character.data.npc_form === "sheeted";
  const waiting = useQuery({
    queryKey: ["downtime-waiting", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/downtime/waiting", { params: { path: { character_id: characterId } } })),
    enabled: (character.data?.kind === "pc" && character.data.player_id === me.data?.id && character.data.creation_complete) || sheetedNpc,
  });
  const seen = useSeenUpTo(characterId);
  // Where it lives, above its name, for those who can open the way there (#1345).
  const trail = useCharacterTrail(character.data);
  const crumbs = trail && <Breadcrumb crumbs={trail} className="mb-1" />;

  if (character.isPending) return <Loading />;
  if (!character.data) return <ErrorText error={character.error} />;
  const c = character.data;
  const base = `/characters/${c.id}`;
  const custodian = custodianOn;
  const primaryLink = (to: string, label: string, secondary = false) => (
    <LinkButton variant={secondary ? "secondary" : "primary"} to={to}>
      {label}
    </LinkButton>
  );
  // None where its troupe doesn't use the Play View (#673).
  const play = c.play_view && primaryLink(`/play/characters/${c.id}`, "Play", onDowntime || onBackstory);
  const rename = renaming && <RenameCharacter key={c.id} character={c} asCustodian={custodian} onDone={() => setRenaming(false)} />;
  const pronouns = saying && <CharacterPronouns key={c.id} character={c} onDone={() => setSaying(false)} />;
  const sire = siring && sireOf.data && <CharacterSire key={c.id} character={c} sire={sireOf.data} onDone={() => setSiring(false)} />;
  const onSire = sireOf.data?.can_change && !siring ? () => setSiring(true) : undefined;
  const due = waiting.data?.due ? 1 : 0;
  const fresh = waiting.data ? newResults(waiting.data.delivered, seen) : 0;
  // A sheeted NPC's downtime, for its running staff and those it is assigned to (#1361):
  // while it takes part, being assigned, or has results from when it did.
  const npcDowntime = sheetedNpc && !!waiting.data && (waiting.data.takes_part || waiting.data.delivered.length > 0);
  const downtimeTabs = npcDowntime
    ? [
        { to: `${base}/downtime`, label: "Downtime", count: due, countLabel: "due" },
        { to: `${base}/results`, label: "Results", count: fresh, countLabel: "new" },
      ]
    : [];
  const downtimeRoutes = npcDowntime && (
    <>
      <Route path="downtime" element={<DowntimeTab characterId={c.id} npc />} />
      <Route path="results" element={<ResultsTab characterId={c.id} />} />
    </>
  );
  const name = (
    <>
      {c.name}
      <Pronouns pronouns={c.pronouns} className="text-base text-mist" />
    </>
  );

  // An NPC assigned to them to view and play (#1341): its sheet and Play, nothing to change.
  if (c.kind === "npc" && c.assigned_to_you)
    return <AssignedNpc character={c} play={play} trail={trail} downtimeTabs={downtimeTabs} downtimeRoutes={downtimeRoutes} loading={waiting.isLoading} />;

  if (c.kind === "npc") {
    // Only the troupe's running staff can see an NPC at all, and they can all edit it, but
    // for those it is assigned to (above).
    const owner = c.owner_troupe_id;
    return (
      <>
        {crumbs}
        <Header character={c}>
          <PageTitle
            subtitle={<Identity character={c} lead="NPC" />}
            actions={
              <div className="flex flex-wrap items-center gap-3">
                <Badge tone="gold">NPC</Badge>
                {c.archived_at && <Badge>Archived</Badge>}
                <KindBadge kind={c.npc_kind} name={c.npc_kind_name} />
                {play}
                <GiveEquipment character={c} />
                {owner && <StatBlockButton troupeId={owner} characterId={c.id} name={c.name} />}
                <CharacterMenu
                  character={c}
                  canRename={!renaming}
                  renameOn={null}
                  onRename={() => setRenaming(true)}
                  canRetire={c.status === "active"}
                  onPronouns={saying ? undefined : () => setSaying(true)}
                  onSire={onSire}
                  canDelete
                  canArchive={!c.archived_at}
                  canExport
                  canGive={!!npcTroupe.data && abilities(npcTroupe.data.my_role, custodian).storyteller && !npcTroupe.data.archived && givable(c)}
                  canPostInCharacter={c.status === "active" && !!npcTroupe.data && abilities(npcTroupe.data.my_role, custodian).running && !npcTroupe.data.archived}
                />
              </div>
            }
          >
            {name}
          </PageTitle>
        </Header>
        {owner && (
          <NpcAssignmentsCard
            troupeId={owner}
            npcId={c.id}
            npcName={c.name}
            canAssign={c.status === "active" && !!npcTroupe.data && abilities(npcTroupe.data.my_role, custodian).running && !npcTroupe.data.archived}
          />
        )}
        {rename}
        {c.archived_at && <ArchivedCard character={c} canUnarchive />}
        {c.status === "retired" && <LeavingCard character={c} canChange />}
        {pronouns}
        {sire}
        {/* One group, so on a phone its sheet is the tabs alone, as for a PC (#1220). */}
        <CharacterTabs
          groups={[
            {
              label: "NPC",
              tabs: [
                ...(!c.creation_complete ? [{ to: `${base}/create`, label: "Create" }] : []),
                { to: base, label: "Build", end: true },
                { to: `${base}/sheet`, label: "Sheet" },
                { to: `${base}/status`, label: "Status & Titles" },
                { to: `${base}/equipment`, label: "Equipment" },
                { to: `${base}/influence`, label: "Influence" },
                ...downtimeTabs,
                { to: `${base}/ic-chat`, label: "IC chat" },
                ...(talking ? [{ to: `${base}/conversations`, label: "Conversations" }] : []),
                ...(writes ? [{ to: `${base}/letters`, label: "Letters" }] : []),
                ...(backstory.data?.read ? [{ to: `${base}/backstory`, label: "Backstory" }] : []),
                { to: `${base}/log`, label: "Log" },
              ],
            },
          ]}
        />
        <Routes>
          <Route index element={<NpcBuilder character={c} />} />
          {backstory.data?.read && <Route path="backstory" element={<BackstoryTab character={c} />} />}
          <Route path="sheet" element={<SheetTab character={c} mine={false} badge />} />
          <Route path="status" element={<StatusTitlesTab character={c} />} />
          <Route path="equipment" element={<EquipmentTab character={c} />} />
          <Route path="influence" element={<InfluenceTab character={c} mine={false} />} />
          {downtimeRoutes}
          <Route path="ic-chat" element={<InCharacterTab character={c} />} />
          {talking && <Route path="conversations" element={<CharacterConversations characterId={c.id} characterName={c.name} />} />}
          {writes && <Route path="letters" element={<CharacterLetters characterId={c.id} characterName={c.name} />} />}
          {writing && <Route path="letters/write" element={<CharacterWriteLetter characterId={c.id} characterName={c.name} />} />}
          <Route path="log" element={<CharacterLogTab characterId={c.id} />} />
          {/* Once it's made, the wizard's address leads to the NPC (as finishing it does). */}
          <Route path="create/:step?" element={c.creation_complete ? <Navigate to={base} replace /> : <CreationWizard character={c} />} />
          {/* A tab not open to them, or no such tab (#907); not before Backstory is known. */}
          <Route path="*" element={backstory.isLoading || talks.isLoading || mail.isLoading || (sheetedNpc && waiting.isLoading) ? <Loading /> : <NotOpenHere name={c.name} to={base} />} />
        </Routes>
      </>
    );
  }

  const mine = c.player_id === me.data?.id;
  // Its home troupe's storytellers and assistants keep its projects (#507).
  const keepsProjects = !mine && !!home.data && abilities(home.data.my_role, custodian).running;
  // While its player is still creating it, the page opens on the wizard (#915), with the
  // sheet on a tab of its own, and the tabs for a character in play (experience,
  // downtimes, influence) wait until it's done.
  const creating = mine && !c.creation_complete;
  // The custodian, with access on, changes its sheet for its player (#1677).
  const forPlayer = editsForPlayer(c);
  const building = forPlayer && !c.creation_complete;
  const influence = mine || custodian || (!!home.data && abilities(home.data.my_role, custodian).running);
  // The custodian renames at any time; the player once every 3 months in a troupe.
  const canRename = custodian || (mine && c.status === "active");
  const renameOn = !custodian && mine && c.status === "active" ? c.next_rename_on : null;
  // Badges are the staff's to print; whoever else sees the page is staff.
  const sheet = (
    <>
      {/* For its player, the Player Nominations about it (#470): nothing while there are none. */}
      {mine && c.kind === "pc" && <NominationsAbout character={c} />}
      <SheetTab
        character={c}
        mine={mine}
        edits={mine || forPlayer}
        badge={!mine || custodian}
        give={!mine && (custodian || (!!home.data && abilities(home.data.my_role, custodian).running))}
      />
    </>
  );

  return (
    <>
      {!mine && <StaffView character={c} trail={trail} />}
      {forPlayer && <EditingFor character={c} as="custodian" />}
      {crumbs}
      <Header character={c}>
        <PageTitle
          subtitle={<Identity character={c} lead={c.splat} />}
          actions={
            <div className="flex flex-wrap items-center gap-3">
              {c.status === "retired" && <Badge>Retired</Badge>}
              {creating || building ? !onCreate && primaryLink(`${base}/create`, "Continue creating") : play}
              {c.status === "active" && <GiveEquipment character={c} />}
              <CharacterMenu
                character={c}
                canRename={canRename && !renaming && !renameOn}
                renameOn={renameOn}
                onRename={() => setRenaming(true)}
                canRetire={mine && c.status === "active"}
                onPronouns={mine && c.status === "active" && !saying ? () => setSaying(true) : undefined}
                onSire={onSire}
                canDelete={mine}
                canMove={custodian}
                canExport={mine || custodian}
                canMakeNpc={!mine && c.status === "retired" && !!home.data && abilities(home.data.my_role, custodian).running && !home.data.archived}
              />
            </div>
          }
        >
          {name}
        </PageTitle>
      </Header>
      {rename}
      {c.status === "retired" && <LeavingCard character={c} canChange={mine || custodian || (!!home.data && abilities(home.data.my_role, custodian).running)} />}
      {c.status === "retired" && c.kind === "pc" && <RemembrancesCard character={c} />}
      {pronouns}
      {sire}
      {/* What is next for it (#1051), for its player; not in the wizard, which is the one thing next. */}
      {mine && c.status === "active" && !onCreate && <NextForCharacter characterId={c.id} />}
      <CharacterTabs
        groups={characterTabGroups({
          base,
          mine,
          creating,
          building,
          staffQuests,
          questsOn: !!quests.data?.enabled,
          influence,
          keepsProjects,
          shared: !!shared.data?.length,
          backstory: !!backstory.data?.read,
          conversations: talking,
          letters: writes,
          due,
          newResults: fresh,
        })}
      />
      <Routes>
        <Route index element={creating ? <Navigate to={`${base}/create`} replace /> : sheet} />
        {/* The sheet's own address while its player creates it; once it's made, the page itself. */}
        <Route path="sheet" element={creating ? sheet : <Navigate to={base} replace />} />
        <Route path="status" element={<StatusTitlesTab character={c} />} />
        <Route path="equipment" element={<EquipmentTab character={c} />} />
        <Route path="xp" element={<XpTab character={c} mine={mine} selfEntering={mine && !c.home_troupe_id && c.status === "active"} />} />
        <Route path="log" element={<CharacterLogTab characterId={c.id} />} />
        {influence && <Route path="influence" element={<InfluenceTab character={c} mine={mine} />} />}
        <Route path="shared" element={<CharacterShared characterId={c.id} />} />
        {keepsProjects && <Route path="projects" element={<ProjectsCard characterId={c.id} />} />}
        {/* One Quests route, as one tab (#788): its player's view, else its staff's. */}
        {quests.data?.enabled && (mine || staffQuests) && <Route path="quests/*" element={<QuestsTab characterId={c.id} staffOf={mine ? undefined : home.data?.id} />} />}
        {backstory.data?.read && <Route path="backstory" element={<BackstoryTab character={c} />} />}
        {talking && <Route path="conversations" element={<CharacterConversations characterId={c.id} characterName={c.name} />} />}
        {writes && <Route path="letters" element={<CharacterLetters characterId={c.id} characterName={c.name} />} />}
        {writing && <Route path="letters/write" element={<CharacterWriteLetter characterId={c.id} characterName={c.name} />} />}
        {/* Once it's made, the wizard's address leads to the sheet (as finishing it does). */}
        {(mine || forPlayer) && <Route path="create/:step?" element={creating || building ? <CreationWizard character={c} /> : <Navigate to={base} replace />} />}
        {mine && (
          <>
            <Route path="troupes" element={<TroupesTab character={c} />} />
            <Route path="downtime" element={<DowntimeTab characterId={c.id} />} />
            <Route path="results" element={<ResultsTab characterId={c.id} />} />
          </>
        )}
        {/* A tab not open to them, or no such tab (#907); not before the tabs that wait on an answer are known. */}
        <Route path="*" element={backstory.isLoading || quests.isLoading || home.isLoading || talks.isLoading || mail.isLoading ? <Loading /> : <NotOpenHere name={c.name} to={base} />} />
      </Routes>
    </>
  );
}

/**
 * A character being built for a troupe, as that troupe's running staff change it (#1677):
 * its sheet and the steps of its creation, until its player asks to join. Opened from
 * Approvals › Being built. The rest of it, and finishing it, is its player's.
 */
function BuiltForTroupe({ character: c }: { character: CharacterOut }) {
  const base = `/characters/${c.id}`;
  const onCreate = !!useMatch("/characters/:characterId/create/*");
  const troupeId = c.building_troupe_id!;
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  const creating = !c.creation_complete;
  const t = troupe.data;
  return (
    <>
      <Breadcrumb
        crumbs={[
          { label: t?.name ?? "Troupe", to: `/troupes/${troupeId}` },
          { label: "Being built", to: `/troupes/${troupeId}/approvals/being-built` },
        ]}
        className="mb-1"
      />
      <PageTitle
        subtitle={<Identity character={c} lead={c.splat} />}
        actions={
          creating &&
          !onCreate && (
            <LinkButton variant="primary" to={`${base}/create`}>
              Continue creating
            </LinkButton>
          )
        }
      >
        {c.name}
        <Pronouns pronouns={c.pronouns} className="text-base text-mist" />
      </PageTitle>
      <EditingFor character={c} as={t?.my_role ? `${roleLabel(t.my_role).toLowerCase()} of ${t.name}` : "staff of the troupe it is being built for"} />
      {creating && (
        <CharacterTabs
          groups={[
            {
              label: "Sheet",
              tabs: [
                { to: `${base}/create`, label: "Create" },
                { to: base, label: "Sheet", end: true },
              ],
            },
          ]}
        />
      )}
      <Routes>
        <Route index element={<SheetTab character={c} mine={false} edits />} />
        <Route path="create/:step?" element={creating ? <CreationWizard character={c} /> : <Navigate to={base} replace />} />
        <Route
          path="*"
          element={
            <div className="flex flex-col gap-4">
              <NotOpenHere name={c.name} to={base} />
              <UnsentLetter />
            </div>
          }
        />
      </Routes>
    </>
  );
}

/** For whoever changes a character's sheet for its player (#1677): whose it is, as whom
 * they change it, and that its player is told. */
function EditingFor({ character: c, as }: { character: CharacterOut; as: string }) {
  const player = useQuery({
    queryKey: ["player", c.player_id],
    queryFn: () => unwrap(api.GET("/api/players/{user_id}", { params: { path: { user_id: c.player_id } } })),
  });
  if (!player.data) return null;
  return (
    <div role="note" aria-label="Changing another player's sheet" className="mb-4 rounded-md border border-gold/40 bg-gold/5 px-3 py-2 text-sm text-mist">
      <span className="text-parchment">
        This is{" "}
        <Link to={`/players/${c.player_id}`} className="hover:text-gold">
          {player.data.display_name}
        </Link>
        &apos;s character
      </span>{" "}
      <AtHandle handle={player.data.handle} />. You can change its sheet as {as}. They are told when you do, and the log says who made each change.
    </div>
  );
}

/**
 * An NPC as the person it is assigned to sees it (#1341): its name and kind, Play, and its
 * sheet to read, or a Stock NPC's stat block, without staff's notes. It stays the troupe's:
 * they change nothing, and its other tabs (log, notes, IC chat) are staff's. A sheeted
 * one's downtime is theirs to play (#1361), on Downtime and Results beside its sheet.
 */
function AssignedNpc({
  character: c,
  play,
  trail,
  downtimeTabs,
  downtimeRoutes,
  loading,
}: {
  character: CharacterOut;
  play: ReactNode;
  trail: Crumb[] | null | undefined;
  downtimeTabs: TabGroup["tabs"];
  downtimeRoutes: ReactNode;
  /** Whether its tabs are still being worked out. */
  loading: boolean;
}) {
  const stock = useQuery({
    queryKey: ["stock-npc", c.id],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/npc/stock", { params: { path: { character_id: c.id } } })),
    enabled: c.npc_form === "stock",
  });
  return (
    <>
      {/* The trail to its troupe's NPCs, which shows them theirs (#1345); else back to their characters. */}
      {trail ? <Breadcrumb crumbs={trail} className="mb-1" /> : trail === null && <BackLink label="Your characters" to="/characters" />}
      <Header character={c}>
        <PageTitle
          subtitle={<Identity character={c} lead="NPC" />}
          actions={
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone="gold">NPC</Badge>
              <KindBadge kind={c.npc_kind} name={c.npc_kind_name} />
              {play}
            </div>
          }
        >
          {c.name}
          <Pronouns pronouns={c.pronouns} className="text-base text-mist" />
        </PageTitle>
      </Header>
      <p role="note" className="mb-4 rounded-md border border-gold/40 bg-gold/5 px-3 py-2 text-sm text-mist">
        Assigned to you by its troupe&apos;s staff to view and play. It stays their NPC: only they change it.
      </p>
      {c.npc_form === "stock" ? (
        stock.data ? (
          <StatBlock stock={stock.data} />
        ) : stock.error ? (
          <ErrorText error={stock.error} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          <CharacterTabs groups={[{ label: "NPC", tabs: [{ to: `/characters/${c.id}`, label: "Sheet", end: true }, ...downtimeTabs] }]} />
          <Routes>
            <Route index element={<SheetTab character={c} mine={false} readOnly />} />
            {downtimeRoutes}
            <Route path="*" element={loading ? <Loading /> : <NotOpenHere name={c.name} to={`/characters/${c.id}`} />} />
          </Routes>
        </>
      )}
    </>
  );
}

/**
 * For staff on another player's character: whose it is, and as whom they are looking. Where
 * the page has a trail (`trail`, #1345), as whom in its home troupe, the trail being the way
 * back. Where it has none, as whom in the troupe they came from (named by `?troupe=`, as the
 * log links), or else its home troupe, or the troupe it is asking to join, with the way back
 * there. Undefined while the trail is being worked out: no way back yet.
 */
function StaffView({ character: c, trail }: { character: CharacterOut; trail: Crumb[] | null | undefined }) {
  const [params] = useSearchParams();
  const custodianOn = useCustodianOn();
  const troupeId = (trail ? c.home_troupe_id : params.get("troupe")) ?? c.home_troupe_id ?? c.asking_troupe_id;
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId! } } })),
    enabled: !!troupeId,
  });
  const player = useQuery({
    queryKey: ["player", c.player_id],
    queryFn: () => unwrap(api.GET("/api/players/{user_id}", { params: { path: { user_id: c.player_id } } })),
  });
  const t = troupe.data;
  const custodian = custodianOn;
  if (!t || (!t.my_role && !custodian)) return null;
  // A character asking to make the troupe its home is waiting on Approvals; otherwise it is on the roster.
  const back = c.home_troupe_id !== t.id && c.asking_troupe_id === t.id ? "approvals" : "characters";
  return (
    <div
      role="note"
      aria-label="Viewing as staff"
      className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border border-gold/40 bg-gold/5 px-3 py-2 text-sm text-mist"
    >
      <span>
        <span className="text-parchment">Viewing as {t.my_role ? roleLabel(t.my_role).toLowerCase() : "custodian"}</span>
        {player.data && (
          <>
            {" "}
            · played by{" "}
            <Link to={`/players/${c.player_id}`} className="text-parchment hover:text-gold">
              {player.data.display_name}
            </Link>{" "}
            <AtHandle handle={player.data.handle} />
          </>
        )}
      </span>
      {trail === null && <BackLink label={t.name} to={`/troupes/${t.id}/${back}`} />}
    </div>
  );
}

/** The character's picture beside its name (the title's own space below moves out here).
 * On a phone the name keeps to one line, cut short if it must, to leave room for the page. */
function Header({ character, children }: { character: CharacterOut; children: ReactNode }) {
  return (
    <div className="mb-4 flex items-center gap-3 sm:mb-6 sm:gap-4">
      <CharacterPicture character={character} />
      <div className="min-w-0 flex-1 [&>div]:mb-0 max-sm:[&>div>div:first-child]:max-w-full max-sm:[&_h1]:truncate max-sm:[&>div]:gap-2">{children}</div>
    </div>
  );
}

/**
 * A character's tabs: on a phone one picker of them all, in their groups (#904),
 * an NPC's too (#1220); on a wider screen all in one row, as they fit.
 */
function CharacterTabs({ groups }: { groups: TabGroup[] }) {
  return (
    <>
      <SectionPicker label="Character tabs" groups={groups} className="mb-4 sm:hidden" />
      <div className="hidden sm:block">
        <Tabs tabs={groups.flatMap((g) => g.tabs)} />
      </div>
    </>
  );
}

/** The rules' entry for a choice; for the clan, with its in-clan disciplines as they
 * are for the character (a merit such as Infernal Acolyte can set them). */
function aboutChoice(t: SheetTraitOut, sheet: SheetOut | undefined, catalogue: CatalogueOut | undefined) {
  const entry = catalogue?.traits.find((c) => c.category === t.category && c.name === t.name);
  const own = t.category === "clan" ? sheet?.in_clan : null;
  if (!entry || !own) return entry;
  return { ...entry, in_clan: own.disciplines, in_clan_from: own.source, in_clan_page: own.page };
}

/** Who the character is, beside the name: splat, then the choices that define
 * them (clan, sect, archetype...) in sheet order. */
function Identity({ character, lead }: { character: CharacterOut; lead: string }) {
  const sheet = useQuery({
    queryKey: ["sheet", character.id],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/sheet", { params: { path: { character_id: character.id } } })),
  });
  const catalogue = useCharacterCatalogue(character);
  const named = useClanName();
  // Tapping the clan's name seven times opens the character's Jyhad card (#537).
  const taps = useSevenTaps(character.id);
  const choices = (sheet.data?.traits ?? []).filter((t) => t.rating === null);
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span className="capitalize">{lead}</span>
      {choices.map((t) => (
        <span key={t.id}>
          ·{" "}
          <span className="text-parchment/90" onClick={t.category === "clan" ? taps : undefined}>
            {named(choiceName(t))}
          </span>
          <ChoiceInfo choice={t} shown={named(choiceName(t))} about={aboutChoice(t, sheet.data, catalogue.data)} />
        </span>
      ))}
    </span>
  );
}
