import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { ClanDerangementOut } from "../../api/types";
import { useClanName } from "../../components/ClanNames";
import { Card } from "../../components/ui";
import { useLoaded } from "../../loaded";

/** "Named for the Malkavian weakness: Phobia: water.", or that it isn't yet. */
export function namedLine(c: Pick<ClanDerangementOut, "weakness" | "named">): string {
  return c.named ? `Named for the ${c.weakness}: ${c.named}.` : `Not yet named for the ${c.weakness}.`;
}

/**
 * The troupe's Malkavians and Ravnos whose Derangement flaw may really be their clan's
 * (#1218). The clan weakness gives them a derangement with no flaw XP (pp. 57, 76), so a
 * flaw that is the same one gave XP it shouldn't have. Listed while the clan's
 * derangement isn't named yet, or a flaw is named the same; nothing shows with none.
 * On Approvals, where staff review characters.
 */
export function ClanDerangements({ troupeId }: { troupeId: string }) {
  const named = useClanName();
  const found = useQuery({
    queryKey: ["clan-derangements", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/clan-derangements", { params: { path: { troupe_id: troupeId } } })),
  });
  const loaded = useLoaded(found);
  if (loaded.instead) return found.isPending ? null : loaded.instead;
  if (!loaded.data.length) return null;
  return (
    <Card title="Derangement flaws to check" className="mb-4">
      <p className="mb-2 text-sm text-mist">
        Their clan weakness gives them a derangement with no flaw XP (pp. 57, 76). If their Derangement flaw is that one, it gave them XP it shouldn't have.
      </p>
      <ul aria-label="Derangement flaws to check" className="flex flex-col divide-y divide-ash text-sm">
        {loaded.data.map((c) => (
          <li key={c.character_id} className="py-2">
            <Link to={`/characters/${c.character_id}`} className="text-parchment hover:underline">
              {c.character_name}
            </Link>
            <span className="text-mist"> · {named(c.clan)}</span>
            <span className="block text-mist">
              Derangement {c.flaws.length > 1 ? "flaws" : "flaw"}: {c.flaws.join(", ")}. {named(namedLine(c))}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
