import { useState } from "react";
import type { CycleOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { LinkButton } from "../../components/LinkButton";
import { Card } from "../../components/ui";
import { markdownHref, printPath } from "./cycleArchive";

/**
 * The cycle's archive to keep (#1430): a Markdown file, or its print view to print or
 * save as a PDF, for the cycle's storytellers and assistant storytellers. Unanswered
 * actions are in it, marked Waiting, unless they untick them; then the archive says
 * how many it left out.
 */
export function ExportCard({ cycle }: { cycle: CycleOut }) {
  const [include, setInclude] = useState(true);
  return (
    <Card title="Export">
      <p className="text-sm text-mist">Every character's actions and the responses to them, to keep or to share with your staff.</p>
      <Checkbox
        className="mt-2"
        label="Include unanswered actions"
        hint={include ? "Each shows as Waiting." : "They're left out, and the export says how many."}
        checked={include}
        onChange={setInclude}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <LinkButton variant="secondary" href={markdownHref(cycle.id, include)} download>
          Download Markdown
        </LinkButton>
        <LinkButton variant="secondary" to={printPath(cycle.id, include)}>
          Print or save as PDF
        </LinkButton>
      </div>
    </Card>
  );
}
