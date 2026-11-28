import { Suspense } from "react";
import Link from "next/link";
import { PageSkeleton } from "@/components/page-skeleton";
import { MonthPlanner } from "@/components/month-planner";
import { requireWorkspace } from "@/server/session";
import { planBaseline } from "@/server/services/month-plan";

export const metadata = { title: "Month planner" };

async function MonthLoader() {
  const { workspace } = await requireWorkspace();
  const home = workspace.homeCurrency;
  const plan = await planBaseline(workspace.id, home);

  return (
    <div className="settle stack">
      <h1>Month planner</h1>
      <p className="label">
        {plan.base.byPayday ? "This stretch and the next three, salary to salary. Each figure is what is left just before the next salary."
          : <>This month and the next three. <Link href="/app/accounts#income" className="link">Add your salary</Link> to plan from payday to payday.</>}
      </p>
      <MonthPlanner {...plan} home={home} storeKey={`budggyy-plan-${workspace.id}`} />
    </div>
  );
}

export default function Month() {
  return <Suspense fallback={<PageSkeleton />}><MonthLoader /></Suspense>;
}
