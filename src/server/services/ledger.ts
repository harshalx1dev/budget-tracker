import "server-only";
import { and, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/server/db";

const { accounts, categories, transactions } = schema;

export type NewAccount = { name: string; type: (typeof accounts.$inferInsert)["type"]; currency: string; openingBalanceMinor: number; aliases: string[]; statementDay?: number | null; dueDay?: number | null; creditLimitMinor?: number | null };
export type NewTransaction = {
  accountId: string;
  categoryId: string | null;
  kind: "income" | "expense";
  amountMinor: number;
  fxRateToHome: string | null;
  payee: string | null;
  note: string | null;
  occurredOn: string; // YYYY-MM-DD
};

export async function listAccounts(workspaceId: string) {
  // Balance = opening + income - expense, in the account's own currency.
  const bal = sql<number>`${accounts.openingBalanceMinor} + coalesce(sum(case when ${transactions.kind} = 'income' then ${transactions.amountMinor} else -${transactions.amountMinor} end), 0)`.mapWith(Number);
  return db
    .select({ id: accounts.id, name: accounts.name, type: accounts.type, currency: accounts.currency, aliases: accounts.aliases, creditLimitMinor: accounts.creditLimitMinor, balanceMinor: bal })
    .from(accounts)
    .leftJoin(transactions, eq(transactions.accountId, accounts.id))
    .where(eq(accounts.workspaceId, workspaceId))
    .groupBy(accounts.id)
    .orderBy(accounts.createdAt);
}

export async function createAccount(workspaceId: string, a: NewAccount) {
  await db.insert(accounts).values({ workspaceId, ...a });
}

export function listCategories(workspaceId: string) {
  return db.select().from(categories).where(eq(categories.workspaceId, workspaceId)).orderBy(categories.name);
}

export async function listTransactions(workspaceId: string, limit = 100) {
  return db
    .select({
      id: transactions.id,
      kind: transactions.kind,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      payee: transactions.payee,
      note: transactions.note,
      occurredOn: transactions.occurredOn,
      status: transactions.status,
      transferId: transactions.transferId,
      account: accounts.name,
      category: categories.name,
      categoryId: transactions.categoryId,
      accountId: transactions.accountId,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(eq(transactions.workspaceId, workspaceId))
    .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt))
    .limit(limit);
}

/** Month totals in the workspace home currency (rows in other currencies use their stored rate). */
export async function monthSummary(workspaceId: string, homeCurrency: string, month: string /* YYYY-MM */) {
  const start = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const rows = await db
    .select({ kind: transactions.kind, amountMinor: transactions.amountMinor, currency: transactions.currency, fx: transactions.fxRateToHome })
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), gte(transactions.occurredOn, start), lt(transactions.occurredOn, end), isNull(transactions.transferId)));
  let income = 0;
  let expense = 0;
  for (const r of rows) {
    const home = r.currency === homeCurrency ? r.amountMinor : r.fx ? Math.round(r.amountMinor * Number(r.fx)) : 0;
    if (r.kind === "income") income += home;
    else expense += home;
  }
  return { income, expense };
}

export async function createTransaction(workspaceId: string, t: NewTransaction, homeCurrency: string) {
  // The account (and category) must belong to this workspace; the currency follows the account.
  const [acct] = await db.select().from(accounts).where(and(eq(accounts.id, t.accountId), eq(accounts.workspaceId, workspaceId)));
  if (!acct) throw new Error("Account not found");
  if (t.categoryId) {
    const [c] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.id, t.categoryId), eq(categories.workspaceId, workspaceId)));
    if (!c) throw new Error("Category not found");
  }
  if (acct.currency !== homeCurrency && !t.fxRateToHome) throw new Error("Exchange rate required");
  await db.insert(transactions).values({
    workspaceId,
    ...t,
    currency: acct.currency,
    fxRateToHome: acct.currency === homeCurrency ? null : t.fxRateToHome,
  });
}

/**
 * Corrects an account: its name, quick-add words and what it holds now. The balance is fixed by moving the opening
 * figure, so no transaction is invented. On a card the figure given is what is owed.
 */
export async function updateAccount(workspaceId: string, id: string, v: { name: string; aliases: string[]; balanceMinor: number | null }) {
  const current = (await listAccounts(workspaceId)).find((a) => a.id === id);
  if (!current) throw new Error("Account not found");
  const [row] = await db.select({ opening: accounts.openingBalanceMinor }).from(accounts).where(eq(accounts.id, current.id));
  const target = v.balanceMinor === null ? null : current.type === "card" ? -v.balanceMinor : v.balanceMinor;
  await db.update(accounts).set({ name: v.name, aliases: v.aliases, ...(target === null ? {} : { openingBalanceMinor: row.opening + (target - current.balanceMinor) }) }).where(eq(accounts.id, current.id));
}

export type TransactionEdit = { amountMinor: number; occurredOn: string; kind: "income" | "expense"; accountId: string | null; categoryId: string | null; payee: string | null; note: string | null };

export async function updateTransaction(workspaceId: string, id: string, v: TransactionEdit) {
  const [tx] = await db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)));
  if (!tx) throw new Error("Entry not found");
  // A transfer is two legs that must agree, so only what they share can change.
  if (tx.transferId) {
    await db.update(transactions).set({ amountMinor: v.amountMinor, occurredOn: v.occurredOn }).where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.transferId, tx.transferId)));
    return;
  }
  const [acct] = await db.select().from(accounts).where(and(eq(accounts.id, v.accountId ?? tx.accountId), eq(accounts.workspaceId, workspaceId)));
  if (!acct) throw new Error("Account not found");
  if (acct.currency !== tx.currency) throw new Error("That account uses another currency");
  if (v.categoryId) {
    const [c] = await db.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, v.categoryId), eq(categories.workspaceId, workspaceId)));
    if (!c || c.kind !== v.kind) throw new Error("Category not found");
  }
  await db.update(transactions).set({
    amountMinor: v.amountMinor, occurredOn: v.occurredOn, kind: v.kind, accountId: acct.id, categoryId: v.categoryId, payee: v.payee, note: v.note,
    ...(v.categoryId ? { status: "confirmed" as const } : {}),
  }).where(eq(transactions.id, tx.id));
}

export async function renameCategory(workspaceId: string, id: string, name: string) {
  const [c] = await db.select().from(categories).where(and(eq(categories.id, id), eq(categories.workspaceId, workspaceId)));
  if (!c) throw new Error("Category not found");
  // These are looked up by name when the app books a loan payment, interest or untracked cash.
  if (["EMI", "Interest", "Untracked cash", "Other income"].includes(c.name) && name !== c.name) throw new Error(`The app files entries under "${c.name}", so it keeps its name`);
  const clash = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.workspaceId, workspaceId), eq(categories.name, name), eq(categories.kind, c.kind)));
  if (clash.some((x) => x.id !== id)) throw new Error("You already have a category with that name");
  await db.update(categories).set({ name }).where(eq(categories.id, c.id));
}

export async function deleteTransaction(workspaceId: string, id: string) {
  const [tx] = await db.select({ transferId: transactions.transferId }).from(transactions).where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)));
  // A transfer is two legs; removing one removes both so balances never drift.
  const target = tx?.transferId ? eq(transactions.transferId, tx.transferId) : eq(transactions.id, id);
  await db.delete(transactions).where(and(target, eq(transactions.workspaceId, workspaceId)));
}
