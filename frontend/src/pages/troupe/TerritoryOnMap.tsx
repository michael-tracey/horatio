import { useState } from "react";
import type { ListedTerritoryOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { LinkButton } from "../../components/LinkButton";
import { Button } from "../../components/ui";
import { drawTerritoryLink, showTerritoryLink } from "../maps/territoryLinks";

/**
 * A territory's way to the map, on its row of the list (#1623): Show on the map, or that it
 * isn't drawn yet, with Draw it for staff. Nothing where the troupe has no map that can be
 * drawn: the API gives only the maps, and the shapes, this person can be shown.
 */
export function TerritoryOnMap({ territory: t, troupeId }: { territory: ListedTerritoryOut; troupeId: string }) {
  if (t.shown_on.length > 0)
    return <ToMap label="Show on the map" name={`Show ${t.name} on the map`} ask={`Show ${t.name} on which map?`} maps={t.shown_on} to={(map) => showTerritoryLink(troupeId, map, t.id)} />;
  if (!t.undrawn) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span className="text-mist">Not drawn on the map.</span>
      {t.draw_on.length > 0 && <ToMap label="Draw it" name={`Draw it on the map: ${t.name}`} ask={`Draw ${t.name} on which map?`} maps={t.draw_on} to={(map) => drawTerritoryLink(troupeId, map, t.id)} />}
    </span>
  );
}

// Its words in line with the row's, clear of the button's own padding.
const plain = "min-h-11 -ml-4";

/** A link to the one map, or a button that asks which of several. */
function ToMap({ label, name, ask, maps, to }: { label: string; name: string; ask: string; maps: ListedTerritoryOut["shown_on"]; to: (mapId: string) => string }) {
  const [asking, setAsking] = useState(false);
  if (maps.length === 1)
    return (
      <LinkButton variant="ghost" className={plain} aria-label={name} to={to(maps[0]!.id)}>
        {label}
      </LinkButton>
    );
  return (
    <>
      <Button variant="ghost" className={plain} aria-label={name} aria-haspopup="dialog" onClick={() => setAsking(true)}>
        {label}
      </Button>
      <Dialog title={ask} open={asking} onClose={() => setAsking(false)}>
        <ul className="flex flex-col gap-2">
          {maps.map((m) => (
            <li key={m.id}>
              <LinkButton variant="secondary" className="min-h-11 w-full" to={to(m.id)}>
                {m.name}
              </LinkButton>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
