"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { ArrowDownLeft, Check, FlaskConical, Plus, ReceiptText, RotateCcw, Save, ShoppingBag, ShoppingBasket, X, type LucideIcon } from "lucide-react";
import { SectionHead } from "./section-head";
import { saveMarksAction } from "@/app/app/commit-actions";
import { EditDialog, useCloseWhenSaved } from "./edit-dialog";
import { Field } from "./field";
import { WishFilters } from "./wish-controls";
import { applyScenario, EMPTY, eventStretch, marksToSave, readScenario, type Baseline, type PlanEvent, type Purchase, type Scenario } from "@/lib/scenario";
import { exponent, formatMinor, toMinor } from "@/lib/money";
import { daysBetween, formatDay, shiftDays } from "@/lib/dates";
import { readView, viewWishes, type ViewItem } from "@/lib/wish-view";

type Done = { key: string; name: string; date: string; kind: "income" | "expense"; amountMinor: number };
/** What the want-to-buy list knows about an item, in the order its buying plan takes them. */
export type Wish = ViewItem & { id: string };
type Props = { base: Baseline; done: Done[]; wishes: Wish[]; home: string; storeKey: string };

// What-ifs are kept on this device. `kept` stands in when storage is unavailable (a private window).
const EVENT = "budggyy-plan";
const kept = new Map<string, string>();
const subscribe = (cb: () => void) => { window.addEventListener(EVENT, cb); window.addEventListener("storage", cb); return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", cb); }; };
const read = (key: string) => { try { return localStorage.getItem(key) ?? kept.get(key) ?? ""; } catch { return kept.get(key) ?? ""; } };
const write = (key: string, value: string) => {
  kept.set(key, value);
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* kept in memory only */ }
  window.dispatchEvent(new Event(EVENT));
};

/** An amount that can be typed over. Saved when you leave the box or press Enter; emptying it goes back to the planned figure. */
function Amount({ value, home, label, changed, onChange }: { value: number; home: string; label: string; changed: boolean; onChange: (minor: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const scale = 10 ** exponent(home);
  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    if (!text) onChange(null);
    else if (Number(text.replace(/,/g, "")) === 0) onChange(0);
    else { const minor = toMinor(text, home); if (minor !== null && minor !== value) onChange(minor); }
    setDraft(null);
  };
  return (
    <input className="input plan__amount" inputMode="decimal" aria-label={label} data-changed={changed || undefined}
      value={draft ?? String(Math.round(value / scale))} onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)}
      onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setDraft(null); }} />
  );
}

/** Everything on the want-to-buy list. Switching one on tries buying it in the stretch being looked at. */
function BuyList({ base, wishes, cycle, scenario, home, onChange }: { base: Baseline; wishes: Wish[]; cycle: number; scenario: Scenario; home: string; onChange: (buy: Scenario["buy"]) => void }) {
  const [view, setView] = useState(() => readView({}));
  const money = (v: number) => formatMinor(v, home, { whole: true });
  const thisMonth = base.today.slice(0, 7);
  const shown = viewWishes([...wishes], view, thisMonth);
  const span = (i: number) => `${i === 0 ? "now" : formatDay(base.cycles[i].start)} to ${formatDay(base.cycles[i].end)}`;
  const when = (w: Wish) => !w.month ? "No date yet in your buying plan" : w.month === thisMonth ? "Your buying plan: now"
    : `Your buying plan: ${new Date(`${w.month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" })}`;
  if (!wishes.length) return <p className="label">Your want-to-buy list is empty. <Link href="/app/plan/wishlist" className="link">Add something</Link>.</p>;
  return (
    <>
      <WishFilters view={view} onChange={setView} />
      {shown.length === 0 ? <p className="label">Nothing matches these filters.</p> : (
        <ul className="well rows">
          {shown.map((w) => {
            const item = base.items.find((i) => i.id === w.id);
            if (!item) return null;
            const p = scenario.buy[w.id];
            const on = p?.cycle === cycle;
            const set = (next: Partial<Purchase>) => onChange({ ...scenario.buy, [w.id]: { cycle, how: "full", cardId: "", count: item.left, ...(on ? p : {}), ...next } });
            const off = () => onChange(Object.fromEntries(Object.entries(scenario.buy).filter(([k]) => k !== w.id)));
            const count = on ? p.count : item.left;
            return (
              <li key={w.id} className="plan__row">
                <label className="switch" title={on ? "In this stretch" : "Try buying it in this stretch"}>
                  <input type="checkbox" checked={on} aria-label={`Buy ${w.title} in this stretch`} onChange={() => (on ? off() : set({}))} />
                </label>
                <span className="plan__what">
                  <span>{w.title}</span>
                  <span className="label">{p && !on ? `In your plan for ${span(p.cycle)}. Switch on to move it here.` : when(w)}{item.left > 1 ? `, ${item.left} at ${money(item.priceMinor)} each` : ""}</span>
                </span>
                <span className="plan__act" />
                <span className="plan__sum">{money(item.priceMinor * count)}</span>
                {on && (item.left > 1 || item.emi || base.cards.length > 0) && (
                  <div className="plan__opts">
                    {item.left > 1 && (
                      <Field label="How many"><input className="input" type="number" min={1} max={item.left} value={count} onChange={(e) => set({ count: Math.min(item.left, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} /></Field>
                    )}
                    {item.emi && (
                      <Field label="Payment"><select className="input" value={p.how} onChange={(e) => set({ how: e.target.value === "emi" ? "emi" : "full" })}><option value="full">All at once</option><option value="emi">EMI, {item.emi.tenure} months</option></select></Field>
                    )}
                    {base.cards.length > 0 && (
                      <Field label="Paid with" hint="On a card, the money leaves your bank when that card bill is due.">
                        <select className="input" value={p.cardId} onChange={(e) => set({ cardId: e.target.value })}><option value="">Bank or cash</option>{base.cards.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                      </Field>
                    )}
                  </div>
                )}
                {on && (() => {
                  const card = base.cards.find((c) => c.id === p.cardId);
                  return card && card.availableMinor != null && item.priceMinor * count > card.availableMinor
                    ? <p className="error plan__opts">This is more than the {money(Math.max(0, card.availableMinor))} left on {card.name}&rsquo;s limit.</p> : null;
                })()}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function LineForm({ cycle, home, onAdd }: { cycle: number; home: string; onAdd: (l: Scenario["lines"][number]) => void }) {
  const [state, setState] = useState<{ ok?: boolean }>({});
  const [error, setError] = useState("");
  useCloseWhenSaved(state);
  return (
    <form className="tx-form" action={(f) => {
      const name = String(f.get("name") ?? "").trim();
      const amountMinor = toMinor(String(f.get("amount") ?? ""), home);
      if (!name || amountMinor === null) return setError("Give it a name and an amount above zero.");
      onAdd({ id: `line-${Date.now()}`, name, amountMinor, kind: f.get("kind") === "income" ? "income" : "expense", cycle, repeat: f.get("repeat") === "on" });
      setState({ ok: true });
    }}>
      <Field label="Name"><input className="input" name="name" placeholder="Trip, bonus, new gym" required /></Field>
      <Field label="Amount"><input className="input" name="amount" inputMode="decimal" required /></Field>
      <Field label="Money"><select className="input" name="kind" defaultValue="expense"><option value="expense">Going out</option><option value="income">Coming in</option></select></Field>
      <label className="switch"><input type="checkbox" name="repeat" />Every salary after this too</label>
      <button type="submit" className="btn btn--primary">Add to plan</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

/** Ticks a payment off inside the planner. Nothing is recorded until Save. */
function Tick({ on, income, name, onToggle }: { on: boolean; income: boolean; name: string; onToggle: () => void }) {
  const label = income ? "Mark received" : "Mark paid";
  return (
    <button type="button" className="pill pill--outline" aria-pressed={on} data-suggested={on || undefined} aria-label={`${label}: ${name}`} onClick={onToggle}>
      <Check size={14} aria-hidden /> {on ? (income ? "Received" : "Paid") : label}
    </button>
  );
}

/** This stretch and the next three, as a simulation. Only "Save to records" changes your records. */
export function MonthPlanner({ base, done, wishes, home, storeKey }: Props) {
  const raw = useSyncExternalStore(subscribe, () => read(storeKey), () => "");
  const s = useMemo(() => readScenario(raw || null, base), [raw, base]);
  const results = useMemo(() => applyScenario(base, s), [base, s]);
  const [at, setAt] = useState(0);
  const save = (next: Scenario) => write(storeKey, JSON.stringify(next));
  const money = (v: number) => formatMinor(v, home, { whole: true });

  const cycle = base.cycles[at];
  const r = results[at];
  const nextStart = shiftDays(cycle.end, 1);
  const before = base.byPayday ? `before salary on ${formatDay(nextStart)}` : `at the end of ${formatDay(cycle.end)}`;
  const inCycle = base.events.filter((e) => eventStretch(base, e) === at);
  const changed = Object.keys(s.buy).length + s.skip.length + Object.keys(s.amount).length + Object.keys(s.everyday).length + s.lines.length + s.paid.length > 0;
  const marks = marksToSave(base, s);
  const missed = base.missed ?? [];
  const [saving, startSave] = useTransition();
  const [saveError, setSaveError] = useState("");
  const toggle = (key: string) => { setSaveError(""); save({ ...s, paid: s.paid.includes(key) ? s.paid.filter((k) => k !== key) : [...s.paid, key] }); };
  const saveMarks = () => startSave(async () => {
    setSaveError("");
    try {
      const r = await saveMarksAction(marks.map(({ key, sourceKind, sourceId, dueOn, amountMinor }) => ({ key, sourceKind, sourceId, dueOn, amountMinor })));
      // read afresh: the screen may have been changed while this was saving
      const now = readScenario(read(storeKey) || null, base);
      save({ ...now, paid: now.paid.filter((k) => !r.saved.includes(k)), amount: Object.fromEntries(Object.entries(now.amount).filter(([k]) => !r.saved.includes(k))) });
      setSaveError(r.error ?? "");
    } catch { setSaveError("Could not save. Check your connection and try again."); }
  });
  const soon = shiftDays(base.today, 7);

  const days = daysBetween(cycle.start, cycle.end) + 1;
  const estimate = base.everyday[at] ?? 0;
  const everydayNote = String(at) in s.everyday ? `Your own figure. The app's estimate was ${money(estimate)}.`
    : estimate === 0 ? "There is no estimate yet, so nothing is counted. Type what you expect to spend."
    : `About ${money(estimate / days)} a day for ${days} ${days === 1 ? "day" : "days"}, estimated from ${base.basis === "budgets" ? "your budgets and your spending in recent months" : "your spending in recent months"}. Type your own figure to change it.`;
  const without = <T,>(o: Record<string, T>, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));
  const setAmount = (e: PlanEvent, v: number | null) => save({ ...s, amount: v === null || v === e.amountMinor ? without(s.amount, e.key) : { ...s.amount, [e.key]: v } });

  const eventRow = (e: PlanEvent) => {
    const ticked = s.paid.includes(e.key);
    const off = s.skip.includes(e.key) && !ticked;
    const markable = (e.type === "rule" || e.type === "loan") && (at === 0 || e.dueOn <= soon);
    return (
      <li key={e.key} className="plan__row" data-off={off || undefined}>
        <label className="switch" title={off ? "Left out of the plan" : "Counted in the plan"}>
          <input type="checkbox" checked={!off} disabled={ticked} aria-label={`Count ${e.name}`} onChange={() => save({ ...s, skip: off ? s.skip.filter((k) => k !== e.key) : [...s.skip, e.key] })} />
        </label>
        <span className="plan__what">
          <span>{e.name}</span>
          <span className="label">
            {e.late ? `Late, was due ${formatDay(e.dueOn)}` : e.chargedOn ? `On ${e.cardName} ${formatDay(e.chargedOn)}, paid ${formatDay(e.date)}` : formatDay(e.date)}
            {e.date > cycle.end ? ", on payday, so paid before that salary" : ""}
            {off ? ", left out" : ""}{ticked ? `, marked ${e.kind === "income" ? "received" : "paid"}, not saved yet` : ""}
          </span>
        </span>
        <span className="plan__act">{(markable || ticked) && <Tick on={ticked} income={e.kind === "income"} name={e.name} onToggle={() => toggle(e.key)} />}</span>
        <Amount value={s.amount[e.key] ?? e.amountMinor} home={home} label={`Amount for ${e.name}`} changed={e.key in s.amount} onChange={(v) => setAmount(e, v)} />
      </li>
    );
  };
  const group = (title: string, icon: LucideIcon, total: number, children: React.ReactNode, tools?: React.ReactNode, note?: string) => (
    <section className="stack-sm" aria-label={title}>
      <div className="plan__head"><SectionHead icon={icon}>{title}</SectionHead><p className="row__value">{money(total)}{note && <span className="label"> {note}</span>}</p></div>
      {children}
      {tools}
    </section>
  );

  const incoming = inCycle.filter((e) => e.kind === "income");
  const outgoing = inCycle.filter((e) => e.kind === "expense");
  const doneHere = at === 0 ? done : [];
  const doneRow = (d: Done) => (
    <li key={d.key} className="plan__row" data-done>
      <span className="plan__tick" aria-hidden>✓</span>
      <span className="plan__what"><span>{d.name}</span><span className="label">{d.kind === "income" ? "Received" : "Paid"}, {formatDay(d.date)}</span></span>
      <span className="plan__act" />
      <span className="plan__sum">{money(d.amountMinor)}</span>
    </li>
  );
  const whatIfs = [...r.purchases.map((p) => ({ ...p, buy: true })), ...r.extras.map((x) => ({ ...x, note: x.amountMinor < 0 ? "Coming in" : "What-if", buy: false }))];
  const whatIfTotal = whatIfs.reduce((t, w) => t + w.amountMinor, 0);
  // a purchase line's key is the item id, with a suffix for its down payment and instalments
  const dropLine = (key: string, buy: boolean) => save(buy ? { ...s, buy: without(s.buy, key.replace(/-(down|emi\d+)$/, "")) } : { ...s, lines: s.lines.filter((l) => l.id !== key) });

  return (
    <div className="stack">
      <div className="plan__strip" role="group" aria-label="Choose a stretch">
        {base.cycles.map((c, i) => (
          <button key={c.start} type="button" className="well plan__tab" aria-pressed={at === i} onClick={() => setAt(i)}>
            <span className="label">{i === 0 ? "Now" : formatDay(c.start)} to {formatDay(c.end)}</span>
            <span className="plan__fig" data-state={results[i].state}>{money(results[i].closing)}</span>
            <span className="label">{results[i].state === "short" ? "short" : results[i].state === "aside" ? "dips into set-aside" : "left"}</span>
          </button>
        ))}
      </div>

      <section className="summary" aria-label="Summary" aria-live="polite">
        <p className="summary__figure" data-bad={r.state === "short" || undefined}>{money(r.closing)}</p>
        <p className="summary__caption">
          {r.state === "short" ? "Short" : "Left"} {before}. Starts with {money(r.opening)}, {money(r.income)} comes in, {money(r.bills + r.everyday + whatIfTotal)} goes out.
          {r.state === "aside" && ` That is below the ${money(r.aside)} you have set aside.`}
        </p>
        {changed && <button type="button" className="pill pill--outline plan__reset" onClick={() => { setSaveError(""); save(EMPTY); }}><RotateCcw size={14} aria-hidden /> Reset all changes</button>}
      </section>

      {(marks.length > 0 || saveError) && (
        <section className="well plan__save" aria-label="Not saved yet">
          {marks.length > 0 && (
            <>
              <div className="plan__what">
                <span>{marks.length} marked, not saved yet</span>
                <span className="label">{marks.map((m) => `${m.name} ${formatMinor(m.amountMinor, home)} ${m.kind === "income" ? "received" : "paid"}, due ${formatDay(m.dueOn)}`).join("; ")}</span>
              </div>
              <button type="button" className="btn btn--primary" disabled={saving} onClick={saveMarks}><Save size={16} aria-hidden /> {saving ? "Saving" : "Save to records"}</button>
            </>
          )}
          {saveError && <p className="error" role="alert">{saveError}</p>}
        </section>
      )}

      {at === 0 && missed.length > 0 && (
        <section className="stack-sm" aria-label="Not received yet">
          <h2>Not received yet</h2>
          <ul className="well rows">
            {missed.map((m) => (
              <li key={m.key} className="plan__row">
                <span />
                <span className="plan__what"><span>{m.name}</span><span className="label">Expected {formatDay(m.date)}, {s.paid.includes(m.key) ? "marked received, not saved yet" : "not counted"}</span></span>
                <span className="plan__act"><Tick on={s.paid.includes(m.key)} income name={m.name} onToggle={() => toggle(m.key)} /></span>
                <Amount value={s.amount[m.key] ?? m.amountMinor} home={home} label={`Amount for ${m.name}`} changed={m.key in s.amount}
                  onChange={(v) => save({ ...s, amount: v === null || v === m.amountMinor ? without(s.amount, m.key) : { ...s.amount, [m.key]: v } })} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {group("Money in", ArrowDownLeft, r.income, incoming.length + doneHere.filter((d) => d.kind === "income").length === 0 ? <p className="label">Nothing is expected in this stretch.</p> : (
        <ul className="well rows">{doneHere.filter((d) => d.kind === "income").map(doneRow)}{incoming.map(eventRow)}</ul>
      ), undefined, doneHere.some((d) => d.kind === "income") ? "still to come" : undefined)}

      {group("Bills and EMIs", ReceiptText, r.bills, outgoing.length + doneHere.filter((d) => d.kind === "expense").length === 0 ? <p className="label">No bills fall in this stretch.</p> : (
        <ul className="well rows">{doneHere.filter((d) => d.kind === "expense").map(doneRow)}{outgoing.map(eventRow)}</ul>
      ), undefined, doneHere.some((d) => d.kind === "expense") ? "still to come" : undefined)}
      {at === 0 && done.length > 0 && <p className="label">Ticked ones are already in your balance, so they are not counted again.</p>}

      {group("Day-to-day spending", ShoppingBasket, r.everyday, (
        <ul className="well rows">
          <li className="plan__row plan__row--long">
            <span className="plan__tick" aria-hidden><ShoppingBasket size={20} /></span>
            <span className="plan__what"><span>Everything that is not a bill</span><span className="label">Groceries, food, fuel, shopping and the like. {everydayNote}</span></span>
            <span className="plan__act" />
            <Amount value={r.everyday} home={home} label="Day-to-day spending" changed={String(at) in s.everyday}
              onChange={(v) => save({ ...s, everyday: v === null ? without(s.everyday, String(at)) : { ...s.everyday, [at]: v } })} />
          </li>
        </ul>
      ))}

      {group("What if", FlaskConical, whatIfTotal, whatIfs.length === 0 ? <p className="label">Switch on something from your list below, or add a one-off, to see what would be left.</p> : (
        <ul className="well rows">
          {whatIfs.map((w) => (
            <li key={w.key} className="plan__row">
              <span />
              <span className="plan__what"><span>{w.name}</span>{w.note && <span className="label">{w.note}</span>}</span>
              <span className="plan__act"><button type="button" className="icon-btn" aria-label={`Take ${w.name} out of the plan`} title="Take out" onClick={() => dropLine(w.key, w.buy)}><X size={16} aria-hidden /></button></span>
              <span className="plan__sum">{money(Math.abs(w.amountMinor))}</span>
            </li>
          ))}
        </ul>
      ), (
        <div className="head-actions">
          <EditDialog label="Add a one-off" trigger={<><Plus size={14} aria-hidden /> Add a one-off</>}>
            <LineForm cycle={at} home={home} onAdd={(l) => save({ ...s, lines: [...s.lines, l] })} />
          </EditDialog>
        </div>
      ))}

      <section className="stack-sm" aria-label="Want to buy">
        <SectionHead icon={ShoppingBag}>Want to buy</SectionHead>
        <BuyList base={base} wishes={wishes} cycle={at} scenario={s} home={home} onChange={(buy) => save({ ...s, buy })} />
      </section>

      <p className="label">This is a simulation. Your records change only when you press Save to records, and only for what you marked paid or received. Everything else stays on this device as a what-if.</p>
    </div>
  );
}
