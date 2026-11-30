import "server-only";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/server/db";
import { listAccounts, listCategories } from "@/server/services/ledger";
import { listPending, listRules } from "@/server/services/capture";
import { listCards } from "@/server/services/cards";
import { getLoan, listLoans, listRecurring, loanSchedule } from "@/server/services/commitments";
import { listGoals } from "@/server/services/planner";
import { getAutoEmi } from "@/server/services/wishlist";
import { monthlyTotals, spendingByCategory, topPayees } from "@/server/services/reports";
import { planBaseline } from "@/server/services/month-plan";
import { applyScenario, EMPTY, eventStretch, type Scenario } from "@/lib/scenario";
import { thisMonth } from "@/lib/dates";
import { clip, context, id, money, register } from "./shared";
import { ToolError } from "./tool";
import type { McpAuth } from "./tokens";

/** Read tools beyond the overview set: the lists whose ids the editing tools need, and the month planner. */
export function addReadTools(server: McpServer, auth: McpAuth) {
  const { ws, home, toMajor, toMinor, account, own } = context(auth);
  const tool = register(server, auth);
  const names = async () => {
    const [a, c] = await Promise.all([listAccounts(ws), listCategories(ws)]);
    return { account: (x: string | null) => a.find((y) => y.id === x)?.name ?? null, category: (x: string | null) => c.find((y) => y.id === x)?.name ?? null };
  };

  tool({ name: "list_inbox", title: "Entries waiting for a category", scope: "read", input: {}, description: "Entries that still need a category, with their ids." },
    async () => (await listPending(ws)).slice(0, 100).map((t) => ({ id: t.id, date: t.occurredOn, kind: t.kind, amount: toMajor(t.amountMinor, t.currency), payee: clip(t.payee, 80), bankDescription: clip(t.rawNarration, 120), account: t.account })));

  tool({ name: "list_recurring", title: "Recurring incomes and expenses", scope: "read", input: {}, description: "The repeating items themselves (salary, rent, subscriptions, SIPs), with ids. list_commitments shows their individual due dates." },
    async () => {
      const n = await names();
      return (await listRecurring(ws)).map((r) => ({ id: r.id, name: clip(r.name, 80), kind: r.kind, amount: toMajor(r.amountMinor), frequency: r.frequency, every: r.intervalCount, startOn: r.startOn, endOn: r.endOn, times: r.maxCount, onLastDayOfMonth: r.anchor === "month_end", weekendShift: r.weekendShift, account: n.account(r.accountId), category: n.category(r.categoryId), savedInto: n.account(r.transferToAccountId), matchText: clip(r.matchPattern, 80) }));
    });

  tool({ name: "list_loans", title: "Loans and EMIs", scope: "read", input: {}, description: "Active loans with their ids." },
    async () => {
      const n = await names();
      return (await listLoans(ws)).map((l) => ({ id: l.id, name: clip(l.name, 80), lender: clip(l.lender, 80), emi: toMajor(l.emiMinor), firstDueOn: l.firstDueOn, instalments: l.instalments, principal: l.principalMinor === null ? null : toMajor(l.principalMinor), yearlyRatePercent: l.annualRatePct === null ? null : Number(l.annualRatePct), account: n.account(l.accountId) }));
    });

  tool({ name: "get_loan", title: "One loan with its schedule", scope: "read", input: { loanId: id }, description: "A loan's payment schedule and the changes recorded on it (with ids)." },
    async (a) => {
      const found = await getLoan(ws, a.loanId);
      if (!found) throw new ToolError("Loan not found");
      return {
        name: clip(found.loan.name, 80),
        changes: found.revisions.map((r) => ({ id: r.id, kind: r.kind, from: r.effectiveOn, emi: r.emiMinor === null ? null : toMajor(r.emiMinor), yearlyRatePercent: r.ratePct === null ? null : Number(r.ratePct), prepaid: r.amountMinor === null ? null : toMajor(r.amountMinor), note: clip(r.note, 120) })),
        schedule: loanSchedule(found.loan, found.revisions).rows.map((r) => ({ due: r.dueOn, ...Object.fromEntries(Object.entries(r).filter(([k, v]) => k.endsWith("Minor") && typeof v === "number").map(([k, v]) => [k.replace(/Minor$/, ""), toMajor(v as number)])) })),
      };
    });

  tool({ name: "list_goals", title: "Savings goals", scope: "read", input: {}, description: "Goals with ids, what is saved, and what each needs per month." },
    async () => {
      const n = await names();
      return (await listGoals(ws)).map((g) => ({ id: g.id, name: clip(g.name, 80), target: toMajor(g.targetMinor), saved: toMajor(g.saved), targetDate: g.targetDate, fixed: g.fixed, neededPerMonth: g.requiredMonthly === null ? null : toMajor(g.requiredMonthly), putAsideThisMonth: toMajor(g.contributedThisMonth), trackedBy: n.account(g.accountId) }));
    });

  tool({ name: "list_cards", title: "Credit cards and bills", scope: "read", input: {}, description: "Each credit card's bill and due days, what is to be paid, and its limit with what is still available." },
    async () => (await listCards(ws)).map((c) => ({ name: c.name, billDay: c.statementDay, dueDay: c.dueDay, owed: toMajor(c.usedMinor, c.currency), limit: c.limitMinor === null ? null : toMajor(c.limitMinor, c.currency), available: c.limitMinor === null ? null : toMajor(c.limitMinor - c.usedMinor, c.currency), bill: c.bill ? { billedOn: c.bill.statementOn, dueOn: c.bill.dueOn, toPay: toMajor(c.bill.toPay, c.currency), spentSinceBill: toMajor(c.bill.unbilled, c.currency), overdue: c.bill.overdue } : null })));

  tool({ name: "list_category_rules", title: "Auto-category rules", scope: "read", input: {}, description: "Rules that file entries into a category by payee text, with ids." },
    async () => (await listRules(ws)).map((r) => ({ id: r.id, text: clip(r.pattern, 80), category: r.category, learned: r.source === "learned" })));

  tool({ name: "get_spending", title: "Spending reports", scope: "read", input: { month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "use YYYY-MM").optional() }, description: "For a month: spending by category and the biggest payees, plus income and spending for the six months ending there." },
    async (a) => {
      const month = a.month ?? thisMonth();
      const [totals, cats, payees] = await Promise.all([monthlyTotals(ws, home, month, 6), spendingByCategory(ws, home, month), topPayees(ws, home, month)]);
      return { month, byCategory: cats.map((c) => ({ category: c.name, spent: toMajor(c.total) })), topPayees: payees.map((p) => ({ payee: clip(p.name, 80), times: p.n, spent: toMajor(p.total) })), sixMonths: totals.map((t) => ({ month: t.month, income: toMajor(t.income), spending: toMajor(t.expense), saved: toMajor(t.saved) })) };
    });

  tool({ name: "get_settings", title: "Planning settings", scope: "read", input: {}, description: "Money kept aside, emergency fund target, the highest share of income for EMIs, and the automatic EMI rule." },
    async () => {
      const [[w], auto, n] = await Promise.all([db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws)), getAutoEmi(ws), names()]);
      return { currency: home, keepAside: toMajor(w.bufferMinor), emergencyFundMonths: w.emergencyMonths, emergencyFundAccount: n.account(w.emergencyAccountId), maxEmiSharePercent: w.maxEmiRatioPct, autoEmi: { on: auto.on, aboveAmount: toMajor(auto.overMinor), months: auto.months, yearlyRatePercent: auto.ratePct } };
    });

  tool({
    name: "get_month_plan", title: "Month planner and what-ifs", scope: "read",
    description: "What is left before each of the next four salaries (stretch 0 starts today). Optionally try what-ifs: buy wishlist items in a stretch, leave out planned items by key, or add one-off amounts. Nothing is saved.",
    input: {
      buy: z.array(z.object({ itemId: id, stretch: z.number().int().min(0).max(3), payment: z.enum(["full", "emi"]).optional(), card: z.string().max(60).optional(), count: z.number().int().min(1).max(999).optional() })).max(30).optional(),
      leaveOut: z.array(z.string().max(120)).max(100).optional(),
      extra: z.array(z.object({ name: z.string().max(60), amount: money, kind: z.enum(["income", "expense"]), stretch: z.number().int().min(0).max(3), everyStretchAfter: z.boolean().optional() })).max(30).optional(),
    },
  }, async (a) => {
    const { base, done } = await planBaseline(ws, home);
    const s: Scenario = { ...EMPTY, buy: {}, skip: a.leaveOut ?? [] };
    for (const b of a.buy ?? []) {
      const item = base.items.find((i) => i.id === b.itemId);
      if (!item) { await own(schema.wishlistItems, b.itemId, "Wishlist item"); throw new ToolError("That item has already been bought or dropped"); }
      if (b.payment === "emi" && !item.emi) throw new ToolError(`${clip(item.title, 60)} has no EMI terms`);
      const card = b.card ? (await account(b.card)).id : "";
      if (card && !base.cards.some((c) => c.id === card)) throw new ToolError("That account is not a card with bill and due days");
      s.buy[b.itemId] = { cycle: b.stretch, how: b.payment ?? "full", cardId: card, count: b.count ?? item.left };
    }
    s.lines = (a.extra ?? []).map((l, i) => ({ id: `x${i}`, name: l.name, amountMinor: toMinor(l.amount), kind: l.kind, cycle: l.stretch, repeat: l.everyStretchAfter ?? false }));
    return {
      salaryToSalary: base.byPayday,
      alreadyCountedInBalance: done.map((d) => ({ name: clip(d.name, 80), date: d.date, kind: d.kind, amount: toMajor(d.amountMinor) })),
      incomeNotReceived: (base.missed ?? []).map((m) => ({ name: clip(m.name, 80), expected: m.date, amount: toMajor(m.amountMinor) })),
      stretches: applyScenario(base, s).map((r, i) => ({
        stretch: i, from: base.cycles[i].start, to: base.cycles[i].end, startsWith: toMajor(r.opening), comesIn: toMajor(r.income), billsAndEmis: toMajor(r.bills), dayToDay: toMajor(r.everyday),
        planned: base.events.filter((e) => eventStretch(base, e) === i).map((e) => ({ key: e.key, name: clip(e.name, 80), date: e.date, kind: e.kind, amount: toMajor(e.amountMinor), leftOut: s.skip.includes(e.key) })),
        whatIf: [...r.purchases, ...r.extras].map((p) => ({ name: clip(p.name, 80), costs: toMajor(p.amountMinor), note: "note" in p ? p.note : undefined })),
        leftAtEnd: toMajor(r.closing), setAside: toMajor(r.aside), state: r.state === "ok" ? "fine" : r.state === "aside" ? "dips into money set aside" : "short",
      })),
    };
  });
}
