import { addMonths } from "./dates";

type Due = { dueOn: string; status: "paid" | "overdue" | "upcoming"; amountMinor: number; actualMinor: number | null };

/**
 * Payments by the month they fall due, for this month and the ones after it. Anything still unpaid from before
 * stays under this month, because it is still to be paid now; older paid ones are done and drop out.
 */
export function dueByMonth<T extends Due>(rows: T[], today: string, count = 4) {
  const first = `${today.slice(0, 7)}-01`;
  return Array.from({ length: count }, (_, i) => {
    const month = addMonths(first, i).slice(0, 7);
    const mine = rows.filter((r) => r.dueOn.slice(0, 7) === month || (i === 0 && r.status !== "paid" && r.dueOn < first));
    return {
      month,
      rows: mine,
      toPayMinor: mine.filter((r) => r.status !== "paid").reduce((s, r) => s + r.amountMinor, 0),
      paidMinor: mine.filter((r) => r.status === "paid").reduce((s, r) => s + (r.actualMinor ?? r.amountMinor), 0),
    };
  });
}
