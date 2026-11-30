import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { IncomeSection } from "@/components/income-section";
import { requireWorkspace } from "@/server/session";

export const metadata = { title: "Income" };

async function IncomeLoader() {
  const { workspace } = await requireWorkspace();
  return (
    <div className="settle stack">
      <h1>Income</h1>
      <IncomeSection workspaceId={workspace.id} home={workspace.homeCurrency} />
    </div>
  );
}

export default function Income() {
  return <Suspense fallback={<PageSkeleton />}><IncomeLoader /></Suspense>;
}
