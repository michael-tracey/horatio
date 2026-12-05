import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import { BOND_PAGE, levelName, levelText } from "../../bonds";
import { InfoButton } from "../../components/InfoButton";
import { Button, Card, Empty } from "../../components/ui";
import { BondReportList, ReportDrinkForm, ReportMeetingForm } from "./BondReports";
import { useVinculum, VinculumPart } from "./VinculumPart";

/**
 * The character's blood bonds still felt, as the viewer may know them: those it is
 * bound by, with what each does, and those bound to it that its player has been told
 * of. Running staff see every one, with a link to the troupe's Bonds screen. Where the
 * troupe lets players report drinks (#661), its player reports one here, and sees the
 * drinks they reported and those waiting on them to confirm. Shown only when there is
 * something to show, and never while the troupe doesn't track bonds.
 */
export function BondsCard({ characterId, name, mine }: { characterId: string; name: string; mine: boolean }) {
  const bonds = useQuery({
    queryKey: ["bonds", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/bonds", { params: { path: { character_id: characterId } } })),
    retry: false,
  });
  const vinculum = useVinculum(characterId).data;
  const [reporting, setReporting] = useState(false);
  const [meeting, setMeeting] = useState<string | null>(null);
  const b = bonds.data;
  const reports = b?.reports ?? [];
  const troupes = b?.report_to ?? [];
  const setting = troupes[0]?.setting ?? null;
  // A lesser bond ends after months apart (#665): its player logs a meeting the
  // storytellers wouldn't know of, such as one in a downtime.
  function meetingButton(bondId: string, other: string, canMeet: boolean) {
    if (!canMeet) return null;
    if (meeting === bondId)
      return <ReportMeetingForm characterId={characterId} bondId={bondId} name={name} other={other} setting={setting} onDone={() => setMeeting(null)} />;
    return (
      <button type="button" className="block text-xs text-mist underline hover:text-parchment" onClick={() => setMeeting(bondId)}>
        Log a meeting with {other}
      </button>
    );
  }
  // The Vinculum (#666) shows here too, for a character in a Sabbat troupe, and for
  // staff, an NPC in a troupe's staff-only log for its NPCs (#1264).
  const sabbat = !!vinculum && (vinculum.ratings.length > 0 || vinculum.report_to.length > 0 || vinculum.reports.length > 0);
  if (!b || (b.bound_to.length === 0 && b.bound_by.length === 0 && !b.manage_troupe_id && reports.length === 0 && troupes.length === 0 && !sabbat))
    return null;
  return (
    <Card
      dense
      title="Blood bonds"
      info={
        <InfoButton label="About blood bonds">
          <span className="block">
            Drinking a vampire&apos;s blood on separate nights binds the drinker to them: a first drink, a second, then a full bond, which wipes away every
            lesser bond.
          </span>
          <span className="mt-1 block text-mist">{BOND_PAGE}</span>
        </InfoButton>
      }
    >
      {b.bound_to.length > 0 && (
        <ul aria-label="Bound to" className="flex flex-col gap-2 text-sm">
          {b.bound_to.map((bond) => {
            const text = levelText(bond.level);
            return (
              <li key={bond.id}>
                <span className="text-parchment">Bound to {bond.name}</span>
                <span className="block">{text.line}</span>
                <span className="block text-xs text-mist">{text.effect}</span>
                {bond.weakness && <span className="block text-xs text-mist">{bond.weakness}</span>}
                {meetingButton(bond.id, bond.name, bond.can_meet ?? false)}
              </li>
            );
          })}
        </ul>
      )}
      {b.bound_by.length > 0 && (
        <div className={b.bound_to.length > 0 ? "mt-3 border-t border-ash pt-2" : ""}>
          <p className="text-xs tracking-wide text-mist uppercase">{mine ? "Bound to you" : `Bound to ${name}`}</p>
          <ul aria-label={mine ? "Bound to you" : `Bound to ${name}`} className="mt-1 flex flex-col gap-1 text-sm">
            {b.bound_by.map((bond) => (
              <li key={bond.id}>
                {bond.name}: <span className="text-mist">{levelName(bond.level).toLowerCase()}</span>
                {bond.weakness && <span className="block text-xs text-mist">{bond.weakness}</span>}
                {meetingButton(bond.id, bond.name, bond.can_meet ?? false)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {b.bound_to.length === 0 && b.bound_by.length === 0 && <Empty>No blood bonds recorded.</Empty>}
      {reports.length > 0 && (
        <div className="mt-3 border-t border-ash pt-2">
          <p className="mb-1 text-xs tracking-wide text-mist uppercase">Drinks reported</p>
          <BondReportList characterId={characterId} reports={reports} />
        </div>
      )}
      {troupes.length > 0 && (
        <div className="mt-3">
          {reporting ? (
            <ReportDrinkForm characterId={characterId} name={name} troupes={troupes} onDone={() => setReporting(false)} />
          ) : (
            <Button variant="secondary" onClick={() => setReporting(true)}>
              Report a drink
            </Button>
          )}
        </div>
      )}
      <VinculumPart characterId={characterId} name={name} />
      {b.manage_troupe_id && (
        <p className="mt-2 text-sm">
          <Link to={`/troupes/${b.manage_troupe_id}/bonds`} className="text-mist underline hover:text-parchment">
            Bonds screen
          </Link>
        </p>
      )}
    </Card>
  );
}
