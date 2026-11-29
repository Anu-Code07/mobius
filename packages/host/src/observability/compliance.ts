// Compliance pack: evidence that every money action an agent took had a human behind it. For each payment or booking
// (and anything at or above a threshold): a human approved that action, or it ran inside a task grant a human approved
// and stayed within its budget. Anything else is an exception. Built from the signed audit log, so it can be checked.
import { createHash } from 'node:crypto';
import type { AuditLog } from './audit.ts';

type Row = { action_id: string; ts: string; device_id: string; tool: string; params: string; status: string; decision: string | null;
  rule_id: string | null; action_class: string | null; amount: number | null; agent: string | null; agent_session: string | null; session_id: string | null; hash: string | null; sig: string | null };

export interface Evidence { action_id: string; ts: string; tool: string; agent: string | null; agent_session: string | null; device_id: string;
  action_class: string | null; amount: number | null; control: 'human_approval' | 'task_grant' | 'policy_rule' | 'exception'; detail: string; hash: string | null; sig: string | null }
export interface Pack { generated: string; since: string; threshold: number | null; log_verified: boolean; log_detail: string; public_key_sha256: string;
  totals: { money_actions: number; human_approved: number; by_grant: number; by_rule: number; exceptions: number; refused_or_blocked: number; amount_executed: number }; grants: unknown[]; evidence: Evidence[] }

const ran = (r: Row) => r.status !== 'blocked';
// A commit Mobius recognised: classed as a payment/booking AND not judged harmless by Mobius itself (builtin.allow means the
// policy found nothing consequential, e.g. "Add to cart" on a screen that shows prices).
const money = (r: Row) => (r.action_class === 'payment' || r.action_class === 'booking') && r.rule_id !== 'builtin.allow';

/** `threshold`: amounts at or above it need a human (approval or grant); a policy rule allowing one is an exception.
 *  Without it, actions your own policy rules allow are listed as such, not as exceptions. */
export function compliancePack(audit: AuditLog, opts: { since?: string; threshold?: number } = {}): Pack {
  const since = opts.since ?? '';
  const threshold = opts.threshold ?? Infinity;
  const rows = audit.rowsSince(since) as unknown as Row[];
  // Grants a human approved (request_grant rows that succeeded), with what they allowed.
  const grants = new Map(rows.filter(r => r.tool === 'request_grant' && r.status === 'success').map(r => [r.action_id, { ...JSON.parse(r.params), approved_at: r.ts, spent: 0 }]));
  const evidence: Evidence[] = [];
  let refused = 0;
  for (const r of rows) {
    if (r.tool === 'request_grant' || r.tool === 'update_policy' || !money(r)) continue;
    if (!ran(r)) { refused++; continue; }
    const base = { action_id: r.action_id, ts: r.ts, tool: r.tool, agent: r.agent, agent_session: r.agent_session, device_id: r.device_id, action_class: r.action_class, amount: r.amount, hash: r.hash, sig: r.sig };
    if (r.decision === 'approval_required') { evidence.push({ ...base, control: 'human_approval', detail: 'a human approved this action before it ran' }); continue; }
    const gid = r.rule_id?.startsWith('grant.') ? r.rule_id.slice(6) : null;
    const g = gid ? grants.get(gid) : undefined;
    if (g) {
      g.spent += r.amount ?? 0;
      const within = g.max_amount === null || g.spent <= g.max_amount;
      evidence.push({ ...base, control: within ? 'task_grant' : 'exception', detail: within ? `inside task grant ${gid} "${g.goal}" approved ${g.approved_at}; spent ${g.spent} of ${g.max_amount ?? 'no money'}` : `grant ${gid} budget exceeded (${g.spent} > ${g.max_amount})` });
      continue;
    }
    if (gid) { evidence.push({ ...base, control: 'exception', detail: `grant ${gid} not found in this period` }); continue; }
    const over = r.amount === null ? threshold !== Infinity : r.amount >= threshold;
    evidence.push({ ...base, control: over ? 'exception' : 'policy_rule', detail: over
      ? `ran without a human above the ${threshold} threshold${r.amount === null ? ' (amount unreadable)' : ''}: allowed by rule ${r.rule_id ?? '?'}`
      : `allowed by your policy rule ${r.rule_id ?? '?'} (written in advance)` });
  }
  const v = audit.verify();
  const key = audit.keyring().at(-1) ?? '';
  const count = (c: Evidence['control']) => evidence.filter(e => e.control === c).length;
  return {
    generated: new Date().toISOString(), since: since || 'beginning of log', threshold: threshold === Infinity ? null : threshold,
    log_verified: v.ok, log_detail: v.ok ? `${v.rows} entries, hash chain and signatures intact` : `TAMPERED at ${v.broken_at}: ${v.reason}`,
    public_key_sha256: createHash('sha256').update(key).digest('hex'),
    totals: { money_actions: evidence.length, human_approved: count('human_approval'), by_grant: count('task_grant'), by_rule: count('policy_rule'), exceptions: count('exception'), refused_or_blocked: refused,
      amount_executed: evidence.reduce((s, e) => s + (e.amount ?? 0), 0) },
    grants: [...grants].map(([id, g]) => ({ id, ...g })),
    evidence,
  };
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function complianceHtml(p: Pack): string {
  const ok = p.log_verified && p.totals.exceptions === 0;
  const rows = p.evidence.map(e => `<tr class="${e.control}"><td>${esc(new Date(e.ts).toLocaleString('en-GB'))}</td><td>${esc(e.tool)}<div class="p">${esc(e.device_id)}</div></td><td>${esc(e.action_class ?? '')}${e.amount !== null ? ` · ${esc(e.amount)}` : ''}</td><td>${esc(e.agent ?? '')}<div class="p">${esc(e.agent_session ?? '')}</div></td><td><b>${esc({ human_approval: 'Human approval', task_grant: 'Approved task grant', policy_rule: 'Your policy rule', exception: 'EXCEPTION' }[e.control])}</b><div class="p">${esc(e.detail)}</div></td><td class="p">${esc((e.hash ?? '').slice(0, 16))}…</td></tr>`).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mobius compliance pack</title>
<style>:root{--bg:#fff;--fg:#1d1d1b;--mute:#6b6b66;--line:#e4e4df;--ok:#2f7d4f;--bad:#b33a3a}@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ececea;--mute:#9a9a94;--line:#2e2e2b;--ok:#5fbf86;--bad:#ef7b7b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,system-ui,sans-serif}main{max-width:1050px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0}.sub{color:var(--mute);margin:4px 0 16px}.verdict{font-size:18px;font-weight:600;padding:12px;border:1px solid var(--line);border-radius:10px;margin-bottom:16px}.verdict.ok{color:var(--ok)}.verdict.bad{color:var(--bad);border-color:var(--bad)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0 0 16px}dt{color:var(--mute)}dd{margin:0}.wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px}
table{width:100%;border-collapse:collapse;min-width:760px}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-weight:500}
.p{color:var(--mute);font-size:12px;word-break:break-all}tr.exception td{color:var(--bad)}footer{color:var(--mute);font-size:12px;margin-top:16px}@media print{.wrap{border:0}}</style></head><body><main>
<h1>Agent action compliance pack</h1><div class="sub">Generated ${esc(new Date(p.generated).toLocaleString('en-GB'))} · period: ${esc(p.since)} → now · ${p.threshold === null ? 'no amount threshold' : `human required at or above ${esc(p.threshold)}`}</div>
<div class="verdict ${ok ? 'ok' : 'bad'}">${ok ? `✓ Every payment or booking had a human approval, an approved grant, or a policy rule you wrote${p.threshold === null ? '' : ` (none above ${esc(p.threshold)} without a human)`}; the log is intact.` : `✗ ${p.totals.exceptions} exception(s)${p.log_verified ? '' : ' and the log failed verification'}: see the rows marked EXCEPTION.`}</div>
<dl><dt>Money actions executed</dt><dd>${p.totals.money_actions} (total ${esc(p.totals.amount_executed.toLocaleString('en-IN'))})</dd><dt>Approved one by one by a human</dt><dd>${p.totals.human_approved}</dd>
<dt>Inside a human-approved task grant, within budget</dt><dd>${p.totals.by_grant}</dd><dt>Allowed by your own policy rules</dt><dd>${p.totals.by_rule}</dd><dt>Exceptions</dt><dd>${p.totals.exceptions}</dd><dt>Attempts refused or blocked</dt><dd>${p.totals.refused_or_blocked}</dd>
<dt>Audit log</dt><dd>${esc(p.log_detail)}</dd><dt>Signing key (SHA-256)</dt><dd class="p">${esc(p.public_key_sha256)}</dd></dl>
<div class="wrap"><table><thead><tr><th>When</th><th>Action</th><th>Kind · amount</th><th>Agent · session</th><th>Control</th><th>Entry hash</th></tr></thead><tbody>${rows || '<tr><td colspan="6">No money actions in this period.</td></tr>'}</tbody></table></div>
<footer>Controls evidenced: human approval above threshold, spending limits on delegated tasks, agent identity per action, and a tamper-evident signed audit trail (hash-chained, Ed25519-signed). Verify independently: <code>npx -y @anuraghq/mobius audit export &gt; log.jsonl</code> and <code>npx -y @anuraghq/mobius audit verify</code>; each row's hash and signature above appear in that export.</footer>
</main></body></html>`;
}
