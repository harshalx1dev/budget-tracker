import { addMonths, shiftDays } from "./dates";

/** Day `day` of a YYYY-MM month, or its last day when the month is shorter. */
const onDay = (ym: string, day: number) => {
  const last = shiftDays(addMonths(`${ym}-01`, 1), -1);
  const d = `${ym}-${String(day).padStart(2, "0")}`;
  return d > last ? last : d;
};
const move = (ym: string, n: number) => addMonths(`${ym}-01`, n).slice(0, 7);

/** The last bill made on or before today, when it must be paid, and when the next one is made. */
export function cardDates(statementDay: number, dueDay: number, today: string) {
  let ym = today.slice(0, 7);
  if (onDay(ym, statementDay) > today) ym = move(ym, -1);
  const statementOn = onDay(ym, statementDay);
  const dueOn = onDay(ym, dueDay) > statementOn ? onDay(ym, dueDay) : onDay(move(ym, 1), dueDay);
  return { statementOn, dueOn, nextStatementOn: onDay(move(ym, 1), statementDay) };
}

/**
 * What is still to pay on the last bill. Everything owed when it was made, less whatever has reached the card
 * since. Spending after the bill date belongs to the next one.
 */
export function cardBill(i: { statementDay: number; dueDay: number; today: string; openingBalanceMinor: number; rows: { on: string; kind: "income" | "expense"; amountMinor: number }[] }) {
  const dates = cardDates(i.statementDay, i.dueDay, i.today);
  let owed = -i.openingBalanceMinor, paid = 0, unbilled = 0;
  for (const r of i.rows) {
    if (r.on <= dates.statementOn) owed += r.kind === "expense" ? r.amountMinor : -r.amountMinor;
    else if (r.kind === "income") paid += r.amountMinor;
    else unbilled += r.amountMinor;
  }
  const toPay = Math.max(0, owed - paid);
  return { ...dates, billed: Math.max(0, owed), toPay, unbilled: Math.max(0, unbilled - Math.max(0, paid - Math.max(0, owed))), overdue: toPay > 0 && dates.dueOn < i.today };
}

/** When money charged to a card on `on` actually leaves the bank: the due date of the first bill made after it. */
export function cardPayDate(card: { statementDay: number; dueDay: number }, on: string) {
  // the first bill date on or after `on` is the last bill date on or before a month later
  for (let d = 0; d < 62; d++) {
    const day = shiftDays(on, d);
    const bill = cardDates(card.statementDay, card.dueDay, day);
    if (bill.statementOn >= on) return bill.dueOn;
  }
  return on;
}

type DatedCard = { id: string; name: string; statementDay: number; dueDay: number; bill: { toPay: number; unbilled: number; dueOn: string } };

/**
 * What each card will take from the bank, and when: the bill already made, then spending since it and charges still
 * to come, added up under the bill that will carry them.
 */
export function cardOutflows(cards: DatedCard[], charges: { accountId: string | null; on: string; amountMinor: number }[], today: string) {
  return cards.flatMap((c) => {
    const next = new Map<string, number>();
    const spent = [{ on: today, amountMinor: c.bill.unbilled }, ...charges.filter((x) => x.accountId === c.id)];
    for (const s of spent) {
      if (s.amountMinor <= 0) continue;
      const due = cardPayDate(c, s.on < today ? today : s.on);
      next.set(due, (next.get(due) ?? 0) + s.amountMinor);
    }
    return [
      ...(c.bill.toPay > 0 ? [{ name: `${c.name} bill`, amountMinor: c.bill.toPay, dueOn: c.bill.dueOn }] : []),
      ...[...next].map(([dueOn, amountMinor]) => ({ name: `${c.name} next bill`, amountMinor, dueOn })),
    ];
  });
}
