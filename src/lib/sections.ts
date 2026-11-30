/**
 * How the app is arranged: each main menu item answers one question and holds a few pages. Addresses stay as they
 * were when pages moved between sections, so bookmarks and notifications keep working.
 */
export const SECTIONS = [
  { id: "home", label: "Home", href: "/app", tabs: [] },
  { id: "activity", label: "Activity", href: "/app/transactions", also: ["/app/import"], tabs: [
    { href: "/app/transactions", label: "Transactions" }, { href: "/app/inbox", label: "To sort" }, { href: "/app/plan/reports", label: "Trends" },
  ] },
  { id: "plan", label: "Plan", href: "/app/plan/month", also: ["/app/plan"], tabs: [
    { href: "/app/plan/month", label: "Planner" }, { href: "/app/plan/wishlist", label: "Want to buy" }, { href: "/app/plan/budgets", label: "Budgets" }, { href: "/app/plan/goals", label: "Goals" },
  ] },
  { id: "money", label: "Money", href: "/app/accounts", tabs: [
    { href: "/app/accounts", label: "Accounts" }, { href: "/app/plan/commitments", label: "Bills" }, { href: "/app/accounts/income", label: "Income" }, { href: "/app/plan/savings", label: "Investments" },
  ] },
] as const;

const under = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

/** The section and tab an address belongs to. The most specific tab wins, so Income is not also Accounts. */
export function locate(path: string) {
  const tabs = SECTIONS.flatMap((s) => s.tabs.map((t) => ({ section: s.id as string, href: t.href as string })));
  const tab = tabs.filter((t) => under(path, t.href)).sort((a, b) => b.href.length - a.href.length)[0];
  if (tab) return { section: tab.section, tab: tab.href };
  const section = SECTIONS.find((s) => ("also" in s && s.also.some((h) => under(path, h))) || (s.id === "home" ? path === s.href : under(path, s.href)));
  return { section: section?.id ?? null, tab: null };
}
