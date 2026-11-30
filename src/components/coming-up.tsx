"use client";

import Link from "next/link";
import { useState } from "react";
import { MarkPaidButton } from "./commit-forms";
import { dueByMonth } from "@/lib/due-months";
import { formatMinor } from "@/lib/money";
import { formatDay } from "@/lib/dates";
import type { ExpectedRow } from "@/server/services/commitments";

const monthName = (ym: string, style: "short" | "long") => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: style, timeZone: "UTC" });

/** Bills due, one month at a time. */
export function ComingUp({ rows, today, home }: { rows: ExpectedRow[]; today: string; home: string }) {
  const months = dueByMonth(rows, today);
  const [at, setAt] = useState(0);
  const m = months[at];
  const money = (v: number) => formatMinor(v, home, { whole: true });
  return (
    <>
      <div className="head-row">
        <div className="seg" role="group" aria-label="Month">
          {months.map((x, i) => <button key={x.month} type="button" className="seg__opt" data-on={at === i} aria-pressed={at === i} onClick={() => setAt(i)}>{monthName(x.month, "short")}</button>)}
        </div>
        <p className="label" role="status">{monthName(m.month, "long")}: <strong>{money(m.toPayMinor)} to pay</strong>{m.paidMinor > 0 ? `, ${money(m.paidMinor)} already paid` : ""}</p>
      </div>
      {m.rows.length === 0 ? <p className="label">Nothing is due in {monthName(m.month, "long")}.</p> : (
        <div className="well table-wrap">
          <table className="ledger ledger--due">
            <thead><tr><th>Due</th><th>What</th><th className="num">Amount</th><th>Status</th><th><span className="visually-hidden">Action</span></th></tr></thead>
            <tbody>
              {m.rows.map((e) => {
                const differs = e.actualMinor !== null && e.actualMinor !== e.amountMinor;
                return (
                  <tr key={e.key}>
                    <td>{formatDay(e.dueOn)}</td>
                    <td>{e.name}</td>
                    <td className="num amt" data-kind={e.kind}>{formatMinor(-e.amountMinor, home)}</td>
                    <td>
                      {e.status === "paid" ? <>Paid{differs ? <span className="label"> {formatMinor(e.actualMinor!, home)} against {formatMinor(e.amountMinor, home)}, </span> : null}{differs && e.sourceKind === "loan" ? <Link href={`/app/plan/commitments/loans/${e.sourceId}`} className="link">Revise the EMI</Link> : null}</>
                        : e.status === "overdue" ? <span className="error">Overdue</span> : "Upcoming"}
                    </td>
                    <td>{e.status !== "paid" ? <MarkPaidButton sourceKind={e.sourceKind} sourceId={e.sourceId} dueOn={e.dueOn} /> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
