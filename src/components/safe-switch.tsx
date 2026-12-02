"use client";

import { useSyncExternalStore } from "react";

// a new key, so a choice saved under the old default does not hide the new one
const KEY = "budggyy-safe-view-2";
const subscribe = (cb: () => void) => { window.addEventListener(KEY, cb); return () => window.removeEventListener(KEY, cb); };
const read = () => { try { return localStorage.getItem(KEY) === "month" ? "month" : "accounts"; } catch { return "accounts"; } };
const choose = (v: string) => { try { localStorage.setItem(KEY, v); } catch { /* private window: the choice just isn't kept */ } window.dispatchEvent(new Event(KEY)); };

/** Free to spend, seen two ways: everything the accounts can spare (the default), or this pay cycle's money. */
export function SafeSwitch({ month, accounts, monthLabel }: { month: React.ReactNode; accounts: React.ReactNode; monthLabel: string }) {
  const view = useSyncExternalStore(subscribe, read, () => "accounts");
  return (
    <>
      <div className="safe-switch" role="group" aria-label="Which money to count">
        {[["month", monthLabel], ["accounts", "All my money"]].map(([v, label]) => (
          <button key={v} type="button" className="safe-switch__opt" aria-pressed={view === v} onClick={() => choose(v)}>{label}</button>
        ))}
      </div>
      {view === "month" ? month : accounts}
    </>
  );
}
