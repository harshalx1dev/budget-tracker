import { test } from "node:test";
import assert from "node:assert/strict";
import { applyScenario, cardPayDate, EMPTY, everydayFor, readScenario, type Baseline, type PlanEvent } from "./scenario";

const event = (key: string, date: string, kind: "income" | "expense", amountMinor: number): PlanEvent => ({ key, name: key, date, kind, amountMinor, type: "rule", sourceId: key, dueOn: date });
const base: Baseline = {
  today: "2026-11-29", byPayday: true, startMinor: 10000,
  cycles: [{ start: "2026-11-29", end: "2026-11-29" }, { start: "2026-11-30", end: "2026-12-30" }, { start: "2026-12-31", end: "2027-01-30" }, { start: "2027-01-31", end: "2027-02-27" }],
  events: [event("pay1", "2026-11-30", "income", 50000), event("rent1", "2026-12-02", "expense", 20000), event("pay2", "2026-12-31", "income", 50000)],
  everyday: [0, 5000, 5000, 5000], held: [0, 0, 0, 0],
  items: [{ id: "tv", title: "TV", priceMinor: 60000, left: 1, emi: { downMinor: 0, tenure: 6, ratePct: 0 } }, { id: "light", title: "Light", priceMinor: 500, left: 14, emi: null }],
  cards: [{ id: "c", name: "Card", statementDay: 15, dueDay: 5 }],
};

test("planner: what is left is measured just before the next salary", () => {
  const r = applyScenario(base, EMPTY);
  assert.equal(r[0].closing, 10000); // today, before salary
  assert.equal(r[1].closing, 10000 + 50000 - 20000 - 5000);
  assert.equal(r[2].opening, r[1].closing);
  assert.equal(r[2].closing, r[1].closing + 50000 - 5000);
});

test("planner: buying outright, on EMI and in part", () => {
  const plain = applyScenario(base, EMPTY);
  const full = applyScenario(base, { ...EMPTY, buy: { tv: { cycle: 1, how: "full", cardId: "", count: 1 } } });
  assert.equal(full[1].closing, plain[1].closing - 60000);
  assert.equal(full[1].state, "short");
  assert.equal(full[3].closing, plain[3].closing - 60000);
  const emi = applyScenario(base, { ...EMPTY, buy: { tv: { cycle: 1, how: "emi", cardId: "", count: 1 } } });
  assert.deepEqual(emi.map((c, i) => plain[i].closing - c.closing), [0, 0, 10000, 20000]);
  const some = applyScenario(base, { ...EMPTY, buy: { light: { cycle: 0, how: "full", cardId: "", count: 20 } } });
  assert.equal(some[0].closing, 10000 - 14 * 500);
});

test("planner: a card purchase leaves the bank when that bill is due", () => {
  assert.equal(cardPayDate(base.cards[0], "2026-11-30"), "2027-01-05");
  assert.equal(cardPayDate(base.cards[0], "2026-12-15"), "2027-01-05");
  const r = applyScenario(base, { ...EMPTY, buy: { tv: { cycle: 1, how: "full", cardId: "c", count: 1 } } });
  assert.deepEqual([r[1].purchases.length, r[2].purchases.length], [0, 1]);
});

test("planner: leaving out, changing amounts and what-if lines", () => {
  const r = applyScenario(base, { ...EMPTY, skip: ["rent1"], amount: { pay1: 40000 }, everyday: { 1: 0 }, lines: [{ id: "x", name: "Gym", amountMinor: 1000, kind: "expense", cycle: 1, repeat: true }, { id: "y", name: "Bonus", amountMinor: 3000, kind: "income", cycle: 1, repeat: false }] });
  assert.equal(r[1].closing, 10000 + 40000 - 1000 + 3000);
  assert.equal(r[2].closing, r[1].closing + 50000 - 5000 - 1000);
});

test("planner: money set aside is flagged, and a stale save is cleaned", () => {
  assert.equal(applyScenario({ ...base, held: [20000, 0, 0, 0] }, EMPTY)[0].state, "aside");
  const s = readScenario(JSON.stringify({ skip: ["gone", "rent1"], buy: { nope: {} } }), base);
  assert.deepEqual([s.skip, s.buy], [["rent1"], {}]);
  assert.deepEqual(readScenario("{broken", base), EMPTY);
  assert.equal(everydayFor({ start: "2026-11-29", end: "2026-12-02" }, [{ month: "2026-11", amountMinor: 200, days: 2 }, { month: "2026-12", amountMinor: 3100, days: 31 }]), 400);
});
