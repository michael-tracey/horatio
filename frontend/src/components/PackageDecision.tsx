import { Link } from "react-router";
import { api, unwrap } from "../api/client";
import type { PackageOut, WorkItemOut } from "../api/types";
import { useAction } from "../hooks";
import { Badge, Button, ErrorText } from "./ui";

/**
 * A Send a package action beside its response (#1497): who it goes to, its subject and what it
 * encloses, the letter being the answer above. The storytellers accept it, sending the letter to go
 * out as the troupe delivers letters, what it encloses moving as it is delivered; or refuse it,
 * sending nothing. Once decided, it says where what it encloses stands.
 */
export function PackageDecision({ item, package: p }: { item: WorkItemOut; package: PackageOut }) {
  const decide = useAction((decision: "accepted" | "refused") =>
    unwrap(api.POST("/api/responses/{response_id}/package", { params: { path: { response_id: item.id } }, body: { decision } })),
  );
  return (
    <section aria-label={`Send a package: ${p.subject || "no subject"}`} className="flex flex-col gap-1 rounded-md border border-ash p-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-gold">A package to {p.to_name ?? "nobody chosen"}</span>
        {p.decision && <Badge tone={p.decision === "accepted" ? "gold" : "mist"}>{p.decision === "accepted" ? "Accepted" : "Refused"}</Badge>}
      </p>
      <p className="text-mist">
        Subject: {p.subject ? `“${p.subject}”` : "none given"}. Enclosed: {p.enclosed ?? "nothing it holds now"}.
      </p>
      {p.letter_id && (
        <p>
          <Link to={`/letters/${p.letter_id}`} className="underline hover:text-parchment">
            The letter
          </Link>
          {p.where && <span className="text-mist"> · {p.where}</span>}
        </p>
      )}
      {p.can_decide && (
        <div className="mt-2 flex flex-col gap-2 border-t border-ash pt-2">
          <p className="text-xs text-mist">Accepted, the letter goes out as the troupe delivers letters, and what it encloses moves when it's delivered. Refused, nothing is sent.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={decide.isPending || !p.to_name || !p.enclosed} onClick={() => decide.mutate("accepted")}>
              Accept the package
            </Button>
            <Button type="button" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate("refused")}>
              Refuse it
            </Button>
          </div>
          <ErrorText error={decide.error} />
        </div>
      )}
    </section>
  );
}
