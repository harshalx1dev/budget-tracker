import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "@/server/db";
import { listAccounts } from "@/server/services/ledger";
import { listCards } from "@/server/services/cards";
import { listExpected, listRecurring } from "@/server/services/commitments";
import { forecast, listGoals, safeToSpend } from "@/server/services/planner";
import { upcomingMaturities } from "@/server/services/savings";
import { getAutoEmi, listWishlist } from "@/server/services/wishlist";
import { emiTerms } from "@/lib/affordability";
import { isAssetType } from "@/lib/savings";
import { addMonths, shiftDays, todayISO } from "@/lib/dates";
import { cardPayDate, everydayFor, stretchOf, type Baseline, type Cycle, type PlanCard, type PlanEvent } from "@/lib/scenario";

const CYCLES = 4; // this one and the next three

/** Everything the month planner lays what-ifs over, from the same figures the rest of the app uses. */
export async function planBaseline(workspaceId: string, home: string) {
  const today = todayISO();
  const horizon = shiftDays(today, 200);
  const [accounts, cards, rules, expected, fc, goals, sts, wishlist, auto, maturities, [ws]] = await Promise.all([
    listAccounts(workspaceId), listCards(workspaceId), listRecurring(workspaceId), listExpected(workspaceId, shiftDays(today, -45), horizon),
    forecast(workspaceId, home, 6), listGoals(workspaceId), safeToSpend(workspaceId, home), listWishlist(workspaceId), getAutoEmi(workspaceId),
    upcomingMaturities(workspaceId, today, horizon),
    db.select({ buffer: schema.workspaces.bufferMinor }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)),
  ]);

  // Paydays come from the biggest monthly income; without one the planner goes by calendar month.
  const salary = rules.filter((r) => r.kind === "income" && r.frequency === "monthly" && r.intervalCount === 1).sort((a, b) => b.amountMinor - a.amountMinor)[0];
  const paydays = salary ? expected.filter((e) => e.sourceId === salary.id && e.status !== "paid" && e.dueOn > today).map((e) => e.dueOn).sort().slice(0, CYCLES) : [];
  const byPayday = paydays.length === CYCLES;
  const starts = byPayday ? [today, ...paydays] : [today, ...Array.from({ length: CYCLES }, (_, i) => addMonths(`${today.slice(0, 7)}-01`, i + 1))];
  const cycles: Cycle[] = starts.slice(0, CYCLES).map((start, i) => ({ start, end: shiftDays(starts[i + 1], -1) }));
  const last = cycles.at(-1)!.end;
  const span = { cycles, byPayday, today };

  // Only money that can actually be paid out: cards with dates are paid on their due dates instead.
  const dated: PlanCard[] = cards.filter((c) => c.bill && c.currency === home).map((c) => ({ id: c.id, name: c.name, statementDay: c.statementDay!, dueDay: c.dueDay!, availableMinor: c.limitMinor === null ? null : c.limitMinor - c.usedMinor }));
  const datedIds = new Set(dated.map((c) => c.id));
  const startMinor = accounts.filter((a) => a.currency === home && !isAssetType(a.type) && (!datedIds.has(a.id) || a.balanceMinor > 0)).reduce((s, a) => s + a.balanceMinor, 0);

  const events: PlanEvent[] = [];
  for (const e of expected) {
    if (e.status === "paid") continue;
    // late bills are still owed and fall due now; late income is not counted on
    if (e.dueOn < today && e.kind === "income") continue;
    const when = e.dueOn < today ? today : e.dueOn;
    const card = e.kind === "expense" ? dated.find((c) => c.id === e.accountId) : undefined;
    const date = card ? cardPayDate(card, when) : when;
    if (stretchOf(span, date, Boolean(card)) < 0) continue;
    events.push({ key: e.key, name: e.name, date, kind: e.kind, amountMinor: e.amountMinor, type: e.sourceKind, sourceId: e.sourceId, dueOn: e.dueOn, late: e.dueOn < today, ...(card ? { chargedOn: when, cardName: card.name } : {}) });
  }
  for (const c of cards) {
    if (!c.bill || c.currency !== home) continue;
    const bills = [
      { amount: c.bill.toPay, date: c.bill.dueOn < today ? today : c.bill.dueOn, due: c.bill.dueOn, name: `${c.name} bill` },
      // spent since the last bill, so it is paid with the next one
      { amount: c.bill.unbilled, date: cardPayDate({ statementDay: c.statementDay!, dueDay: c.dueDay! }, today), due: "", name: `${c.name} next bill, so far` },
    ];
    for (const [i, b] of bills.entries()) if (b.amount > 0 && stretchOf(span, b.date, true) >= 0) events.push({ key: `card-${c.id}-${i}`, name: b.name, date: b.date, kind: "expense", amountMinor: b.amount, type: "card", sourceId: c.id, dueOn: b.due || b.date, late: Boolean(b.due) && b.due < today });
  }
  for (const m of maturities) if (m.maturityOn <= last) events.push({ key: `fd-${m.id}`, name: `${m.name} matures`, date: m.maturityOn < today ? today : m.maturityOn, kind: "income", amountMinor: m.maturityMinor, type: "deposit", sourceId: m.id, dueOn: m.maturityOn });
  events.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

  // The forecast's day-to-day figure per month (the first month's covers only the days left), spread by day.
  const months = fc.rows.map((r, i) => {
    const days = new Date(Date.UTC(+r.month.slice(0, 4), +r.month.slice(5, 7), 0)).getUTCDate();
    return { month: r.month, amountMinor: r.variable, days: i === 0 ? days - Number(today.slice(8)) + 1 : days };
  });
  const everyday = cycles.map((c) => everydayFor(c, months));

  // Money that should still be there: kept aside, held for goals now, and what fixed goals take each later cycle.
  const monthlyFixed = goals.reduce((s, g) => s + (g.fixed ? (g.requiredMonthly ?? 0) : 0), 0);
  const held = cycles.map((_, i) => ws.buffer + sts.goalSetAside + monthlyFixed * i);

  const items = wishlist.filter((i) => (i.status === "wanted" || i.status === "planned") && i.quantity > i.boughtCount).map((i) => {
    const t = emiTerms({ amountMinor: i.remainingMinor, downMinor: i.downPaymentMinor, tenure: i.emiTenureMonths, ratePct: i.emiRatePct === null ? null : Number(i.emiRatePct) }, auto);
    return { id: i.id, title: i.title, priceMinor: i.priceMinor, left: i.quantity - i.boughtCount, emi: t ? { downMinor: t.downMinor, tenure: t.tenure, ratePct: t.ratePct } : null };
  });

  // What has already happened since the last payday: counted in the balance, so shown but never subtracted again.
  const done = expected.filter((e) => e.status === "paid" && e.dueOn >= sts.monthly.cycleStart && e.dueOn <= cycles[0].end)
    .map((e) => ({ key: e.key, name: e.name, date: e.dueOn, kind: e.kind, amountMinor: e.actualMinor ?? e.amountMinor }));
  // Income whose day has passed without being received is not counted on, but can still be marked.
  const missed: PlanEvent[] = expected.filter((e) => e.status !== "paid" && e.kind === "income" && e.dueOn < today)
    .map((e) => ({ key: e.key, name: e.name, date: e.dueOn, kind: e.kind, amountMinor: e.amountMinor, type: e.sourceKind, sourceId: e.sourceId, dueOn: e.dueOn }));
  const base: Baseline = { today, byPayday, startMinor, cycles, events, everyday, held, items, cards: dated, missed, basis: fc.hasBudgets ? "budgets" : everyday.some((v) => v > 0) ? "recent" : "none" };
  return { base, done };
}
