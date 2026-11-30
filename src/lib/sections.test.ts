import { test } from "node:test";
import assert from "node:assert/strict";
import { locate } from "./sections";

test("menu: every page knows its section and tab", () => {
  const at = (p: string) => { const l = locate(p); return [l.section, l.tab]; };
  assert.deepEqual(at("/app"), ["home", null]);
  assert.deepEqual(at("/app/plan/reports"), ["activity", "/app/plan/reports"]);
  assert.deepEqual(at("/app/import"), ["activity", null]);
  assert.deepEqual(at("/app/plan/month"), ["plan", "/app/plan/month"]);
  assert.deepEqual(at("/app/accounts"), ["money", "/app/accounts"]);
  assert.deepEqual(at("/app/accounts/income"), ["money", "/app/accounts/income"]);
  assert.deepEqual(at("/app/plan/commitments/loans/abc"), ["money", "/app/plan/commitments"]);
  assert.deepEqual(at("/app/settings"), [null, null]);
});
