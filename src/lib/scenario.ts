import { cardPayDate } from "./card";
import { shiftDays } from "./dates";
import { pmt } from "./schedule";

export { cardPayDate };

/**
 * The month planner's arithmetic. A "cycle" runs from one payday to the day before the next (the first starts
 * today), so what is left at the end of a cycle is what remains just before salary. Nothing here writes data: a
 * scenario is a set of what-ifs laid over what is really planned, plus the payments ticked off but not yet saved.
 */
export type Cycle = { start: string; end: string };
export type PlanEvent = {
  key: string; name: string; date: string; kind: "income" | "expense"; amountMinor: number;
  type: "rule" | "loan" | "card" | "deposit"; sourceId: string; dueOn: string; late?: boolean;
  /** set when it goes on a card: the day it is charged, as opposed to `date`, when the money leaves the bank */
  chargedOn?: string; cardName?: string;
};
export type PlanItem = { id: string; title: string; priceMinor: number; left: number; emi: { downMinor: number; tenure: number; ratePct: number } | null };
export type PlanCard = { id: string; name: string; statementDay: number; dueDay: number; availableMinor?: number | null };
export type Baseline = {
  today: string; byPayday: boolean; startMinor: number; cycles: Cycle[]; events: PlanEvent[]; everyday: number[]; held: number[];
  items: PlanItem[]; cards: PlanCard[];
  /** what the day-to-day estimate rests on */
  basis?: "budgets" | "recent" | "none";
  /** income whose day passed without arriving: not counted unless it is marked received */
  missed?: PlanEvent[];
};

export type Purchase = { cycle: number; how: "full" | "emi"; cardId: string; count: number };
export type ExtraLine = { id: string; name: string; amountMinor: number; kind: "income" | "expense"; cycle: number; repeat: boolean };
export type Scenario = { buy: Record<string, Purchase>; skip: string[]; amount: Record<string, number>; everyday: Record<string, number>; lines: ExtraLine[]; paid: string[] };

export const EMPTY: Scenario = { buy: {}, skip: [], amount: {}, everyday: {}, lines: [], paid: [] };

export type Line = { key: string; name: string; amountMinor: number; note?: string };
export type CycleResult = {
  opening: number; income: number; bills: number; everyday: number; purchases: Line[]; extras: Line[]; closing: number; aside: number;
  state: "ok" | "aside" | "short";
};

const cycleOf = (cycles: Cycle[], date: string) => cycles.findIndex((c) => date >= c.start && date <= c.end);

/**
 * The stretch whose money pays something. A card bill due on a payday cannot wait for that day's salary, so the
 * stretch before it pays.
 */
export function stretchOf(b: Pick<Baseline, "cycles" | "byPayday" | "today">, date: string, onCard: boolean) {
  return cycleOf(b.cycles, onCard && b.byPayday && date > b.today ? shiftDays(date, -1) : date);
}

export const eventStretch = (b: Pick<Baseline, "cycles" | "byPayday" | "today">, e: PlanEvent) => stretchOf(b, e.date, e.type === "card" || Boolean(e.chargedOn));

export function applyScenario(base: Baseline, s: Scenario): CycleResult[] {
  const n = base.cycles.length;
  const purchases: Line[][] = Array.from({ length: n }, () => []);
  const out = new Array<number>(n).fill(0);
  const spend = (cycle: number, line: Line) => { if (cycle >= 0 && cycle < n) { purchases[cycle].push(line); out[cycle] += line.amountMinor; } };

  for (const [id, p] of Object.entries(s.buy)) {
    const item = base.items.find((i) => i.id === id);
    if (!item || p.cycle < 0 || p.cycle >= n) continue;
    const count = Math.min(Math.max(1, p.count), item.left);
    const total = item.priceMinor * count;
    const card = base.cards.find((c) => c.id === p.cardId);
    const bought = base.cycles[p.cycle].start;
    const name = count > 1 ? `${item.title} x ${count}` : item.title;
    // a card purchase shows when its bill is paid, which may be past the last cycle shown
    const pay = (on: string, cycle: number, key: string, amountMinor: number, note?: string) => {
      if (!card) return spend(cycle, { key, name, amountMinor, note });
      const due = cardPayDate(card, on);
      spend(stretchOf(base, due, true), { key, name, amountMinor, note: `${note ? `${note}, ` : ""}on ${card.name}` });
    };
    if (p.how === "emi" && item.emi) {
      const down = Math.min(item.emi.downMinor, total);
      if (down) pay(bought, p.cycle, `${id}-down`, down, "down payment");
      const monthly = pmt(total - down, item.emi.ratePct, item.emi.tenure);
      // instalments start the cycle after buying
      for (let k = 1; k <= item.emi.tenure && p.cycle + k < n; k++) pay(base.cycles[p.cycle + k].start, p.cycle + k, `${id}-emi${k}`, monthly, `EMI ${k} of ${item.emi.tenure}`);
    } else pay(bought, p.cycle, id, total);
  }

  let opening = base.startMinor;
  return base.cycles.map((_, i) => {
    let income = 0, bills = 0;
    // late income that has been marked as received is in hand now, so it counts in the first stretch
    const arrived = i === 0 ? (base.missed ?? []).filter((e) => s.paid.includes(e.key)) : [];
    for (const e of [...base.events.filter((e) => eventStretch(base, e) === i), ...arrived]) {
      // something marked as paid has happened, so it cannot also be left out
      if (s.skip.includes(e.key) && !s.paid.includes(e.key)) continue;
      const amount = s.amount[e.key] ?? e.amountMinor;
      if (e.kind === "income") income += amount; else bills += amount;
    }
    const extras = s.lines.filter((l) => l.cycle === i || (l.repeat && i > l.cycle))
      .map((l) => ({ key: l.id, name: l.name, amountMinor: l.kind === "income" ? -l.amountMinor : l.amountMinor }));
    const everyday = s.everyday[String(i)] ?? base.everyday[i] ?? 0;
    const closing = opening + income - bills - everyday - out[i] - extras.reduce((t, l) => t + l.amountMinor, 0);
    const aside = base.held[i] ?? 0;
    const result: CycleResult = { opening, income, bills, everyday, purchases: purchases[i], extras, closing, aside, state: closing < 0 ? "short" : closing < aside ? "aside" : "ok" };
    opening = closing;
    return result;
  });
}

/** What Save would record: every planned bill or income ticked off in the planner, at the amount shown there. */
export function marksToSave(base: Baseline, s: Scenario) {
  return [...(base.missed ?? []), ...base.events].flatMap((e) => (s.paid.includes(e.key) && (e.type === "rule" || e.type === "loan")
    ? [{ key: e.key, name: e.name, kind: e.kind, sourceKind: e.type, sourceId: e.sourceId, dueOn: e.dueOn, amountMinor: s.amount[e.key] ?? e.amountMinor }] : []));
}

/** Reads a saved scenario, dropping anything that no longer points at something real. */
export function readScenario(raw: string | null, base: Baseline): Scenario {
  let s: Partial<Scenario> = {};
  try { s = JSON.parse(raw ?? "{}") as Partial<Scenario>; } catch { /* a damaged save starts over */ }
  const keys = new Set(base.events.map((e) => e.key));
  const markable = new Set([...(base.missed ?? []), ...base.events].map((e) => e.key));
  const ids = new Set(base.items.map((i) => i.id));
  return {
    buy: Object.fromEntries(Object.entries(s.buy ?? {}).filter(([id]) => ids.has(id))),
    skip: (s.skip ?? []).filter((k) => keys.has(k)),
    amount: Object.fromEntries(Object.entries(s.amount ?? {}).filter(([k]) => markable.has(k))),
    everyday: s.everyday ?? {},
    lines: s.lines ?? [],
    // once a payment is recorded it leaves the plan, and its tick goes with it
    paid: (s.paid ?? []).filter((k) => markable.has(k)),
  };
}

/** Everyday spending for a stretch of days, from a figure per calendar month spread over the days it covers. */
export function everydayFor(cycle: Cycle, months: { month: string; amountMinor: number; days: number }[]) {
  let total = 0;
  for (let d = cycle.start; d <= cycle.end; d = shiftDays(d, 1)) {
    const m = months.find((x) => x.month === d.slice(0, 7)) ?? months.at(-1);
    if (m && m.days > 0) total += m.amountMinor / m.days;
  }
  return Math.round(total);
}
