import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { Card } from "../../components/ui";
import { useDates } from "../../dates";
import { usesText } from "../../production";

/**
 * Who holds whose blood (#1374): Blood of a character made with a Produce action and held by
 * the troupe's home characters, with its points and when it spoils. Nothing shows while none
 * is held.
 */
export function BloodHeld({ troupeId }: { troupeId: string }) {
  const dates = useDates();
  const held = useQuery({
    queryKey: ["blood-held", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/blood-held", { params: { path: { troupe_id: troupeId } } })),
  });
  if (!held.data?.length) return null;
  return (
    <Card title="Who holds whose blood">
      <ul aria-label="Who holds whose blood" className="flex flex-col divide-y divide-ash text-sm">
        {held.data.map((b) => (
          <li key={b.item_id} className="py-1">
            <span className="text-parchment">{b.holder_name}</span> holds the blood of <span className="text-gold">{b.blood_of_name || "someone"}</span>
            <span className="text-mist">
              {b.points != null && ` · ${usesText(b.points, "point")}`}
              {b.spoils_on && ` · spoils at the end of ${dates.day(b.spoils_on)}`}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
