"use client";

import { useActionState, useState, useTransition } from "react";
import { Copy } from "lucide-react";
import { createTokenAction, revokeTokenAction, setTokenAccessAction, type TokenState } from "@/app/app/mcp-actions";
import type { McpAccess } from "@/lib/mcp-token";
import { formatDayYear } from "@/lib/dates";

export type TokenRow = { id: string; name: string; prefix: string; access: McpAccess; state: "active" | "revoked" | "expired"; expiresAt: string | null; lastUsedAt: string | null };

const ACCESS: [McpAccess, string][] = [["read", "Read only"], ["write", "Read and add"], ["edit", "Read, add, edit and delete"]];
const options = ACCESS.map(([value, label]) => <option key={value} value={value}>{label}</option>);

export function McpTokenCard({ endpoint, tokens }: { endpoint: string; tokens: TokenRow[] }) {
  const [s, action, pending] = useActionState<TokenState, FormData>(createTokenAction, {});
  const [revoking, start] = useTransition();
  const [copied, setCopied] = useState(false);
  const cmd = s.token ? `claude mcp add --transport http budget ${endpoint} --header "Authorization: Bearer ${s.token}"` : "";

  return (
    <div className="stack-sm">
      <p className="label">Connect your own AI agent (Claude, or any MCP client). It can read your budget. You decide for each token whether it may also add things, or also edit and delete them. It can never create tokens or change its own access.</p>
      <p className="label">Endpoint: <code className="code">{endpoint}</code></p>

      <form action={action} className="inline-form" aria-busy={pending}>
        <label className="visually-hidden" htmlFor="tname">Token name</label>
        <input id="tname" name="name" required maxLength={60} placeholder="My agent" className="input input--sm" />
        <label className="visually-hidden" htmlFor="tdays">Lifetime</label>
        <select id="tdays" name="days" className="input input--sm" defaultValue="90"><option value="30">30 days</option><option value="90">90 days</option><option value="365">1 year</option><option value="0">Never expires</option></select>
        <label className="visually-hidden" htmlFor="taccess">Access</label>
        <select id="taccess" name="access" className="input input--sm" defaultValue="read">{options}</select>
        <button className="btn btn--primary" disabled={pending}>Create token</button>
        {s.error && <p className="error" role="alert">{s.error}</p>}
      </form>

      {s.token && (
        <div className="well stack-sm" style={{ padding: "var(--space-md)" }} role="status">
          <p>Copy this now. It is shown once and cannot be recovered.</p>
          <code className="code code--block">{s.token}</code>
          <p className="label">Claude Code:</p>
          <code className="code code--block">{cmd}</code>
          <button type="button" className="btn btn--secondary" style={{ justifySelf: "start" }} onClick={async () => { await navigator.clipboard.writeText(s.token!); setCopied(true); }}><Copy size={16} aria-hidden /> {copied ? "Copied" : "Copy token"}</button>
        </div>
      )}

      {tokens.length > 0 && (
        <div className="table-wrap">
          <table className="ledger">
            <thead><tr><th>Name</th><th>Access</th><th>Last used</th><th>Expires</th><th><span className="visually-hidden">Revoke</span></th></tr></thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id}>
                  <td>{t.name} <span className="label">{t.prefix}…</span></td>
                  <td>{t.state !== "active" ? ACCESS.find(([v]) => v === t.access)![1] : (
                    <select className="input input--sm" aria-label={`Access for ${t.name}`} value={t.access} disabled={revoking} onChange={(e) => { const next = e.target.value; start(() => setTokenAccessAction(t.id, next)); }}>{options}</select>
                  )}</td>
                  <td>{t.lastUsedAt ? formatDayYear(t.lastUsedAt.slice(0, 10)) : "Never"}</td>
                  <td>{t.state !== "active" ? t.state : t.expiresAt ? formatDayYear(t.expiresAt.slice(0, 10)) : "Never"}</td>
                  <td>{t.state === "active" ? <button type="button" className="pill pill--outline" disabled={revoking} onClick={() => start(() => revokeTokenAction(t.id))}>Revoke</button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
