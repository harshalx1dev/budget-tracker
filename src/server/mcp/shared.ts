import "server-only";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, eq } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "@/server/db";
import { listAccounts, listCategories } from "@/server/services/ledger";
import { exponent } from "@/lib/money";
import { makeISO } from "@/lib/dates";
import { tool, ToolError } from "./tool";
import type { McpAuth } from "./tokens";

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
/** Ids come from the list tools. */
export const id = z.string().min(1).max(64);
export const money = z.number().positive().max(1e9);
export const clip = (s: string | null, n: number) => (s ? s.slice(0, n) : null);

/** A date that exists on the calendar. Plans may lie in the future, so there is no range here. */
export function realDate(s: string) {
  const [y, m, d] = s.split("-").map(Number);
  if (makeISO(y, m, d) !== s) throw new ToolError(`${s} is not a real date`);
  return s;
}

/** Conversions and name lookups, bound to the token owner's workspace. */
export function context(auth: McpAuth) {
  const ws = auth.workspace.id;
  const home = auth.workspace.homeCurrency;
  const scale = (cur = home) => 10 ** exponent(cur);
  const toMajor = (minor: number, cur = home) => minor / scale(cur);
  const toMinor = (major: number, cur = home) => {
    const v = Math.round(major * scale(cur));
    if (major > 0 && v < 1) throw new ToolError("Amount is too small");
    return v;
  };

  async function account(name: string) {
    const all = await listAccounts(ws);
    const found = all.find((a) => a.name.toLowerCase() === name.trim().toLowerCase());
    if (!found) throw new ToolError(`No account named "${clip(name, 60)}". Accounts: ${all.map((a) => a.name).join(", ")}`);
    return found;
  }
  async function category(name: string, kind: "income" | "expense") {
    const all = (await listCategories(ws)).filter((c) => c.kind === kind);
    const found = all.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
    if (!found) throw new ToolError(`No ${kind} category named "${clip(name, 60)}". Options: ${all.map((c) => c.name).join(", ")}`);
    return found;
  }
  /** For fields that may be left alone (undefined), cleared (empty text) or set by name. */
  const accountRef = async (name: string | undefined, current: string | null) => (name === undefined ? current : name.trim() ? (await account(name)).id : null);
  const categoryRef = async (name: string | undefined, kind: "income" | "expense", current: string | null) => (name === undefined ? current : name.trim() ? (await category(name, kind)).id : null);

  /** The row, only if it belongs to this workspace. Many services delete by id without saying whether anything matched. */
  async function own<T extends PgTable & { id: PgColumn; workspaceId: PgColumn }>(table: T, rowId: string, what: string): Promise<T["$inferSelect"]> {
    const rows = await db.select().from(table as PgTable).where(and(eq(table.id, rowId), eq(table.workspaceId, ws)));
    if (!rows.length) throw new ToolError(`${what} not found`);
    return rows[0] as T["$inferSelect"];
  }

  return { ws, home, toMajor, toMinor, account, category, accountRef, categoryRef, own };
}

type Wrapped = <Shape extends z.ZodRawShape>(def: Parameters<typeof tool<Shape>>[2], run: Parameters<typeof tool<Shape>>[3]) => void;

/** `tool`, with the services' own error messages passed on. Database and other errors stay hidden. */
export const register = (server: McpServer, auth: McpAuth): Wrapped => (def, run) =>
  tool(server, auth, def, async (args, a) => {
    try {
      return await run(args, a);
    } catch (e) {
      if (e instanceof Error && e.constructor === Error) throw new ToolError(e.message);
      throw e;
    }
  });
