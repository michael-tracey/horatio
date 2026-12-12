import { Navigate, Route, Routes, useLocation } from "react-router";
import { Loading, PageTitle, Tabs } from "../../components/ui";
import { NeedsAccess, SwitchOnButton } from "../../components/CustodianAccess";
import { BackLink } from "../../components/BackLink";
import { useMe } from "../../hooks";
import { AuditTab } from "./AuditTab";
import { BackupsTab } from "./BackupsTab";
import { BlogPages } from "./BlogPages";
import { useBlogQueue } from "./BlogTab";
import { BoonImportTab } from "./BoonImportTab";
import { ClanLogosTab } from "./ClanLogosTab";
import { PeopleTab } from "./PeopleTab";
import { SiteTab } from "./SiteTab";
import { ToolsTab } from "./ToolsTab";
import { TroupeManagementTab } from "./TroupeManagementTab";
import { useTroupeRequests } from "./TroupeRequestsTab";
import { YorickImportTab } from "./YorickImportTab";

/** What only the custodian can do, in one place. Anyone else is sent away. Its upkeep
 * works with custodian access off; what could give the custodian an edge as a player
 * asks to switch it on where it is (#1320), or from the button over its menu (#1445). */
export function CustodianPage() {
  const me = useMe();
  const custodian = !!me.data?.is_custodian;
  const requests = useTroupeRequests(custodian);
  const blog = useBlogQueue(custodian);
  if (me.isPending) return <Loading />;
  if (!custodian) return <Navigate to="/characters" replace />;

  return (
    <>
      {/* Over its menu, while custodian access is off (#1445). */}
      <PageTitle subtitle="Looking after Horatio as a whole: its people, its troupes and its data." actions={<SwitchOnButton />}>
        Custodian
      </PageTitle>
      <Tabs
        tabs={[
          { to: "/custodian/people", label: "People" },
          { to: "/custodian/troupe-management", label: "Troupe management", count: requests.data?.filter((r) => r.status === "pending").length ?? 0 },
          { to: "/custodian/blog", label: "Blog", count: blog.data?.waiting.length ?? 0 },
          { to: "/custodian/clan-logos", label: "Clan logos" },
          { to: "/custodian/backups", label: "Backups" },
          { to: "/custodian/audit", label: "Audit" },
          { to: "/custodian/site", label: "Site" },
          { to: "/custodian/tools", label: "Tools" },
        ]}
      />
      <Routes>
        <Route index element={<Navigate to="people" replace />} />
        <Route path="people" element={<PeopleTab />} />
        <Route path="troupe-management" element={<TroupeManagementTab />} />
        {/* Their own tabs until #759; old links land on their sections. */}
        <Route path="troupe-requests" element={<Navigate to="/custodian/troupe-management#requests" replace />} />
        <Route path="archived-troupes" element={<Navigate to="/custodian/troupe-management#archived" replace />} />
        <Route path="blog/*" element={<BlogPages />} />
        <Route path="clan-logos" element={<ClanLogosTab />} />
        {/* Moved under Tools (#758); old links, with their ?troupe=, still land there. */}
        <Route path="yorick-import" element={<ToYorickImport />} />
        <Route path="backups" element={<BackupsTab />} />
        <Route
          path="audit"
          element={
            <NeedsAccess what="The audit log" as="card">
              <AuditTab />
            </NeedsAccess>
          }
        />
        <Route path="site" element={<SiteTab />} />
        {/* Their own tabs until #790; old links land on Site. */}
        <Route path="settings" element={<Navigate to="/custodian/site" replace />} />
        <Route path="system" element={<Navigate to="/custodian/site" replace />} />
        <Route path="tools" element={<ToolsTab />} />
        <Route
          path="tools/yorick-import"
          element={
            <>
              <BackLink label="Tools" to="/custodian/tools" className="mb-3" />
              <NeedsAccess what="Importing a troupe's characters" as="card">
                <YorickImportTab />
              </NeedsAccess>
            </>
          }
        />
        <Route
          path="tools/boon-import"
          element={
            <>
              <BackLink label="Tools" to="/custodian/tools" className="mb-3" />
              <NeedsAccess what="Importing a troupe's boons" as="card">
                <BoonImportTab />
              </NeedsAccess>
            </>
          }
        />
      </Routes>
    </>
  );
}

/** The import's old address, sent on to its place under Tools with its query kept. */
function ToYorickImport() {
  const { search } = useLocation();
  return <Navigate to={`/custodian/tools/yorick-import${search}`} replace />;
}
