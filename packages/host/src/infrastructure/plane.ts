// Infrastructure: session-wide limits and the kill switch, shared by every device a server drives.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mobiusHome } from '../observability/audit.ts';
import type { SessionClaims } from '../observability/signing.ts';
import type { ActionClass, Verdict } from '../policy/policy.ts';

/**
 * A task grant: the human approved a goal once ("order lunch in Swiggy, up to ₹300, 30 min"), so actions inside it don't
 * ask again. Never covers blocks, PIN/password entry, or a payment whose amount Mobius can't read.
 */
export interface Grant {
  id: string;
  goal: string;
  /** App-id patterns, like approval_apps ("swiggy" matches in.swiggy.android). At least one. */
  apps: string[];
  classes: ActionClass[];
  /** Total budget for payments/bookings; null = they still ask. */
  max_amount: number | null;
  spent: number;
  expires: number;
}
export const GRANTABLE: ActionClass[] = ['payment', 'booking', 'send', 'delete', 'unknown'];

/** The live grant covering this verdict in `app`, or null. Money classes need a readable amount within the remaining budget. */
export function grantFor(grants: Grant[], v: Verdict, app: string | null): Grant | null {
  const now = Date.now();
  return grants.find(g => g.expires > now && !!app && g.apps.some(a => new RegExp(`(^|[.])${a}`, 'i').test(app))
    && g.classes.includes(v.action_class) && GRANTABLE.includes(v.action_class)
    && (v.action_class !== 'payment' && v.action_class !== 'booking'
      || (g.max_amount !== null && v.amount !== null && v.amount !== undefined && g.spent + v.amount <= g.max_amount))) ?? null;
}

/** Shared across all devices of one server process: who the agent is, and its limits. */
export interface PlaneContext {
  session_id: string;
  /** MCP client name/version once the agent has connected. */
  agent: () => string | null;
  /** Mutating actions so far, and when the session began. */
  actions: number;
  started: number;
  max_actions: number;
  /** 0 = no limit. */
  max_minutes: number;
  /** The verified signed session of the agent making the current call (or an invalid-token reason). */
  session: () => SessionClaims | { invalid: string } | null;
  /** Refuse state-changing actions from agents without a valid signed session (MOBIUS_REQUIRE_SESSION=1). */
  require_session: boolean;
  /** Task grants the human approved this session. */
  grants: Grant[];
}
export const newPlaneContext = (agent: () => string | null = () => null): PlaneContext => ({
  session_id: `ses_${randomUUID().slice(0, 8)}`, agent, actions: 0, started: Date.now(),
  max_actions: Number(process.env.MOBIUS_MAX_ACTIONS ?? 1000), max_minutes: Number(process.env.MOBIUS_MAX_SESSION_MIN ?? 0),
  session: () => null, require_session: process.env.MOBIUS_REQUIRE_SESSION === '1', grants: [],
});
/** `mobius stop` creates this file; every state-changing action is refused until `mobius resume`. */
export const killSwitchPath = () => join(mobiusHome(), 'STOP');
/** `mobius session revoke <jti>` appends here; a revoked session can't act, even before it expires. */
export const revokedPath = () => join(mobiusHome(), 'revoked');
// ponytail: re-read per check (a few lines, like the kill switch); index it if the list ever reaches thousands.
export const isRevoked = (jti: string) => existsSync(revokedPath()) && readFileSync(revokedPath(), 'utf8').split('\n').some(l => l.trim() === jti);
