"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Plus, RotateCcw, ShoppingBag, X } from "lucide-react";
import { MarkPaidButton } from "./commit-forms";
import { EditDialog, useCloseWhenSaved } from "./edit-dialog";
import { Field } from "./field";
import { applyScenario, readScenario, type Baseline, type PlanEvent, type Purchase, type Scenario } from "@/lib/scenario";
import { exponent, formatMinor, toMinor } from "@/lib/money";
import { formatDay, shiftDays } from "@/lib/dates";

type Done = { key: string; name: string; date: string; kind: "income" | "expense"; amountMinor: number };
type Missed = { key: string; name: string; date: string; amountMinor: number; type: "rule" | "loan"; sourceId: string };
type Props = { base: Baseline; done: Done[]; missed: Missed[]; home: string; storeKey: string };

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

function BuyForm({ base, cycle, scenario, home, onAdd }: { base: Baseline; cycle: number; scenario: Scenario; home: string; onAdd: (id: string, p: Purchase) => void }) {
  const [state, setState] = useState<{ ok?: boolean }>({});
  useCloseWhenSaved(state);
  const open = base.items.filter((i) => scenario.buy[i.id]?.cycle !== cycle);
  const [id, setId] = useState(open[0]?.id ?? "");
  const item = base.items.find((i) => i.id === id);
  if (!item) return <p className="label tx-form">Everything on your want-to-buy list is already in this stretch.</p>;
  return (
    <form className="tx-form" action={(f) => {
      onAdd(id, { cycle, count: Number(f.get("count") ?? 1) || 1, how: f.get("how") === "emi" ? "emi" : "full", cardId: String(f.get("card") ?? "") });
      setState({ ok: true });
    }}>
      <Field label="What">
        <select className="input" value={id} onChange={(e) => setId(e.target.value)}>
          {open.map((i) => <option key={i.id} value={i.id}>{i.title}, {formatMinor(i.priceMinor, home, { whole: true })}{scenario.buy[i.id] ? " (moves here)" : ""}</option>)}
        </select>
      </Field>
      {item.left > 1 && <Field label={`How many (${item.left} wanted)`}><input key={id} className="input" name="count" type="number" min={1} max={item.left} defaultValue={item.left} /></Field>}
      {item.emi && <Field label="Payment"><select key={id} className="input" name="how" defaultValue="full"><option value="full">All at once</option><option value="emi">EMI, {item.emi.tenure} months</option></select></Field>}
      {base.cards.length > 0 && (
        <Field label="Paid with" hint="On a card, the money leaves your bank when that card bill is due.">
          <select className="input" name="card" defaultValue=""><option value="">Bank or cash</option>{base.cards.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </Field>
      )}
      <button type="submit" className="btn btn--primary">Add to plan</button>
    </form>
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

/** This stretch and the next three, with what-ifs laid over them. Only "Mark paid" changes your records. */
export function MonthPlanner({ base, done, missed, home, storeKey }: Props) {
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
  const inCycle = base.events.filter((e) => e.date >= cycle.start && e.date <= cycle.end);
  const changed = Object.keys(s.buy).length + s.skip.length + Object.keys(s.amount).length + Object.keys(s.everyday).length + s.lines.length > 0;
  const soon = shiftDays(base.today, 7);

  const without = <T,>(o: Record<string, T>, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));
  const setAmount = (e: PlanEvent, v: number | null) => save({ ...s, amount: v === null || v === e.amountMinor ? without(s.amount, e.key) : { ...s.amount, [e.key]: v } });

  const eventRow = (e: PlanEvent) => {
    const off = s.skip.includes(e.key);
    const markable = (e.type === "rule" || e.type === "loan") && (at === 0 || e.dueOn <= soon);
    return (
      <li key={e.key} className="plan__row" data-off={off || undefined}>
        <label className="switch" title={off ? "Left out of the plan" : "Counted in the plan"}>
          <input type="checkbox" checked={!off} aria-label={`Count ${e.name}`} onChange={() => save({ ...s, skip: off ? s.skip.filter((k) => k !== e.key) : [...s.skip, e.key] })} />
        </label>
        <span className="plan__what">
          <span>{e.name}</span>
          <span className="label">
            {e.late ? `Late, was due ${formatDay(e.dueOn)}` : e.chargedOn ? `On ${e.cardName} ${formatDay(e.chargedOn)}, paid ${formatDay(e.date)}` : formatDay(e.date)}
            {off ? ", left out" : ""}
          </span>
        </span>
        <span className="plan__act">{markable && <MarkPaidButton sourceKind={e.type as "rule" | "loan"} sourceId={e.sourceId} dueOn={e.dueOn} label={e.kind === "income" ? "Mark received" : "Mark paid"} />}</span>
        <Amount value={s.amount[e.key] ?? e.amountMinor} home={home} label={`Amount for ${e.name}`} changed={e.key in s.amount} onChange={(v) => setAmount(e, v)} />
      </li>
    );
  };
  const group = (title: string, total: number, children: React.ReactNode, tools?: React.ReactNode, note?: string) => (
    <section className="stack-sm" aria-label={title}>
      <div className="plan__head"><h2>{title}</h2><p className="row__value">{money(total)}{note && <span className="label"> {note}</span>}</p></div>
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
        {changed && <button type="button" className="pill pill--outline plan__reset" onClick={() => save({ buy: {}, skip: [], amount: {}, everyday: {}, lines: [] })}><RotateCcw size={14} aria-hidden /> Reset all changes</button>}
      </section>

      {at === 0 && missed.length > 0 && (
        <section className="stack-sm" aria-label="Not received yet">
          <h2>Not received yet</h2>
          <ul className="well rows">
            {missed.map((m) => (
              <li key={m.key} className="plan__row">
                <span />
                <span className="plan__what"><span>{m.name}</span><span className="label">Expected {formatDay(m.date)}, not counted</span></span>
                <span className="plan__act"><MarkPaidButton sourceKind={m.type} sourceId={m.sourceId} dueOn={m.date} label="Mark received" /></span>
                <span className="plan__sum">{money(m.amountMinor)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {group("Money in", r.income, incoming.length + doneHere.filter((d) => d.kind === "income").length === 0 ? <p className="label">Nothing is expected in this stretch.</p> : (
        <ul className="well rows">{doneHere.filter((d) => d.kind === "income").map(doneRow)}{incoming.map(eventRow)}</ul>
      ), undefined, doneHere.some((d) => d.kind === "income") ? "still to come" : undefined)}

      {group("Bills and EMIs", r.bills, outgoing.length + doneHere.filter((d) => d.kind === "expense").length === 0 ? <p className="label">No bills fall in this stretch.</p> : (
        <ul className="well rows">{doneHere.filter((d) => d.kind === "expense").map(doneRow)}{outgoing.map(eventRow)}</ul>
      ), undefined, doneHere.some((d) => d.kind === "expense") ? "still to come" : undefined)}
      {at === 0 && done.length > 0 && <p className="label">Ticked ones are already in your balance, so they are not counted again.</p>}

      {group("Day-to-day spending", r.everyday, (
        <ul className="well rows">
          <li className="plan__row">
            <span />
            <span className="plan__what"><span>Food, travel and the rest</span><span className="label">{String(at) in s.everyday ? "Your figure" : "Estimated from your budgets and recent spending"}</span></span>
            <span className="plan__act" />
            <Amount value={r.everyday} home={home} label="Day-to-day spending" changed={String(at) in s.everyday}
              onChange={(v) => save({ ...s, everyday: v === null ? without(s.everyday, String(at)) : { ...s.everyday, [at]: v } })} />
          </li>
        </ul>
      ))}

      {group("What if", whatIfTotal, whatIfs.length === 0 ? <p className="label">Try buying something from your list, or add a one-off, to see what would be left.</p> : (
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
          {base.items.length > 0 && (
            <EditDialog label="Try buying something" trigger={<><ShoppingBag size={14} aria-hidden /> Try buying something</>}>
              <BuyForm base={base} cycle={at} scenario={s} home={home} onAdd={(id, p) => save({ ...s, buy: { ...s.buy, [id]: p } })} />
            </EditDialog>
          )}
          <EditDialog label="Add a one-off" trigger={<><Plus size={14} aria-hidden /> Add a one-off</>}>
            <LineForm cycle={at} home={home} onAdd={(l) => save({ ...s, lines: [...s.lines, l] })} />
          </EditDialog>
        </div>
      ))}

      <p className="label">Changes here are saved on this device only and do not touch your records. Mark paid and Mark received do.</p>
    </div>
  );
}
