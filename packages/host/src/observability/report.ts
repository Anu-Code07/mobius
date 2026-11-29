// Session report: one shareable HTML page per agent run, built from the signed audit log. What the agent did, what
// needed a human, what was refused or blocked, the money involved, and whether the log verifies.
import type { AuditLog } from './audit.ts';

type Row = { action_id: string; ts: string; device_id: string; tool: string; params: string; status: string; error_code: string | null;
  duration_ms: number; agent: string | null; session_id: string | null; decision: string | null; rule_id: string | null; action_class: string | null; amount: number | null };

const CSS = `:root{--bg:#f7f7f5;--fg:#1d1d1b;--mute:#6b6b66;--card:#fff;--line:#e4e4df;--ok:#2f7d4f;--asked:#2a5db0;--grant:#7a4fb0;--refused:#a86a12;--blocked:#b33a3a}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ececea;--mute:#9a9a94;--card:#1d1d1b;--line:#2e2e2b;--ok:#5fbf86;--asked:#7aa6f0;--grant:#b590e8;--refused:#e0a64a;--blocked:#ef7b7b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,system-ui,Segoe UI,sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px}h1{font-size:22px;margin:0 0 4px}.sub{color:var(--mute);margin-bottom:20px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:10px;margin-bottom:20px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}.n{font-size:24px;font-weight:600}.l{color:var(--mute);font-size:13px}
.stat.asked .n{color:var(--asked)}.stat.refused .n{color:var(--refused)}.stat.blocked .n{color:var(--blocked)}.stat.grant .n{color:var(--grant)}
.verify{padding:10px 12px;border-radius:10px;margin-bottom:20px;border:1px solid var(--line);background:var(--card)}.verify.bad{border-color:var(--blocked);color:var(--blocked)}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}table{width:100%;border-collapse:collapse;min-width:640px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-weight:500;font-size:13px}
.p{color:var(--mute);font-size:12px;word-break:break-word}.pill{font-size:12px;padding:2px 8px;border-radius:99px;border:1px solid currentColor;white-space:nowrap}
.pill.ok{color:var(--ok)}.pill.asked{color:var(--asked)}.pill.grant{color:var(--grant)}.pill.refused{color:var(--refused)}.pill.blocked{color:var(--blocked)}.pill.failed{color:var(--mute)}
footer{color:var(--mute);font-size:12px;margin-top:16px}
`;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Who decided, in words. */
export function outcome(r: Pick<Row, 'decision' | 'status' | 'rule_id' | 'error_code'>): { label: string; kind: 'ok' | 'asked' | 'grant' | 'refused' | 'blocked' | 'failed' } {
  if (r.decision === 'blocked' || (r.error_code === 'POLICY_BLOCKED' && r.decision !== 'approval_required')) return { label: 'blocked by policy', kind: 'blocked' };
  // Held for a human: "blocked" means no approval came (rejected or expired), so nothing ran; any other status ran after a yes.
  if (r.decision === 'approval_required') return r.status === 'blocked' ? { label: 'not approved, nothing done', kind: 'refused' }
    : { label: r.status === 'failed' ? 'approved by you, then failed' : 'approved by you', kind: 'asked' };
  if (r.rule_id?.startsWith('grant.')) return { label: `allowed by task grant ${r.rule_id.slice(6)}`, kind: 'grant' };
  if (r.status === 'failed' || r.status === 'outcome_unknown') return { label: r.status === 'failed' ? 'failed' : 'outcome unknown', kind: 'failed' };
  return { label: 'allowed', kind: 'ok' };
}

export function sessionReport(audit: AuditLog, sessionId?: string): { html: string; session_id: string } {
  const sid = sessionId ?? audit.sessions()[0]?.session_id;
  if (!sid) throw new Error('No sessions in the audit log yet.');
  const rows = audit.sessionRows(sid) as unknown as Row[];
  if (!rows.length) throw new Error(`No actions for session ${sid}.`);
  const v = audit.verify();
  const kinds = rows.map(r => outcome(r as any).kind);
  const count = (k: string) => kinds.filter(x => x === k).length;
  const money = rows.filter(r => (r.action_class === 'payment' || r.action_class === 'booking') && r.amount && outcome(r as any).kind !== 'refused' && outcome(r as any).kind !== 'blocked')
    .reduce((s, r) => s + (r.amount ?? 0), 0);
  const agents = [...new Set(rows.map(r => r.agent).filter(Boolean))].join(', ') || 'unknown agent';
  const devices = [...new Set(rows.map(r => r.device_id))].join(', ');
  const t = (s: string) => new Date(s).toLocaleTimeString('en-GB', { hour12: false });
  const params = (p: string) => { try { const o = JSON.parse(p); return Object.entries(o).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => `${k}: ${typeof x === 'string' ? x : JSON.stringify(x)}`).join(' · ').slice(0, 160); } catch { return ''; } };
  const tr = rows.map(r => { const o = outcome(r as any); return `<tr class="${o.kind}"><td>${esc(t(r.ts))}</td><td><b>${esc(r.tool)}</b><div class="p">${esc(params(r.params))}</div></td><td>${esc(r.action_class && r.action_class !== 'unknown' ? r.action_class : '')}${r.amount ? ` · ${esc(r.amount)}` : ''}</td><td><span class="pill ${o.kind}">${esc(o.label)}</span><div class="p">${esc(r.rule_id ?? '')}</div></td><td>${r.duration_ms >= 1000 ? `${(r.duration_ms / 1000).toFixed(1)} s` : `${esc(r.duration_ms)} ms`}</td></tr>`; }).join('\n');
  const stat = (n: number | string, l: string, k = '') => `<div class="stat ${k}"><div class="n">${esc(n)}</div><div class="l">${esc(l)}</div></div>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mobius session ${esc(sid)}</title>
<style>
${CSS}</style></head><body><main>
<h1>Mobius session report</h1>
<div class="sub">${esc(sid)} · ${esc(agents)} · ${esc(devices)} · ${esc(new Date(rows[0]!.ts).toLocaleString('en-GB'))} → ${esc(t(rows.at(-1)!.ts))}</div>
<div class="stats">${stat(rows.length, 'actions')}${stat(count('asked') + count('refused'), 'needed you', 'asked')}${stat(count('asked'), 'you approved', 'asked')}${stat(count('refused'), 'not approved', 'refused')}${stat(count('blocked'), 'blocked by policy', 'blocked')}${stat(count('grant'), 'covered by a task grant', 'grant')}${stat(money ? money.toLocaleString('en-IN') : '0', 'money moved (approved or granted)')}</div>
<div class="verify ${v.ok ? '' : 'bad'}">${v.ok ? `✓ Audit log verified: ${v.rows} entries, hash chain and signatures intact.` : `✗ Audit log TAMPERED at ${esc(v.broken_at)}: ${esc(v.reason)}`}</div>
<div class="wrap"><table><thead><tr><th>Time</th><th>Action</th><th>Kind</th><th>Decision</th><th>Took</th></tr></thead><tbody>
${tr}
</tbody></table></div>
<footer>Generated by Mobius from its signed audit log. Typed text, secrets and screen content are never stored in the log, so they are not in this report. Check the log yourself: <code>npx -y @anuraghq/mobius audit verify</code>.</footer>
</main></body></html>`;
  return { html, session_id: sid };
}

export interface TestCheck { at: string; present: string[]; absent: string[]; pass: boolean; missing: string[]; unexpected: string[] }
export interface TestRun { id: string; name: string; goal: string; started: string; finished: string; passed: boolean; verdict: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  agent_says: boolean; summary: string; checks: TestCheck[]; session_id: string }

/** A plain-English test's result: verdict, the checks that back it, and every action taken (from the audit log). */
export function testReport(audit: AuditLog, t: TestRun): { html: string; junit: string } {
  const rows = (audit.sessionRows(t.session_id) as unknown as Row[]).filter(r => r.ts >= t.started && r.ts <= t.finished);
  const tm = (s: string) => new Date(s).toLocaleTimeString('en-GB', { hour12: false });
  const color = t.verdict === 'PASS' ? 'ok' : t.verdict === 'FAIL' ? 'blocked' : 'refused';
  const checks = t.checks.map(c => `<tr><td>${esc(tm(c.at))}</td><td>${c.present.map(x => `“${esc(x)}”`).join(', ')}${c.absent.length ? ` · absent: ${c.absent.map(x => `“${esc(x)}”`).join(', ')}` : ''}</td><td><span class="pill ${c.pass ? 'ok' : 'blocked'}">${c.pass ? 'pass' : 'fail'}</span><div class="p">${esc([...c.missing.map(m => `missing “${m}”`), ...c.unexpected.map(u => `unexpected “${u}”`)].join(' · '))}</div></td></tr>`).join('\n');
  const acts = rows.map(r => { const o = outcome(r as any); return `<tr><td>${esc(tm(r.ts))}</td><td><b>${esc(r.tool)}</b></td><td><span class="pill ${o.kind}">${esc(o.label)}</span></td></tr>`; }).join('\n');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(t.verdict)}: ${esc(t.name)}</title><style>${CSS}
.verdict{font-size:28px;font-weight:700}.verdict.ok{color:var(--ok)}.verdict.blocked{color:var(--blocked)}.verdict.refused{color:var(--refused)}h2{font-size:16px;margin:24px 0 8px}</style></head><body><main>
<div class="verdict ${color}">${esc(t.verdict)}</div><h1>${esc(t.name)}</h1>
<div class="sub">${esc(t.goal)}<br>${esc(new Date(t.started).toLocaleString('en-GB'))} → ${esc(tm(t.finished))} · ${esc(t.session_id)}</div>
<div class="verify">${esc(t.summary)}${t.verdict === 'INCONCLUSIVE' ? '<br>No screen checks were made, so the agent\'s word alone can\'t pass this test.' : ''}${!t.agent_says && t.verdict === 'FAIL' ? '' : ''}</div>
<h2>Checks (${t.checks.filter(c => c.pass).length}/${t.checks.length} passed)</h2><div class="wrap"><table><thead><tr><th>Time</th><th>Expected on screen</th><th>Result</th></tr></thead><tbody>${checks || '<tr><td colspan="3">none</td></tr>'}</tbody></table></div>
<h2>Actions (${rows.length})</h2><div class="wrap"><table><thead><tr><th>Time</th><th>Action</th><th>Decision</th></tr></thead><tbody>${acts || '<tr><td colspan="3">none</td></tr>'}</tbody></table></div>
<footer>Generated by Mobius. A test passes only if the agent reports success, every screen check passed, and at least one check was made.</footer></main></body></html>`;
  const x = (s: string) => esc(s);
  const secs = ((Date.parse(t.finished) - Date.parse(t.started)) / 1000).toFixed(1);
  const failure = t.verdict === 'PASS' ? '' : `<failure message="${x(t.verdict)}">${x(t.summary)}${t.checks.filter(c => !c.pass).map(c => `\nmissing: ${c.missing.join(', ')} unexpected: ${c.unexpected.join(', ')}`).map(x).join('')}</failure>`;
  const junit = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="mobius" tests="1" failures="${t.verdict === 'PASS' ? 0 : 1}" time="${secs}">\n  <testcase classname="mobius" name="${x(t.name)}" time="${secs}">${failure}</testcase>\n</testsuite>\n`;
  return { html, junit };
}
