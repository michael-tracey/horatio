import { lazy, Suspense, type ReactNode } from "react";
import { Route, Routes } from "react-router";
import { SubPageTrail } from "../../components/Breadcrumb";
import { Loading, PageTabs } from "../../components/ui";
import { bondsCrumbs } from "./bondWeb";
import { BondsTab } from "./BondsTab";

// The web draws with d3, which only it loads (#706, #708).
const BondWeb = lazy(() => import("./BondWeb").then((m) => ({ default: m.BondWeb })));

/** The troupe's blood bonds, for its running staff: the list, and the same bonds as a web
 * (#708), with the trail back to Bonds above it (#1344). `settings` is the tab's "Settings ›" link into Setup (#1515). */
export function BondsPages({ troupeId, troupeName, settings }: { troupeId: string; troupeName: string; settings?: ReactNode }) {
  const base = `/troupes/${troupeId}/bonds`;
  return (
    <>
      <SubPageTrail crumbs={bondsCrumbs(troupeId, troupeName)} />
      {settings}
      <PageTabs
        label="Blood bonds"
        tabs={[
          { to: base, label: "Bonds", end: true },
          { to: `${base}/web`, label: "Web" },
        ]}
      />
      <Routes>
        <Route index element={<BondsTab troupeId={troupeId} />} />
        <Route
          path="web"
          element={
            <Suspense fallback={<Loading />}>
              <BondWeb troupeId={troupeId} />
            </Suspense>
          }
        />
      </Routes>
    </>
  );
}
