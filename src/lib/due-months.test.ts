import { test } from "node:test";
import assert from "node:assert/strict";
import { dueByMonth } from "./due-months";

const row = (dueOn: string, status: "paid" | "overdue" | "upcoming", amountMinor: number, actualMinor: number | null = null) => ({ dueOn, status, amountMinor, actualMinor });

test("coming up by month: late ones stay in this month, old paid ones drop out", () => {
  const m = dueByMonth([row("2026-11-20", "overdue", 100), row("2026-11-21", "paid", 200), row("2026-12-01", "paid", 300, 250), row("2026-12-09", "upcoming", 400), row("2027-01-01", "upcoming", 500)], "2026-12-05", 3);
  assert.deepEqual(m.map((x) => [x.month, x.rows.length, x.toPayMinor, x.paidMinor]), [["2026-12", 3, 500, 250], ["2027-01", 1, 500, 0], ["2027-02", 0, 0, 0]]);
});
