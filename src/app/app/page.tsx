import { Suspense } from "react";
import { ArrowDownLeft, ArrowUpRight, Landmark, ShieldCheck } from "lucide-react";
import { FreeToSpend, FreeToSpendWorking } from "@/components/free-to-spend";
import { SetupSteps } from "@/components/setup-steps";
import { listLoans, listRecurring } from "@/server/services/commitments";
import { PageSkeleton } from "@/components/page-skeleton";
import { requireWorkspace } from "@/server/session";
import { safeToSpend } from "@/server/services/planner";
import { AiButton } from "@/components/ai-bits";
import { summariseMonthAction } from "@/app/app/ai-actions";
import { hasKey } from "@/server/ai/gateway";
import { getSummary } from "@/server/services/ai-features";
import { listAccounts, listCategories, listTransactions } from "@/server/services/ledger";
import { formatMinor } from "@/lib/money";
import { inHand } from "@/lib/savings";
import { formatDay, thisMonth } from "@/lib/dates";
import { QuickAddBar } from "@/components/quick-add-bar";
import { TransactionForm } from "@/components/transaction-form";
import { LedgerTable } from "@/components/ledger-table";
import { OverviewPanels } from "@/components/overview-panels";

async function OverviewLoader() {
  const { user, workspace } = await requireWorkspace();
  const home = workspace.homeCurrency;
  const [accounts, categories, recent, sts, key, summary, rules, loans] = await Promise.all([
    listAccounts(workspace.id),
    listCategories(workspace.id),
    listTransactions(workspace.id, 8),
    safeToSpend(workspace.id, home),
    hasKey(user.id),
    getSummary(workspace.id, "month", thisMonth()),
    listRecurring(workspace.id),
    listLoans(workspace.id),
  ]);
  // Balances are summed only for accounts in the home currency; others need FX rates (later phase).
  const hand = inHand(accounts, home);
  const hasForeign = accounts.some((a) => a.currency !== home);
  const steps = [
    { done: hand.money !== 0 || hand.owedOnCards !== 0 || accounts.length > 1, title: "Add your accounts and what is in them", why: "Bank, cash, cards and wallets.", href: "/app/accounts" },
    { done: rules.some((r) => r.kind === "income"), title: "Tell it when your salary arrives", why: "So it can count down to payday.", href: "/app/accounts#income" },
    { done: loans.length > 0 || rules.some((r) => r.kind === "expense"), title: "Add rent, EMIs and subscriptions", why: "These are held back before anything is called free.", href: "/app/plan/commitments", none: "I have none" },
  ];
  const setting = steps.some((st) => !st.done);
  // With nothing entered yet, a wall of zeros says less than the three steps do.
  const empty = setting && recent.length === 0 && hand.money === 0 && hand.owedOnCards === 0;
  const since = sts.monthly.fromPayday ? `since ${formatDay(sts.monthly.cycleStart)}` : "this month";
  const whole = (v: number) => formatMinor(v, home, { whole: true });

  return (
    <div className="settle stack">
      <h1>Overview</h1>
      {setting && <SetupSteps steps={steps} />}
      {!empty && <>
      <section className="stats" aria-label="Summary">
        <div className="stat stat--hero well well--cloth">
          <div className="stat__top"><p className="label">Free to spend</p><span className="stat__icon"><ShieldCheck size={18} aria-hidden /></span></div>
          <FreeToSpend sts={sts} home={home} inHandMinor={hand.money} />
        </div>
        <div className="stat well">
          <div className="stat__top"><p className="label">In bank and cash</p><span className="stat__icon"><Landmark size={18} aria-hidden /></span></div>
          <p className="figure">{whole(hand.money)}</p>
          {hand.owedOnCards > 0 && <p className="label">{whole(hand.owedOnCards)} owed on cards</p>}
        </div>
        <div className="stat well" data-tone="in">
          <div className="stat__top"><p className="label">Money in {since}</p><span className="stat__icon"><ArrowDownLeft size={18} aria-hidden /></span></div>
          <p className="figure">{formatMinor(sts.monthly.income, home, { whole: true })}</p>
        </div>
        <div className="stat well" data-tone="out">
          <div className="stat__top"><p className="label">Spent {since}</p><span className="stat__icon"><ArrowUpRight size={18} aria-hidden /></span></div>
          <p className="figure">{formatMinor(sts.monthly.spent + sts.monthly.cardPaid, home, { whole: true })}</p>
          {sts.monthly.onCardsLater > 0 && <p className="label">Plus {whole(sts.monthly.onCardsLater)} on cards, paid by a later salary</p>}
        </div>
      </section>
      <FreeToSpendWorking sts={sts} home={home} inHandMinor={hand.money} />
      </>}
      {/* the panels read the long forecast, so the headline above does not wait for them */}
      {!empty && <Suspense fallback={<div className="panels"><div className="well panel panel--loading" data-wide /></div>}><OverviewPanels workspaceId={workspace.id} home={home} /></Suspense>}
      {hasForeign && <p className="label">Totals count {home} accounts only until exchange rates arrive.</p>}
      <section aria-labelledby="add-h" className="stack-sm">
        <h2 id="add-h">Quick add</h2>
        <QuickAddBar />
        <details className="more">
          <summary className="btn btn--secondary">Full form</summary>
        <TransactionForm accounts={accounts} categories={categories} homeCurrency={home} />
        </details>
      </section>
      {(key || summary) && (
        <section className="well stack-sm" style={{ padding: "var(--space-lg)" }} aria-labelledby="sum-h">
          <h2 id="sum-h">This month in words</h2>
          {summary ? <p className="prose-ai">{summary.body}</p> : <p className="label">A short AI write-up of how the month is going, built from your own totals.</p>}
          <AiButton label={summary ? "Refresh" : "Write this month up"} run={summariseMonthAction} enabled={Boolean(key)} />
        </section>
      )}
      <section className="well" aria-labelledby="ledger-h">
        <h2 id="ledger-h" className="well__head">Recent</h2>
        <LedgerTable rows={recent} categories={categories} accounts={accounts} empty="Add your first entry above. Income and spending land here, newest first." />
      </section>
    </div>
  );
}

export default function Overview() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OverviewLoader />
    </Suspense>
  );
}
