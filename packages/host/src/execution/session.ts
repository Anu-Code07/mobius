import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { ActionResult, Element, Expect, Observation } from '../core/protocol.ts';
import type { AuditLog } from '../observability/audit.ts';
import { grantFor, isRevoked, saveGrant, killSwitchPath, newPlaneContext, type PlaneContext } from '../infrastructure/plane.ts';
import { MobiusError, type Connector } from './connector.ts';
import { AGENT_DIRECTED, buildObservation, HIDDEN_REMOVED, ObservationStore } from './observe.ts';
import { amountCeiling, moneyOnScreen, newApprovalId, type Approver, type Policy, type PolicyContext, type Verdict } from '../policy/policy.ts';


/** Policy hook for one action. `targetId` is re-resolved after approval (screen may have changed). */
export interface Guard {
  ctx: Omit<PolicyContext, 'app' | 'target'>;
  targetId?: string | undefined;
  /** Coordinate actions: the point the finger lands on (resolved against the fresh screen). */
  point?: { x: number; y: number } | undefined;
  /** Human-readable action built from DEVICE state (element text), never from agent prose. */
  describe: (target: Element | null) => string;
}

export const DEFAULT_ACTION_TIMEOUT_MS = 20_000;
export const DEFAULT_EXPECT_TIMEOUT_MS = 6_000;
/** Cold app launches (Flutter/RN on iOS) take longer than a tap to show; live run: Scapia was still on SpringBoard at 6 s. */
export const LAUNCH_EXPECT_TIMEOUT_MS = 20_000;
/** Pause between re-reads while waiting for the screen. */
const POLL_MS = 100;
/** How long an unchanged pre-action screen is waited on before settle accepts it (see settle). */
const SETTLE_GRACE_MS = 600;

/** Text read from pixels, as an element the policy can judge like any label. */
const drawnText = (text: string, bounds: Element['bounds']): Element => ({ id: 'drawn', role: 'text', text, label: null, resource_id: null,
  clickable: false, long_clickable: false, enabled: true, focused: false, scrollable: false, editable: false, checked: null, selected: false,
  sensitive: false, bounds, dup_index: 0 });

/** Where to touch an element: the center of its on-screen part (an element partly above/left of the screen has negative
 *  bounds; its raw center can be off-screen). Given the screen, a point not covered by a smaller clickable element inside
 *  it: tapping a big card's center must not hit the item drawn there (live run: Swiggy's restaurant card opened a burger). */
type Box = Element['bounds'];
/** The field with keyboard focus, if the platform reports one. */
const focusedOf = (els: Element[] | undefined): Element | null => els?.find(e => e.focused && e.editable) ?? els?.find(e => e.focused) ?? null;
const has = (b: Box, p: { x: number; y: number }) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
const holds = (o: Box, i: Box) => o.x <= i.x && o.y <= i.y && o.x + o.width >= i.x + i.width && o.y + o.height >= i.y + i.height;

/**
 * Where to tap an element: inside its on-screen part, off its own clickable children (a card's inner button),
 * and off anything drawn over it (a floating toolbar, tab bar or sheet: a later element that isn't its ancestor).
 * Throws when no point of it is visibly tappable, so a covered or off-screen target is never tapped "successfully".
 */
export const center = (e: Element, screen?: readonly Element[], size?: { width: number; height: number }, keyboard?: Box | null) => {
  const W = size?.width || Infinity, H = size?.height || Infinity;
  const x1 = Math.max(e.bounds.x, 0), y1 = Math.max(e.bounds.y, 0);
  const x2 = Math.min(e.bounds.x + e.bounds.width, W), y2 = Math.min(e.bounds.y + e.bounds.height, H);
  if (x2 <= x1 || y2 <= y1) {
    if (size) throw new MobiusError('ELEMENT_NOT_FOUND', `${e.id} is off screen`, { hint: 'Scroll it into view, observe, then tap.' });
    return { x: Math.max(x1, Math.min(x2, (x1 + x2) / 2)), y: Math.max(y1, Math.min(y2, (y1 + y2) / 2)) };
  }
  const mid = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  if (!screen) return mid;
  const idx = screen.findIndex(o => o === e || o.id === e.id);
  const area = (b: Box) => b.width * b.height;
  const kids = screen.filter(o => o !== e && o.id !== e.id && (o.clickable || o.editable) && holds(e.bounds, o.bounds) && area(o.bounds) < area(e.bounds));
  // Drawn on top: later in tree order, overlapping, neither its ancestor nor its descendant, and not a decoration
  // that passes touches through (plain text/images inside the overlap still block a tap on what's below).
  const over = idx < 0 ? [] : screen.slice(idx + 1).filter(o => !holds(o.bounds, e.bounds) && !holds(e.bounds, o.bounds)
    && (o.clickable || o.editable || o.scrollable || /toolbar|tab ?bar|navigation bar|sheet/i.test(`${o.label ?? ''} ${o.text ?? ''}`)));
  // The soft keyboard is drawn over the app too (its keys aren't in `screen`): a tap there types a letter.
  const covers = keyboard ? [...over.map(o => o.bounds), keyboard] : over.map(o => o.bounds);
  const covered = (p: { x: number; y: number }) => covers.some(b => has(b, p));
  const blocked = (p: { x: number; y: number }) => kids.some(k => has(k.bounds, p)) || covered(p);
  const at = (fx: number, fy: number) => ({ x: x1 + (x2 - x1) * fx, y: y1 + (y2 - y1) * fy });
  for (const [fx, fy] of [[0.5, 0.5], [0.5, 0.12], [0.12, 0.5], [0.88, 0.5], [0.5, 0.88], [0.12, 0.12], [0.88, 0.12], [0.12, 0.88], [0.88, 0.88], [0.3, 0.12], [0.7, 0.12]] as const) {
    const p = at(fx, fy);
    if (!blocked(p)) return p;
  }
  if (covered(mid)) {
    const by = [...over.filter(o => has(o.bounds, mid)).map(o => o.label || o.text || o.role), ...(keyboard && has(keyboard, mid) ? ['the keyboard'] : [])];
    throw new MobiusError('ELEMENT_NOT_FOUND', `${e.id} is covered by ${by.slice(0, 2).join(', ')}`, { hint: by.includes('the keyboard') ? 'Hide the keyboard (mobius_hide_keyboard), observe, then tap.' : 'Scroll it into view, observe, then tap.' });
  }
  return mid; // covered only by its own children: the children are the target in practice
};

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new MobiusError('OUTCOME_UNKNOWN', `${what} did not finish within ${ms} ms`, {
        hint: 'The action may or may not have happened. Call observe before retrying.',
      })), ms);
    }),
  ]);
}

export function expectationMet(obs: Observation, ex: Expect): boolean {
  const has = (t: string) => obs.elements.some(e => (e.text ?? '').includes(t) || (e.label ?? '').includes(t));
  if (ex.text_visible !== undefined && !has(ex.text_visible)) return false;
  if (ex.app !== undefined && obs.foreground_app !== ex.app) return false;
  if (ex.element_gone !== undefined && obs.elements.some(e => e.id === ex.element_gone)) return false;
  return true;
}

/** One device: observation history + serialized action pipeline. */
export class DeviceSession {
  readonly connector: Connector;
  readonly store: ObservationStore;
  /** The observation last shown to the agent (observe / list / snapshot): short refs like @e5 point into it, not into internal polls. */
  get shown() { return this.store.shown; }
  set shown(id: string | null) { this.store.shown = id; }
  private readonly audit: AuditLog;
  private readonly policy: Policy;
  private readonly approver: Approver;
  private queue: Promise<unknown> = Promise.resolve();
  /** Device work that outlived its action's timeout: the next action waits for it (no tap while typing still runs). */
  private inflight: Promise<unknown> = Promise.resolve();
  /** Set when an audit write failed: every later action is refused (no unaudited actions). */
  private auditBroken: string | null = null;
  private recent: { key: string; changed: boolean | null }[] = [];
  private readonly plane: PlaneContext;
  private verdict: Verdict | null = null;
  /** Approved fail-safe asks (target Mobius couldn't identify), by app + target, until expiry. Never money/send/secret. */
  private readonly approvedOnce = new Map<string, number>();

  constructor(connector: Connector, audit: AuditLog, policy: Policy, approver: Approver, plane: PlaneContext = newPlaneContext(), persistIds = false) {
    this.store = new ObservationStore(persistIds ? connector.deviceId : undefined);
    this.connector = connector;
    this.plane = plane;
    this.audit = audit;
    this.policy = policy;
    this.approver = approver;
  }

  isBlockedApp(app: string | null) { return this.policy.appBlocked(app); }

  /** Who is asking may act at all: a rejected, revoked or expired session can't read the screen either. */
  checkAgent() {
    const pl = this.plane;
    const ses = pl.session();
    if (ses && 'invalid' in ses) throw new MobiusError('POLICY_BLOCKED', `Agent session token rejected: ${ses.invalid}`, { hint: 'Ask the operator for a fresh session token.' });
    if (!ses && pl.require_session) throw new MobiusError('POLICY_BLOCKED', 'This Mobius requires a signed agent session', { hint: 'Ask the operator for a session token (mobius session issue).' });
    if (ses && isRevoked(ses.jti)) throw new MobiusError('POLICY_BLOCKED', 'Agent session revoked by the operator', { hint: 'Stop and tell the user.' });
    if (ses && ses.exp <= Date.now() / 1000) throw new MobiusError('POLICY_BLOCKED', 'Agent session expired', { hint: 'Ask the operator for a fresh session token.' });
    if (ses?.policy_version && ses.policy_version !== this.policy.config.version) {
      throw new MobiusError('POLICY_BLOCKED', `Session was issued for policy ${ses.policy_version}, but Mobius runs ${this.policy.config.version}`, { hint: 'The operator must re-issue the session for the current policy.' });
    }
    if (pl.max_minutes && Date.now() - pl.started > pl.max_minutes * 60_000) throw new MobiusError('POLICY_BLOCKED', `Session time limit reached (${pl.max_minutes} min)`, { hint: 'Stop and report progress to the user.' });
  }

  /** Kill switch, audit health and the agent's session, for every gated action; the quota for state changes. */
  private checkPlane(mutating: boolean) {
    if (existsSync(killSwitchPath())) throw new MobiusError('POLICY_BLOCKED', 'Kill switch engaged: all agent actions are stopped', { hint: 'A human ran `mobius stop`. Stop and tell the user.' });
    if (this.auditBroken) throw new MobiusError('POLICY_BLOCKED', `Audit log unavailable (${this.auditBroken}), so actions are refused`, { hint: 'Tell the user: the audit database needs attention.' });
    this.checkAgent();
    const pl = this.plane;
    if (mutating && pl.actions >= pl.max_actions) throw new MobiusError('POLICY_BLOCKED', `Action quota reached (${pl.max_actions} per session)`, { hint: 'Stop and report progress to the user.' });
  }

  /** Where the finger lands for an element on the latest screen (on screen, off overlays and the keyboard). */
  pointOf(el: Element) {
    const l = this.store.latest();
    return center(el, l?.elements, l?.screen, l?.keyboard);
  }

  /** Policy + approval gate. Returns the (re-resolved) target to act on. Throws MobiusError to stop. */
  private async gate(tool: string, guard: Guard): Promise<Element | null> {
    // Time of check = time of use: the app may have changed the screen since the agent read it ("Add to cart" becomes
    // "Pay ₹999"). Re-read now and decide on what the finger will actually hit. A changed target is refused as stale.
    // Reads re-read too: a read is judged on the app in front now (a banking app may have opened since the last look).
    this.checkPlane(guard.ctx.mutating);
    // Every action is judged on a fresh read, not only taps: Enter, keys and driver tools act on whatever is in front now.
    if (!guard.ctx.nav) await this.observe();
    const latest = this.store.latest();
    let target = guard.targetId ? this.store.resolve(guard.targetId) : guard.point ? this.elementAt(guard.point.x, guard.point.y) : null;
    const p = guard.point ?? (target ? this.pointOf(target) : null);
    const under = p ? this.elementsAt(p.x, p.y) : [];
    // Pixels, not just labels: on a screen showing an amount due, read the text actually drawn where the finger lands
    // (OCR), so a Pay button can't hide behind an accessibility label that says "Close".
    // An x,y tap that hits no element is read the same way, on any screen: the drawn text becomes its identity below.
    const blind = !target && !!guard.point && !!guard.ctx.coordinate;
    if (guard.ctx.mutating && p && this.connector.extra && (moneyOnScreen(latest?.elements) || blind)) {
      const drawn = await this.connector.extra('ocr', {}).catch(() => null);
      const b = target?.bounds;
      for (const t of drawn?.text ?? []) {
        const [x = 0, y = 0, w = 0, h = 0] = (t.box ?? []) as number[];
        const cx = x + w / 2, cy = y + h / 2;
        const hit = b ? cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height
          : p.x >= x - 16 && p.x <= x + w + 16 && p.y >= y - 16 && p.y <= y + h + 16;
        if (hit && t.text) under.push(drawnText(String(t.text), { x, y, width: w, height: h }));
      }
    }
    // Mobius reads the pixels itself (the agent can't supply this): text drawn at a blind x,y is what the policy judges,
    // so "SOJANYA Embroidered Kurta" can be tapped while drawn "Pay ₹999" still asks and an icon with no text still asks.
    const drawnAt = blind ? under.filter(e => e.id === 'drawn') : [];
    const judged = drawnAt.length ? drawnText(drawnAt.map(e => e.text).join(' '), drawnAt[0]!.bounds) : target;
    const v = this.policy.evaluate({ ...guard.ctx, tool, app: latest?.foreground_app ?? null, target: judged, screen: latest?.elements, under });
    this.verdict = v;
    const { decision, reason, action_class } = v;
    if (decision === 'blocked') throw new MobiusError('POLICY_BLOCKED', `Blocked by policy: ${reason}`, { hint: 'Ask the user to do this step themselves.' });
    if (decision === 'allow') return target;
    // Enter / a key acts on the focused field: show the human which one (and its draft, unless it's a secret field).
    const focus = guard.ctx.submit || guard.ctx.activateKey ? focusedOf(latest?.elements) : null;
    const into = focus ? ` (focused: ${focus.sensitive ? 'a secret field' : JSON.stringify(String(focus.text || focus.label || focus.resource_id || 'a field').slice(0, 120))})` : '';
    const req = { id: newApprovalId(), device_id: this.connector.deviceId, app: latest?.foreground_app ?? null, tool, summary: guard.describe(target) + into, reason, action_class, virtual_device: this.connector.virtual };
    // The human already said yes to this exact unidentified target in this app: don't ask again for 10 minutes.
    // ponytail: only class 'unknown' (a fail-safe ask). Pay/send/delete/secret ask every time.
    const memo = action_class === 'unknown' ? `${req.app}|${tool}|${req.summary}` : null;
    if (memo && (this.approvedOnce.get(memo) ?? 0) > Date.now()) return target;
    // Inside a task grant the human already approved: allow, spend from its budget, and record which grant decided.
    const capped = { ...v, amount: amountCeiling(v.amount, latest?.elements) };
    const g = grantFor(this.plane.grants, capped, req.app);
    if (g) {
      if ((action_class === 'payment' || action_class === 'booking') && capped.amount) { g.spent += capped.amount; saveGrant(g); }
      this.verdict = { ...v, decision: 'allow', reason: `grant ${g.id} "${g.goal}" (was: ${reason})`, rule_id: `grant.${g.id}` };
      return target;
    }
    const outcome = await this.approver.request(req, this.policy.config.approval_timeout_s);
    if (outcome === 'rejected') throw new MobiusError('APPROVAL_REJECTED', `User rejected: ${req.summary}`, { hint: 'Do not retry. Ask the user what they want instead.' });
    if (outcome === 'expired') throw new MobiusError('APPROVAL_EXPIRED', `No decision within ${this.policy.config.approval_timeout_s}s: ${req.summary}`, { retryable: true });
    if (memo) this.approvedOnce.set(memo, Date.now() + 10 * 60_000);
    // Time passed while the human decided (up to minutes): the operator may have stopped Mobius or revoked the agent,
    // and the screen may have moved. Re-check, and confirm what the finger will hit is still what was approved.
    this.checkPlane(guard.ctx.mutating);
    if (guard.targetId || guard.point) {
      await this.observe();
      target = guard.targetId ? this.store.resolve(guard.targetId) : this.elementAt(guard.point!.x, guard.point!.y);
      if (guard.describe(target) + into !== req.summary) {
        throw new MobiusError('STALE_ELEMENT', 'Screen changed after approval; the approved target is no longer the same', { retryable: true, hint: 'Observe again; a new approval will be requested.' });
      }
    } else if (!guard.ctx.nav) {
      // No target (Enter, keys, driver tools): the app in front and the focused field must still be the approved ones.
      await this.observe();
      const now = this.store.latest();
      const key = (e: Element | null) => e ? `${e.resource_id ?? ''}|${e.label ?? ''}` : '';
      if ((now?.foreground_app ?? null) !== req.app || key(focusedOf(now?.elements)) !== key(focus ?? focusedOf(latest?.elements))) {
        throw new MobiusError('STALE_ELEMENT', 'Screen changed after approval (another app or field is in front now)', { retryable: true, hint: 'Observe again; a new approval will be requested.' });
      }
    }
    return target;
  }

  /** Serialize work per device: one action at a time, no interleaved taps. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined).then(() => this.inflight);
    return next;
  }

  async observe(): Promise<Observation> {
    const screen = await this.connector.dump();
    const fw = screen.foregroundApp ? await this.connector.framework(screen.foregroundApp) : 'unknown';
    const { obs, fps } = buildObservation(screen, this.connector.deviceId, this.connector.platform, this.store.nextId(), fw);
    await this.removeUndrawn(obs, fps);
    this.store.add(obs, fps);
    return obs;
  }

  /** Last screen checked by OCR for undrawn agent-directed text, and the element texts found hidden on it. */
  private undrawn: { hash: string; hidden: Set<string> } | null = null;
  /**
   * Agent-directed text that looks on-screen in the tree but isn't drawn (transparent, covered, a content-desc on a
   * picture): read the pixels and remove it if its words aren't there. Only runs when such text exists; once per screen.
   */
  private async removeUndrawn(obs: Observation, fps: Map<string, { text: string | null; label: string | null }>) {
    const sus = obs.elements.filter(e => e.injection === 'shown');
    if (!sus.length || !this.connector.extra) return;
    const key = (e: Element) => `${e.text}|${e.label}`;
    if (this.undrawn?.hash !== obs.screen_hash) {
      const drawn = await this.connector.extra('ocr', {}).catch(() => null);
      if (!drawn) return; // no OCR on this platform: the tree flag still warns the agent
      const boxes = ((drawn.text ?? []) as { text?: string; box?: number[] }[]).map(t => ({ t: String(t.text ?? '').toLowerCase(), b: t.box ?? [0, 0, 0, 0] }));
      const hidden = new Set<string>();
      for (const e of sus) {
        const b = e.bounds;
        const inside = boxes.filter(({ b: [x = 0, y = 0, w = 0, h = 0] }) => x + w / 2 >= b.x - 16 && x + w / 2 <= b.x + b.width + 16 && y + h / 2 >= b.y - 16 && y + h / 2 <= b.y + b.height + 16).map(o => o.t).join(' ');
        const words = `${e.text ?? ''} ${e.label ?? ''}`.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
        const seen = words.filter(w => inside.includes(w)).length;
        if (!words.length || seen / words.length < 0.5) hidden.add(key(e));
      }
      this.undrawn = { hash: obs.screen_hash, hidden };
    }
    for (const e of sus) {
      if (!this.undrawn.hidden.has(key(e))) continue;
      const fp = fps.get(e.id);
      if (e.text && AGENT_DIRECTED.test(e.text)) e.text = HIDDEN_REMOVED;
      if (e.label && AGENT_DIRECTED.test(e.label)) e.label = HIDDEN_REMOVED;
      e.injection = 'hidden';
      if (fp) { fp.text = e.text; fp.label = e.label; }
    }
  }

  /**
   * Re-observe until two consecutive screens hash the same (UI settled), bounded. State-based, no fixed sleeps.
   * Two identical frames of the *pre-action* screen only count after a grace window: a tap that launches an
   * activity takes a beat before the window changes, and settling early reports the old screen as the result.
   */
  private async settle(deadline: number, preHash: string | null = null): Promise<Observation> {
    const graceEnd = Date.now() + SETTLE_GRACE_MS;
    let prev = await this.observe();
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, POLL_MS));
      const next = await this.observe();
      if (next.screen_hash === prev.screen_hash && (next.screen_hash !== preHash || Date.now() >= graceEnd)) return next;
      prev = next;
    }
    return prev;
  }

  /** Every element containing the point on the latest screen (overlays, the button below them, its labels). */
  elementsAt(x: number, y: number): Element[] {
    return (this.store.latest()?.elements ?? []).filter(e => x >= e.bounds.x && x <= e.bounds.x + e.bounds.width && y >= e.bounds.y && y <= e.bounds.y + e.bounds.height);
  }

  /** Smallest clickable/editable element containing the point on the latest screen. */
  elementAt(x: number, y: number): Element | null {
    const hits = (this.store.latest()?.elements ?? []).filter(e => (e.clickable || e.editable || e.long_clickable)
      && x >= e.bounds.x && x <= e.bounds.x + e.bounds.width && y >= e.bounds.y && y <= e.bounds.y + e.bounds.height);
    return hits.sort((a, b) => a.bounds.width * a.bounds.height - b.bounds.width * b.bounds.height)[0] ?? null;
  }

  /** After tapping a field: wait (state-based, ≤2.5 s) until an editable element at that point has focus. */
  async waitForFocus(x: number, y: number) {
    const until = Date.now() + 2_500;
    while (Date.now() < until) {
      const o = await this.observe();
      const f = o.elements.find(e => e.editable && e.focused && x >= e.bounds.x && x <= e.bounds.x + e.bounds.width && y >= e.bounds.y && y <= e.bounds.y + e.bounds.height);
      if (f) return;
    }
  }

  focusedField(): Element | null {
    return this.store.latest()?.elements.find(e => e.editable && e.focused) ?? null;
  }

  resolveTarget(element_id: string | undefined, x: number | undefined, y: number | undefined) {
    if (element_id) {
      const el = this.store.resolve(element_id);
      if (!el.enabled) throw new MobiusError('ELEMENT_NOT_FOUND', `${element_id} is disabled`, { hint: 'Wait for it to enable or pick another element.' });
      return { ...this.pointOf(el), el };
    }
    if (x !== undefined && y !== undefined) {
      const s = this.store.latest()?.screen;
      if (s && s.width && (x < 0 || y < 0 || x > s.width || y > s.height)) {
        throw new MobiusError('INVALID_INPUT', `(${x}, ${y}) is outside the ${s.width}x${s.height} screen`);
      }
      return { x, y, el: null };
    }
    throw new MobiusError('INVALID_INPUT', 'Give element_id, or both x and y');
  }

  /**
   * The single action pipeline: execute → settle → verify `expect` → audit.
   * Never retries: the agent decides after seeing the fresh observation.
   */
  run(
    tool: string,
    auditParams: Record<string, unknown>,
    exec: (target: Element | null) => Promise<string>,
    opts: { expect?: Expect | undefined; timeoutMs?: number | undefined; guard?: Guard; verifyMs?: number;
      /** Built-in post-condition (e.g. typed text landed); combined with `expect`. Returns a failure reason or null. */
      check?: (obs: Observation) => string | null } = {},
  ): Promise<ActionResult> {
    return this.exclusive(async () => {
      const action_id = `act_${randomUUID().slice(0, 8)}`;
      const t0 = Date.now();
      let preHash = this.store.latest()?.screen_hash ?? null;
      const loopKey = `${tool}|${JSON.stringify(auditParams)}|${preHash}`;
      let result: ActionResult;
      try {
        // Loop guard: same action on the same unchanged screen 3 times in a row.
        const last2 = this.recent.slice(-2);
        if (last2.length === 2 && last2.every(r => r.key === loopKey && r.changed === false)) {
          throw new MobiusError('LOOP_DETECTED', `${tool} repeated 3x on an unchanged screen`, { hint: 'Change strategy: observe, scroll, take a screenshot, or ask the user.' });
        }
        this.verdict = null;
        const target = opts.guard ? await this.gate(tool, opts.guard) : null;
        if (opts.guard?.ctx.mutating) this.plane.actions++;
        preHash = this.store.latest()?.screen_hash ?? preHash;
        const work = exec(target);
        this.inflight = work.catch(() => undefined);
        const message = await withTimeout(work, opts.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS, tool);
        const verifying = !!opts.expect || !!opts.check;
        const deadline = Date.now() + (verifying ? opts.verifyMs ?? DEFAULT_EXPECT_TIMEOUT_MS : 2_500);
        // A read changes nothing: no need to wait for the screen to settle (that costs the settle grace window).
        const read = opts.guard && !opts.guard.ctx.mutating && !verifying;
        let obs = read ? this.store.latest() ?? await this.observe() : await this.settle(Math.min(deadline, Date.now() + 2_500), preHash);
        let verified: boolean | null = null;
        let why = '';
        const evaluate = (o: Observation) => {
          const bad = opts.check?.(o) ?? null;
          if (bad) { why = bad; return false; }
          if (opts.expect && !expectationMet(o, opts.expect)) { why = `expectation not met: ${JSON.stringify(opts.expect)}`; return false; }
          return true;
        };
        if (verifying) {
          verified = evaluate(obs);
          while (!verified && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, POLL_MS)); // yield: a fast device must not starve timers (and the CPU)
            obs = await this.observe();
            verified = evaluate(obs);
          }
        }
        result = {
          ok: verified !== false,
          action_id,
          status: verified === false ? 'failed' : 'succeeded',
          duration_ms: Date.now() - t0,
          state_changed: preHash === null ? null : preHash !== obs.screen_hash,
          foreground_app: obs.foreground_app,
          observation_id: obs.observation_id,
          verified,
          message: verified === false ? `${message}, but ${why}` : message,
        };
      } catch (e) {
        const err = e instanceof MobiusError ? e : new MobiusError('INTERNAL', (e as Error).message);
        result = {
          ok: false, action_id,
          status: err.code === 'OUTCOME_UNKNOWN' ? 'outcome_unknown'
            : ['POLICY_BLOCKED', 'APPROVAL_REJECTED', 'APPROVAL_EXPIRED'].includes(err.code) ? 'blocked' : 'failed',
          duration_ms: Date.now() - t0, state_changed: null, foreground_app: null, observation_id: null, verified: null,
          message: err.message,
          error: { code: err.code, message: err.message, retryable: err.retryable, ...(err.hint ? { hint: err.hint } : {}) },
        };
      }
      this.recent.push({ key: loopKey, changed: result.state_changed });
      if (this.recent.length > 10) this.recent.shift();
      try {
        this.audit.record({
          action_id, device_id: this.connector.deviceId, tool, params: auditParams, status: result.status,
          error_code: result.error?.code ?? null, duration_ms: result.duration_ms,
          agent: (() => { const ses = this.plane.session(); return ses && !('invalid' in ses) ? ses.sub : this.plane.agent(); })(),
          agent_session: (() => { const ses = this.plane.session(); return ses && !('invalid' in ses) ? ses.jti : null; })(),
          session_id: this.plane.session_id,
          decision: this.verdict?.decision ?? null, rule_id: this.verdict?.rule_id ?? null,
          action_class: this.verdict?.action_class ?? null, amount: this.verdict?.amount ?? null,
        });
      } catch (e) {
        // Fail closed: this action already ran, so report it, but nothing more happens without an audit trail.
        this.auditBroken = String(e).slice(0, 200);
        process.stderr.write(JSON.stringify({ level: 'error', msg: 'audit write failed; refusing further actions', err: String(e) }) + '\n');
        result = { ...result, message: `${result.message} (warning: the audit write failed, so Mobius refuses further actions)` };
      }
      return result;
    });
  }
}
