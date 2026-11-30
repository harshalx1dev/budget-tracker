import "server-only";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/server/db";
import { createAccount, deleteTransaction, listAccounts, listCategories, renameCategory, updateAccount, updateTransaction } from "@/server/services/ledger";
import { addCategory, addRule, categorize, deleteCategory, deleteRule, reconcileCash } from "@/server/services/capture";
import { convertToTransfer, createTransfer } from "@/server/services/transfers";
import { setCardCycle, setCardLimit } from "@/server/services/cards";
import { addRevision, archiveLoan, archiveRule, autoMatch, createLoan, createRule, deleteRevision, markPaid, updateLoan, updateRule, type NewLoan, type NewRule } from "@/server/services/commitments";
import { addContribution, addGoal, archiveGoal, deleteBudget, setBudget, setBuffer, updateGoal } from "@/server/services/planner";
import { addLink, chooseLink, deleteLink, deleteWish, getAutoEmi, recordPurchase, setAutoEmi, setMaxEmiRatio, setWishStatus, updateWish } from "@/server/services/wishlist";
import { addValuation, archiveDeposit, createAsset, createDeposit, recordMaturity, setEmergency, updateDeposit, type NewDeposit } from "@/server/services/savings";
import { ASSET_TYPES } from "@/lib/savings";
import { CURRENCIES } from "@/lib/money";
import { thisMonth, todayISO } from "@/lib/dates";
import { clip, context, day, id, money, realDate, register } from "./shared";
import { ToolError } from "./tool";
import type { McpAuth } from "./tokens";

// These are looked up by name when the app files loan payments, interest and untracked cash.
const KEPT = ["EMI", "Interest", "Untracked cash", "Other income"];

const kind = z.enum(["income", "expense"]);
const name = (max: number) => z.string().trim().min(1).max(max);
/** Empty text clears the field. */
const text = (max: number) => z.string().trim().max(max);
const link = z.string().url().max(500).refine((u) => /^https?:\/\//i.test(u), "http or https links only");
const dayNo = z.number().int().min(1).max(31);
const rate = z.number().min(0).max(100);
const zeroOrMore = z.number().min(0).max(1e9);
const optional = <T extends z.ZodRawShape>(shape: T) => z.object(shape).partial().shape;

/** A field left out keeps what is there. */
const pick = <T,>(next: T | undefined, current: T) => (next === undefined ? current : next);
const orNull = (next: string | undefined, current: string | null) => (next === undefined ? current : next || null);
const dateOrNull = (next: string | undefined, current: string | null) => (next === undefined ? current : next ? realDate(next) : null);
const past = (s: string) => { if (realDate(s) > todayISO()) throw new ToolError("The date cannot be in the future"); return s; };

/**
 * Everything the app can change. "write" tools only add; "edit" tools change or remove what exists and need a token the
 * owner has allowed to edit. They go through the same services as the app. Tokens and AI keys are deliberately absent.
 */
export function addWriteTools(server: McpServer, auth: McpAuth) {
  const { ws, home, toMajor, toMinor, account, category, accountRef, categoryRef, own } = context(auth);
  const tool = register(server, auth);
  const homeOnly = (cur: string) => { if (cur !== home) throw new ToolError("Only home-currency accounts can be used here"); };

  /* ---------------- entries ---------------- */

  tool({
    name: "update_transaction", title: "Edit an entry", scope: "edit",
    description: "Change an existing income or expense. Give the id from list_transactions or list_inbox and only the fields to change; empty text clears category, payee or note. On a transfer only amount and date can change, and both sides change together.",
    input: { transactionId: id, ...optional({ amount: money, date: day, kind, account: name(60), category: text(60), payee: text(80), note: text(200) }) },
  }, async (a) => {
    const t = await own(schema.transactions, a.transactionId, "Entry");
    if (t.transferId && [a.kind, a.account, a.category, a.payee, a.note].some((v) => v !== undefined)) throw new ToolError("This is a transfer, so only its amount and date can change");
    const nextKind = a.kind ?? t.kind;
    const acct = a.account === undefined ? t.accountId : (await account(a.account)).id;
    // a category of the other kind cannot stay when income becomes expense or the reverse
    const kept = nextKind === t.kind ? t.categoryId : null;
    await updateTransaction(ws, t.id, {
      amountMinor: a.amount === undefined ? t.amountMinor : toMinor(a.amount, t.currency), occurredOn: a.date ? past(a.date) : t.occurredOn, kind: nextKind,
      accountId: acct, categoryId: t.transferId ? null : await categoryRef(a.category, nextKind, kept), payee: orNull(a.payee, t.payee), note: orNull(a.note, t.note),
    });
    await autoMatch(ws);
    return { updated: true };
  });

  tool({ name: "delete_transaction", title: "Delete an entry", scope: "edit", input: { transactionId: id },
    description: "Permanently delete one entry. Deleting one side of a transfer removes both. This cannot be undone, so confirm with the user first." },
  async (a) => {
    const t = await own(schema.transactions, a.transactionId, "Entry");
    await deleteTransaction(ws, t.id);
    return { deleted: true, payee: clip(t.payee, 80), amount: toMajor(t.amountMinor, t.currency), date: t.occurredOn, bothSidesOfTransfer: Boolean(t.transferId) };
  });

  tool({ name: "categorize_entry", title: "Set an entry's category", scope: "edit", input: { transactionId: id, category: name(60), rememberForPayee: z.boolean().optional() },
    description: "File an entry under a category. With rememberForPayee, similar waiting entries are filed too and future ones follow." },
  async (a) => {
    const t = await own(schema.transactions, a.transactionId, "Entry");
    if (t.transferId) throw new ToolError("Transfers have no category");
    return { filed: await categorize(ws, t.id, (await category(a.category, t.kind)).id, a.rememberForPayee ?? false) };
  });

  tool({ name: "add_transfer", title: "Move money between accounts", scope: "write", input: { from: name(60), to: name(60), amount: money, date: day.optional() },
    description: "Record money moved between the user's own accounts, including paying a credit card bill (from the bank to the card). Not spending." },
  async (a) => {
    const from = await account(a.from), to = await account(a.to);
    await createTransfer(ws, from.id, to.id, toMinor(a.amount, from.currency), a.date ? past(a.date) : todayISO());
    await autoMatch(ws);
    return { moved: a.amount, from: from.name, to: to.name };
  });

  tool({ name: "convert_to_transfer", title: "Turn an entry into a transfer", scope: "edit", input: { transactionId: id, otherAccount: name(60) },
    description: "For an entry that was really a move between own accounts (a cash withdrawal, a card payment): pairs it with the other account." },
  async (a) => {
    const t = await own(schema.transactions, a.transactionId, "Entry");
    if (t.transferId) throw new ToolError("That is already a transfer");
    await convertToTransfer(ws, t.id, (await account(a.otherAccount)).id);
    return { converted: true };
  });

  tool({ name: "reconcile_cash", title: "Correct a cash count", scope: "write", input: { account: name(60), actualAmount: zeroOrMore },
    description: "Given what is actually in hand, books the difference as untracked spending or extra income." },
  async (a) => {
    const acct = await account(a.account);
    const r = await reconcileCash(ws, acct.id, toMinor(a.actualAmount, acct.currency), todayISO());
    return { difference: toMajor(r.diff, r.currency) };
  });

  /* ---------------- accounts ---------------- */

  tool({
    name: "add_account", title: "Add an account", scope: "write",
    description: "Add a cash, bank, card or wallet account. balance is what it holds now; on a card, what is owed. Savings and investments use add_investment.",
    input: { name: name(40), type: z.enum(["cash", "bank", "card", "wallet"]), balance: zeroOrMore.optional(), currency: z.enum(CURRENCIES).optional(), words: z.array(name(20)).max(8).optional(), billDay: dayNo.optional(), dueDay: dayNo.optional(), limit: money.optional() },
  }, async (a) => {
    if ((await listAccounts(ws)).some((x) => x.name.toLowerCase() === a.name.toLowerCase())) throw new ToolError("An account with that name already exists");
    const card = a.type === "card";
    if (card && (a.billDay === undefined) !== (a.dueDay === undefined)) throw new ToolError("Give both billDay and dueDay, or neither");
    const cur = a.currency ?? home;
    const opening = toMinor(a.balance ?? 0, cur);
    await createAccount(ws, { name: a.name, type: a.type, currency: cur, openingBalanceMinor: card && opening ? -opening : opening, aliases: (a.words ?? []).map((w) => w.toLowerCase()), statementDay: card ? a.billDay ?? null : null, dueDay: card ? a.dueDay ?? null : null, creditLimitMinor: card && a.limit ? toMinor(a.limit, cur) : null });
    return { added: true, name: a.name };
  });

  tool({ name: "update_account", title: "Edit an account", scope: "edit", input: { account: name(60), ...optional({ newName: name(40), balance: z.number().min(-1e9).max(1e9), words: z.array(name(20)).max(12), limit: zeroOrMore }) },
    description: "Rename an account, set its quick-add words, correct its balance (on a card, what is owed), or set a card's credit limit (0 removes it). No entry is created by a balance correction." },
  async (a) => {
    const acct = await account(a.account);
    if (a.limit !== undefined && acct.type !== "card") throw new ToolError("Only a credit card has a limit");
    const balanceMinor = a.balance === undefined ? null : Math.sign(a.balance) * toMinor(Math.abs(a.balance), acct.currency);
    await updateAccount(ws, acct.id, { name: a.newName ?? acct.name, aliases: a.words?.map((w) => w.toLowerCase()) ?? acct.aliases, balanceMinor });
    if (a.limit !== undefined) await setCardLimit(ws, acct.id, a.limit ? toMinor(a.limit, acct.currency) : null);
    return { updated: true };
  });

  tool({ name: "set_card_days", title: "Set a card's bill and due days", scope: "edit", input: { account: name(60), billDay: dayNo.nullable(), dueDay: dayNo.nullable() },
    description: "Set the day of the month a credit card bill is made and the day it is due. Null for both removes them." },
  async (a) => { await setCardCycle(ws, (await account(a.account)).id, a.billDay, a.dueDay); return { updated: true }; });

  /* ---------------- recurring, loans, payments ---------------- */

  tool({ name: "mark_paid", title: "Mark a planned payment paid or received", scope: "write", input: { sourceKind: z.enum(["loan", "rule"]), sourceId: id, dueOn: day, amount: money.optional() },
    description: "Records the entry for one planned bill, EMI, SIP or income. Take sourceKind, sourceId and dueOn from list_commitments. Give amount only if what was paid differs from the plan." },
  async (a) => { await markPaid(ws, a.sourceKind, a.sourceId, realDate(a.dueOn), a.amount === undefined ? undefined : toMinor(a.amount)); return { recorded: true }; });

  const ruleFields = {
    name: name(60), kind, amount: money, startOn: day, frequency: z.enum(["weekly", "monthly", "yearly"]), every: z.number().int().min(1).max(60), endOn: text(10), times: z.number().int().min(0).max(600),
    onLastDayOfMonth: z.boolean(), weekendShift: z.enum(["none", "sunday_back", "weekend_back"]), account: text(60), category: text(60), savedInto: text(60), matchText: text(80),
  };
  const ruleShape = z.object(ruleFields).partial();
  async function ruleFrom(a: z.infer<typeof ruleShape>, old: NewRule): Promise<NewRule> {
    const k = a.kind ?? old.kind;
    const r: NewRule = {
      name: pick(a.name, old.name), kind: k, amountMinor: a.amount === undefined ? old.amountMinor : toMinor(a.amount), frequency: pick(a.frequency, old.frequency), intervalCount: pick(a.every, old.intervalCount),
      startOn: a.startOn ? realDate(a.startOn) : old.startOn, endOn: dateOrNull(a.endOn, old.endOn), maxCount: a.times === undefined ? old.maxCount : a.times || null,
      anchor: a.onLastDayOfMonth === undefined ? old.anchor : a.onLastDayOfMonth ? "month_end" : "start_day", weekendShift: pick(a.weekendShift, old.weekendShift),
      accountId: await accountRef(a.account, old.accountId), categoryId: await categoryRef(a.category, k, k === old.kind ? old.categoryId : null),
      transferToAccountId: await accountRef(a.savedInto, old.transferToAccountId ?? null), matchPattern: orNull(a.matchText, old.matchPattern),
    };
    if (r.endOn && r.endOn < r.startOn) throw new ToolError("The end date is before the start");
    return r;
  }

  tool({
    name: "add_recurring", title: "Add a recurring income or expense", scope: "write",
    description: "A salary, rent, subscription or SIP. startOn is its first date. For a SIP give savedInto (a savings or investment account). Defaults to monthly.",
    input: { ...ruleShape.shape, name: ruleFields.name, kind, amount: money, startOn: day },
  }, async (a) => {
    await createRule(ws, await ruleFrom(a, { name: a.name, kind: a.kind, amountMinor: 0, frequency: "monthly", intervalCount: 1, startOn: a.startOn, endOn: null, maxCount: null, anchor: "start_day", weekendShift: "none", accountId: null, categoryId: null, transferToAccountId: null, matchPattern: null }));
    return { added: true, name: a.name };
  });

  tool({ name: "update_recurring", title: "Edit a recurring item", scope: "edit", input: { recurringId: id, ...ruleShape.shape },
    description: "Change a recurring item (id from list_recurring). Give only what changes; empty text clears endOn, account, category, savedInto or matchText, and times 0 removes the limit." },
  async (a) => {
    const old = await own(schema.recurringRules, a.recurringId, "Recurring item");
    if (old.archivedAt) throw new ToolError("That item was removed");
    await updateRule(ws, old.id, await ruleFrom(a, { name: old.name, kind: old.kind, amountMinor: old.amountMinor, frequency: old.frequency, intervalCount: old.intervalCount, startOn: old.startOn, endOn: old.endOn, maxCount: old.maxCount, anchor: old.anchor, weekendShift: old.weekendShift, accountId: old.accountId, categoryId: old.categoryId, transferToAccountId: old.transferToAccountId, matchPattern: old.matchPattern }));
    return { updated: true };
  });

  tool({ name: "remove_recurring", title: "Stop a recurring item", scope: "edit", input: { recurringId: id }, description: "Removes it from the plan. Payments already recorded stay." },
    async (a) => { const r = await own(schema.recurringRules, a.recurringId, "Recurring item"); await archiveRule(ws, r.id); return { removed: r.name }; });

  const loanShape = z.object({ name: name(60), nextDueOn: day, instalments: z.number().int().min(1).max(600), emi: money, principal: zeroOrMore, yearlyRatePercent: rate, lender: text(60), account: text(60), matchText: text(80) }).partial();
  async function loanFrom(a: z.infer<typeof loanShape>, old: NewLoan): Promise<NewLoan> {
    return {
      name: pick(a.name, old.name), lender: orNull(a.lender, old.lender), emiMinor: a.emi === undefined ? old.emiMinor : toMinor(a.emi), firstDueOn: a.nextDueOn ? realDate(a.nextDueOn) : old.firstDueOn,
      instalments: pick(a.instalments, old.instalments), principalMinor: a.principal === undefined ? old.principalMinor : a.principal ? toMinor(a.principal) : null,
      annualRatePct: pick(a.yearlyRatePercent, old.annualRatePct), matchPattern: orNull(a.matchText, old.matchPattern), accountId: await accountRef(a.account, old.accountId),
    };
  }
  const noLoan: NewLoan = { name: "", lender: null, emiMinor: null, firstDueOn: todayISO(), instalments: 1, principalMinor: null, annualRatePct: null, matchPattern: null, accountId: null };

  tool({ name: "add_loan", title: "Add a loan or EMI", scope: "write", input: { ...loanShape.shape, name: name(60), nextDueOn: day, instalments: z.number().int().min(1).max(600) },
    description: "instalments is how many are left, starting on nextDueOn. Give emi, or principal with yearlyRatePercent to work it out." },
  async (a) => { await createLoan(ws, await loanFrom(a, noLoan)); return { added: true, name: a.name }; });

  tool({ name: "update_loan", title: "Edit a loan", scope: "edit", input: { loanId: id, ...loanShape.shape },
    description: "Correct a loan (id from list_loans). Here nextDueOn means the first due date of the schedule shown by list_loans. For a real change in EMI or rate from a date, use add_loan_change." },
  async (a) => {
    const old = await own(schema.loans, a.loanId, "Loan");
    if (old.archivedAt) throw new ToolError("That loan was removed");
    await updateLoan(ws, old.id, await loanFrom(a, { name: old.name, lender: old.lender, emiMinor: old.emiMinor, firstDueOn: old.firstDueOn, instalments: old.instalments, principalMinor: old.principalMinor, annualRatePct: old.annualRatePct === null ? null : Number(old.annualRatePct), matchPattern: old.matchPattern, accountId: old.accountId }));
    return { updated: true };
  });

  tool({ name: "remove_loan", title: "Remove a loan", scope: "edit", input: { loanId: id }, description: "Removes it from the plan. Payments already recorded stay." },
    async (a) => { const l = await own(schema.loans, a.loanId, "Loan"); await archiveLoan(ws, l.id); return { removed: l.name }; });

  tool({ name: "add_loan_change", title: "Record a loan change", scope: "edit", input: { loanId: id, change: z.enum(["emi", "rate", "prepayment"]), from: day, value: z.number().min(0).max(1e9), note: text(200).optional() },
    description: "A new EMI amount, a new yearly rate, or a prepayment, from a date. Rate and prepayment need the loan's principal." },
  async (a) => {
    if (a.change === "rate" ? a.value > 100 : a.value <= 0) throw new ToolError(a.change === "rate" ? "A rate is 0 to 100" : "The amount must be above zero");
    const minor = a.change === "rate" ? null : toMinor(a.value);
    await addRevision(ws, a.loanId, { kind: a.change, effectiveOn: realDate(a.from), emiMinor: a.change === "emi" ? minor : null, amountMinor: a.change === "prepayment" ? minor : null, ratePct: a.change === "rate" ? a.value : null, note: a.note || null });
    return { recorded: true };
  });

  tool({ name: "remove_loan_change", title: "Undo a loan change", scope: "edit", input: { changeId: id }, description: "Delete a change recorded on a loan (id from get_loan)." },
    async (a) => { await own(schema.loanRevisions, a.changeId, "Change"); await deleteRevision(ws, a.changeId); await autoMatch(ws); return { removed: true }; });

  /* ---------------- budgets and goals ---------------- */

  tool({ name: "set_budget", title: "Set a monthly budget", scope: "edit", input: { category: name(60), monthlyLimit: money, carryOver: z.boolean().optional() },
    description: "Create or change the monthly limit for an expense category." },
  async (a) => {
    const c = await category(a.category, "expense");
    const [old] = await db.select().from(schema.budgets).where(and(eq(schema.budgets.workspaceId, ws), eq(schema.budgets.categoryId, c.id)));
    await setBudget(ws, c.id, toMinor(a.monthlyLimit), a.carryOver ?? old?.rollover ?? false, thisMonth());
    return { saved: true, category: c.name };
  });

  tool({ name: "remove_budget", title: "Remove a budget", scope: "edit", input: { category: name(60) }, description: "Remove a category's monthly budget." },
    async (a) => {
      const c = await category(a.category, "expense");
      const [b] = await db.select().from(schema.budgets).where(and(eq(schema.budgets.workspaceId, ws), eq(schema.budgets.categoryId, c.id)));
      if (!b) throw new ToolError(`${c.name} has no budget`);
      await deleteBudget(ws, b.id);
      return { removed: c.name };
    });

  const goalDate = (d: string | null, fixed: boolean) => { if (fixed && !d) throw new ToolError("A fixed goal needs a target date"); return d; };

  tool({ name: "add_goal", title: "Add a savings goal", scope: "write", input: { name: name(60), target: money, targetDate: day.optional(), fixed: z.boolean().optional(), trackedBy: name(60).optional() },
    description: "fixed holds the monthly amount back from free-to-spend (needs a date); otherwise only money actually put aside counts. trackedBy is a savings account whose value is the progress." },
  async (a) => {
    const date = a.targetDate ? realDate(a.targetDate) : null;
    if (date && date <= todayISO()) throw new ToolError("The target date should be in the future");
    await addGoal(ws, a.name, toMinor(a.target), goalDate(date, a.fixed ?? false), a.trackedBy ? (await account(a.trackedBy)).id : null, a.fixed ?? false);
    return { added: true, name: a.name };
  });

  tool({ name: "update_goal", title: "Edit a goal", scope: "edit", input: { goalId: id, ...optional({ name: name(60), target: money, targetDate: text(10), fixed: z.boolean(), trackedBy: text(60) }) },
    description: "Change a goal (id from list_goals). Empty text clears targetDate or trackedBy." },
  async (a) => {
    const g = await own(schema.goals, a.goalId, "Goal");
    if (g.archivedAt) throw new ToolError("That goal was removed");
    const fixed = a.fixed ?? g.fixed;
    await updateGoal(ws, g.id, { name: a.name ?? g.name, targetMinor: a.target === undefined ? g.targetMinor : toMinor(a.target), targetDate: goalDate(dateOrNull(a.targetDate, g.targetDate), fixed), accountId: await accountRef(a.trackedBy, g.accountId), fixed });
    return { updated: true };
  });

  tool({ name: "add_goal_money", title: "Put money into or out of a goal", scope: "write", input: { goalId: id, amount: money, withdraw: z.boolean().optional() },
    description: "Record money set aside for a goal today, or taken back." },
  async (a) => { await addContribution(ws, a.goalId, (a.withdraw ? -1 : 1) * toMinor(a.amount), todayISO(), null); return { recorded: true }; });

  tool({ name: "remove_goal", title: "Remove a goal", scope: "edit", input: { goalId: id }, description: "Remove a goal. Money held for it becomes free." },
    async (a) => { const g = await own(schema.goals, a.goalId, "Goal"); await archiveGoal(ws, g.id); return { removed: g.name }; });

  /* ---------------- wishlist ---------------- */

  tool({
    name: "update_wishlist_item", title: "Edit a wishlist item", scope: "edit",
    description: "Change a wishlist item (id from list_wishlist). price is for one unit. Empty text clears notes or targetDate; emiMonths 0 removes the item's EMI terms.",
    input: { itemId: id, ...optional({ title: name(80), price: money, quantity: z.number().int().min(1).max(999), type: z.enum(["need", "want", "desire"]), priority: z.number().int().min(1).max(3), targetDate: text(10), notes: text(300), category: text(60), emiMonths: z.number().int().min(0).max(120), emiRatePercent: rate, downPayment: zeroOrMore }) },
  }, async (a) => {
    const i = await own(schema.wishlistItems, a.itemId, "Wishlist item");
    const priceMinor = a.price === undefined ? i.priceMinor : toMinor(a.price);
    const quantity = a.quantity ?? i.quantity;
    const noEmi = a.emiMonths === 0;
    const down = noEmi ? null : a.downPayment === undefined ? i.downPaymentMinor : toMinor(a.downPayment);
    if (down !== null && down >= priceMinor * quantity) throw new ToolError("The down payment must be less than the price");
    await updateWish(ws, i.id, {
      title: a.title ?? i.title, priceMinor, quantity, type: a.type ?? i.type, priority: a.priority ?? i.priority, targetDate: dateOrNull(a.targetDate, i.targetDate), notes: orNull(a.notes, i.notes),
      categoryId: await categoryRef(a.category, "expense", i.categoryId), downPaymentMinor: down,
      emiTenureMonths: noEmi ? null : a.emiMonths ?? i.emiTenureMonths, emiRatePct: noEmi ? null : a.emiRatePercent ?? (i.emiRatePct === null ? null : Number(i.emiRatePct)),
    });
    return { updated: true };
  });

  tool({ name: "set_wishlist_status", title: "Change a wishlist item's status", scope: "edit", input: { itemId: id, status: z.enum(["wanted", "planned", "bought", "dropped"]) },
    description: "Mark as wanted, planned, dropped, or bought without recording any spending (use record_purchase to record what was paid)." },
  async (a) => { const i = await own(schema.wishlistItems, a.itemId, "Wishlist item"); await setWishStatus(ws, i.id, a.status, a.status === "bought" ? todayISO() : null); return { updated: i.title }; });

  tool({ name: "record_purchase", title: "Record buying a wishlist item", scope: "edit", input: { itemId: id, count: z.number().int().min(1).max(999).optional(), date: day.optional(), amountPaid: money.optional(), account: name(60).optional(), category: name(60).optional() },
    description: "Marks units as bought. With amountPaid and account, also records that expense (the real price, which may differ). count defaults to everything left." },
  async (a) => {
    const i = await own(schema.wishlistItems, a.itemId, "Wishlist item");
    if ((a.amountPaid === undefined) !== (a.account === undefined)) throw new ToolError("Give both amountPaid and account to record the spending, or neither");
    const acct = a.account ? await account(a.account) : null;
    if (acct) homeOnly(acct.currency);
    const expense = acct ? { amountMinor: toMinor(a.amountPaid!), accountId: acct.id, categoryId: await categoryRef(a.category, "expense", i.categoryId) } : null;
    await recordPurchase(ws, home, { id: i.id, count: a.count ?? i.quantity - i.boughtCount, on: a.date ? past(a.date) : todayISO(), expense });
    if (expense) await autoMatch(ws);
    return { bought: i.title, spendingRecorded: Boolean(expense) };
  });

  tool({ name: "delete_wishlist_item", title: "Delete a wishlist item", scope: "edit", input: { itemId: id }, description: "Permanently delete an item and its links. To keep a record, use set_wishlist_status with dropped." },
    async (a) => { const i = await own(schema.wishlistItems, a.itemId, "Wishlist item"); await deleteWish(ws, i.id); return { deleted: i.title }; });

  tool({ name: "add_wishlist_link", title: "Add a link or option to a wishlist item", scope: "write", input: { itemId: id, url: link, label: text(60).optional(), price: money.optional() }, description: "Add a shop link or an alternative model, with its price if known." },
    async (a) => { await addLink(ws, a.itemId, a.url, a.label || null, a.price === undefined ? null : toMinor(a.price)); return { added: true }; });

  tool({ name: "choose_wishlist_link", title: "Go with one option", scope: "edit", input: { linkId: id }, description: "Make an option's price the item's price." },
    async (a) => { await own(schema.wishlistLinks, a.linkId, "Link"); await chooseLink(ws, a.linkId); return { chosen: true }; });

  tool({ name: "remove_wishlist_link", title: "Remove a wishlist link", scope: "edit", input: { linkId: id }, description: "Delete one link or option." },
    async (a) => { await own(schema.wishlistLinks, a.linkId, "Link"); await deleteLink(ws, a.linkId); return { removed: true }; });

  /* ---------------- savings and investments ---------------- */

  tool({ name: "add_investment", title: "Add a savings or investment account", scope: "write", input: { name: name(60), type: z.enum(ASSET_TYPES).exclude(["fd"]), invested: zeroOrMore.optional(), currentValue: money.optional() },
    description: "A mutual fund, savings account, stocks, retirement fund, gold or other asset. For a fixed deposit use add_deposit." },
  async (a) => { await createAsset(ws, home, { name: a.name, type: a.type, investedMinor: toMinor(a.invested ?? 0), valueMinor: a.currentValue === undefined ? null : toMinor(a.currentValue) }); return { added: true, name: a.name }; });

  tool({ name: "update_investment_value", title: "Update what an investment is worth", scope: "edit", input: { account: name(60), value: money, date: day.optional() }, description: "Record what a savings or investment account is worth on a date (today by default)." },
    async (a) => { await addValuation(ws, home, (await account(a.account)).id, a.date ? past(a.date) : todayISO(), toMinor(a.value)); return { saved: true }; });

  const depositShape = z.object({ name: name(60), amount: money, yearlyRatePercent: z.number().min(0).max(30), startOn: day, maturesOn: day, paysOut: zeroOrMore, payoutAccount: text(60) }).partial();

  tool({ name: "add_deposit", title: "Add a fixed deposit", scope: "write", input: { ...depositShape.shape, name: name(60), amount: money, yearlyRatePercent: z.number().min(0).max(30), startOn: day, maturesOn: day },
    description: "paysOut is the amount at maturity if known; otherwise it is estimated." },
  async (a) => {
    await createDeposit(ws, home, { name: a.name, principalMinor: toMinor(a.amount), annualRatePct: a.yearlyRatePercent, startOn: realDate(a.startOn), maturityOn: realDate(a.maturesOn), maturityMinor: a.paysOut ? toMinor(a.paysOut) : null, payoutAccountId: await accountRef(a.payoutAccount, null) });
    return { added: true, name: a.name };
  });

  tool({ name: "update_deposit", title: "Edit a fixed deposit", scope: "edit", input: { depositId: id, ...depositShape.shape }, description: "Change a deposit (id from list_savings). paysOut 0 goes back to the estimate." },
    async (a) => {
      const d = await own(schema.fixedDeposits, a.depositId, "Deposit");
      const termsChanged = a.amount !== undefined || a.yearlyRatePercent !== undefined || a.startOn !== undefined || a.maturesOn !== undefined;
      const next: NewDeposit = {
        name: a.name ?? d.name, principalMinor: a.amount === undefined ? d.principalMinor : toMinor(a.amount), annualRatePct: a.yearlyRatePercent ?? Number(d.annualRatePct),
        startOn: a.startOn ? realDate(a.startOn) : d.startOn, maturityOn: a.maturesOn ? realDate(a.maturesOn) : d.maturityOn,
        // changed terms make the old payout stale unless a new one is given
        maturityMinor: a.paysOut !== undefined ? (a.paysOut ? toMinor(a.paysOut) : null) : termsChanged ? null : d.maturityMinor,
        payoutAccountId: await accountRef(a.payoutAccount, d.payoutAccountId),
      };
      await updateDeposit(ws, home, d.id, next);
      return { updated: true };
    });

  tool({ name: "record_deposit_maturity", title: "A deposit has paid out", scope: "edit", input: { depositId: id }, description: "On or after maturity: books the interest, moves the money to the payout account and closes the deposit." },
    async (a) => { await recordMaturity(ws, home, a.depositId); return { recorded: true }; });

  tool({ name: "remove_deposit", title: "Remove a fixed deposit", scope: "edit", input: { depositId: id }, description: "Take a deposit off the list without recording a payout." },
    async (a) => { const d = await own(schema.fixedDeposits, a.depositId, "Deposit"); await archiveDeposit(ws, d.id); return { removed: d.name }; });

  /* ---------------- categories and settings ---------------- */

  tool({ name: "add_category", title: "Add a category", scope: "write", input: { name: name(40), kind }, description: "Add an income or expense category." },
    async (a) => {
      if ((await listCategories(ws)).some((c) => c.kind === a.kind && c.name.toLowerCase() === a.name.toLowerCase())) throw new ToolError("That category already exists");
      await addCategory(ws, a.name, a.kind);
      return { added: true };
    });

  tool({ name: "rename_category", title: "Rename a category", scope: "edit", input: { category: name(60), kind, newName: name(40) }, description: "Rename a category. Its entries follow." },
    async (a) => { await renameCategory(ws, (await category(a.category, a.kind)).id, a.newName); return { renamed: true }; });

  tool({ name: "delete_category", title: "Delete a category", scope: "edit", input: { category: name(60), kind }, description: "Delete a category. Its entries lose their category, and its budget and rules go with it. Confirm with the user first." },
    async (a) => {
      const c = await category(a.category, a.kind);
      if (KEPT.includes(c.name)) throw new ToolError(`The app files entries under "${c.name}", so it cannot be deleted`);
      await deleteCategory(ws, c.id);
      return { deleted: c.name };
    });

  tool({ name: "set_category_rule", title: "Add or change an auto-category rule", scope: "edit", input: { text: name(80), category: name(60), kind }, description: "Entries whose payee contains this text are filed under the category." },
    async (a) => { await addRule(ws, a.text, (await category(a.category, a.kind)).id); return { saved: true }; });

  tool({ name: "remove_category_rule", title: "Remove an auto-category rule", scope: "edit", input: { ruleId: id }, description: "Delete a rule (id from list_category_rules)." },
    async (a) => { await own(schema.categoryRules, a.ruleId, "Rule"); await deleteRule(ws, a.ruleId); return { removed: true }; });

  tool({
    name: "update_settings", title: "Change planning settings", scope: "edit", description: "Change only what is given. keepAside is money never counted as spendable. Empty emergencyFundAccount clears it.",
    input: optional({ keepAside: zeroOrMore, emergencyFundMonths: z.number().int().min(1).max(24), emergencyFundAccount: text(60), maxEmiSharePercent: z.number().int().min(5).max(100), autoEmi: z.object({ on: z.boolean(), aboveAmount: money, months: z.number().int().min(1).max(120), yearlyRatePercent: rate }).partial() }),
  }, async (a) => {
    const [w] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws));
    // resolve names before changing anything
    const emergency = a.emergencyFundMonths !== undefined || a.emergencyFundAccount !== undefined ? await accountRef(a.emergencyFundAccount, w.emergencyAccountId) : null;
    if (a.emergencyFundMonths !== undefined || a.emergencyFundAccount !== undefined) await setEmergency(ws, a.emergencyFundMonths ?? w.emergencyMonths, emergency);
    if (a.keepAside !== undefined) await setBuffer(ws, toMinor(a.keepAside));
    if (a.maxEmiSharePercent !== undefined) await setMaxEmiRatio(ws, a.maxEmiSharePercent);
    if (a.autoEmi) {
      const old = await getAutoEmi(ws);
      await setAutoEmi(ws, { on: a.autoEmi.on ?? old.on, overMinor: a.autoEmi.aboveAmount === undefined ? old.overMinor : toMinor(a.autoEmi.aboveAmount), months: a.autoEmi.months ?? old.months, ratePct: a.autoEmi.yearlyRatePercent ?? old.ratePct });
    }
    return { saved: true };
  });
}
