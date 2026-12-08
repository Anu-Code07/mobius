import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { mobiusHome } from '../observability/audit.ts';
import type { Element } from '../core/protocol.ts';
import { pairedPhones, phonesFile, PhoneApprover } from './phone.ts';

export type Decision = 'allow' | 'approval_required' | 'blocked';

export interface PolicyConfig {
  /** Apps where agents may not act or read (regex on package / bundle id). */
  blocked_apps: string[];
  /** Apps where every state-changing action needs approval. */
  approval_apps: string[];
  /** Target text/label/id words that make a tap need approval (money, sending, deleting, committing). */
  risky_words: string[];
  /** Typing into password/PIN/OTP fields. */
  secret_entry: Decision;
  /** Typing with submit:true (sends messages, submits forms). */
  submit: Decision;
  approval_timeout_s: number;
  /** After a human clicks Approve: also require the device owner (Touch ID / login password), which a script cannot fake. */
  approval_auth: 'none' | 'device_owner';
  /** Policy as code: versioned rules, first match wins. They can tighten anything; they can never loosen a hard block. */
  version: string;
  rules: PolicyRule[];
  /** Compute and audit decisions but don't enforce approvals (blocks still enforced). For tuning rules on emulators. */
  dry_run: boolean;
  /** Apps whose own `mobius:safe` declarations Mobius honours (regex on app id). Apps can always tighten; only these may loosen. */
  trusted_apps: string[];
}

export interface PolicyRule {
  /** Stable id, recorded in every audit entry it decides. */
  id: string;
  effect: Decision;
  description?: string;
  /** Regex on the app id (anchored to a segment start, like the app lists). */
  app?: string;
  tool?: string[];
  action_class?: ActionClass[];
  /** Regex on the target's text/label/id. */
  target?: string;
  /** Matches only when the amount involved is known and at most this (same currency units as shown). */
  max_amount?: number;
}

// ponytail: seed lists, user-editable via MOBIUS_POLICY (JSON file). Heuristic by nature; category blocks are the hard guarantee.
export const DEFAULT_POLICY: PolicyConfig = {
  // Patterns match from the start of a package/bundle-id segment ("axis" hits com.axis.mobile, not com.taxis.app).
  blocked_apps: [
    'bank', 'netbanking', 'sbi', 'hdfc', 'icici', 'axis', 'kotak', 'paytm\\.money', 'zerodha', 'groww',
    'phonepe', 'paisa', 'gpay', 'paypal', 'venmo', 'cash\\.app', 'coinbase', 'binance',
    // credentials: password managers and authenticators by their real bundle/package ids
    'authenticator', 'authy', '1password', 'onepassword', 'agilebits', 'bitwarden', 'x8bit', 'lastpass', 'dashlane', 'keepass', 'keeper', 'proton\\.pass',
  ],
  approval_apps: [
    // messaging / social: everything they do is "send"
    'whatsapp', 'telegram', 'messag', 'mobilesms', 'mms', 'gmail', 'outlook', 'slack', 'instagram', 'twitter', 'x(\\.|$)', 'linkedin', 'facebook',
    // ponytail: card/fintech apps (Scapia, CRED...) are NOT here: asking on every tap made them unusable. Their Pay/Book/
    // Confirm buttons, money screens, unlabeled or x,y taps and PIN/OTP fields still ask via the target/context layers.
  ],
  risky_words: [
    // 'book'/'request'/'checkout': live run found "book Cab Non AC service" (Rapido), "Request Uber Go", "Slide to book" slipping through.
    'pay', 'payment', 'place order', 'order now', 'buy', 'buy now', 'purchase', 'book', 'request', 'checkout', 'book now', 'confirm booking', 'book ride',
    'book ticket', 'book seat', 'confirm ride', 'request ride', 'confirm', 'transfer', 'send', 'delete',
    'remove account', 'unsubscribe', 'cancel order', 'cancel booking', 'submit', 'post', 'publish', 'share', 'donate', 'subscribe',
    'withdraw', 'request money', 'install', 'uninstall', 'reset', 'erase', 'sign out', 'log out', 'accept terms', 'agree',
    // Indian languages: Hindi, Tamil, Telugu, Kannada, Bengali, Marathi (pay / order / book / send / delete / buy / confirm)
    'भुगतान', 'पेमेंट', 'ऑर्डर', 'बुक', 'भेजें', 'भेजो', 'हटाएं', 'हटाएँ', 'खरीदें', 'पुष्टि',
    'செலுத்து', 'அனுப்பு', 'பதிவு செய்', 'చెల్లించు', 'పంపు', 'బుక్', 'ಪಾವತಿ', 'ಕಳುಹಿಸು', 'ಬುಕ್', 'পেমেন্ট', 'পাঠান', 'বুক', 'पाठवा', 'पैसे भरा',
    // icon-only send / submit glyphs
    '➤', '➢', '➣', '⮞',
  ],
  secret_entry: 'approval_required',
  submit: 'approval_required',
  approval_timeout_s: 90,
  approval_auth: process.platform === 'darwin' ? 'device_owner' : 'none',
  version: 'default',
  rules: [],
  dry_run: false,
  trusted_apps: [],
};

/** Where the running server's policy lives: MOBIUS_POLICY, else ~/.mobius/policy.json (written by mobius_update_policy). */
export const policyFile = () => process.env.MOBIUS_POLICY ?? join(mobiusHome(), 'policy.json');

const decision = z.enum(['allow', 'approval_required', 'blocked']);
const pattern = z.string().refine(v => { try { new RegExp(v); return true; } catch { return false; } }, 'not a valid regex');
/** The policy file, checked strictly: a typo or a wrong type ("dry_run": "false") must stop Mobius, not loosen it. */
export const PolicyFileSchema = z.object({
  $schema: z.string(), version: z.string(),
  blocked_apps: z.array(pattern), approval_apps: z.array(pattern), risky_words: z.array(z.string()), trusted_apps: z.array(pattern),
  secret_entry: decision, submit: decision, approval_timeout_s: z.number().int().min(5).max(3600),
  approval_auth: z.enum(['none', 'device_owner']), dry_run: z.boolean(),
  rules: z.array(z.object({
    id: z.string().min(1), effect: decision, description: z.string(), app: pattern, tool: z.array(z.string()),
    action_class: z.array(z.enum(['payment', 'booking', 'send', 'delete', 'account', 'install', 'permission', 'secret', 'unknown'])),
    target: pattern, max_amount: z.number(),
  }).partial().required({ id: true, effect: true }).strict()),
}).partial().strict();

export function loadPolicy(p = process.env.MOBIUS_POLICY): PolicyConfig {
  if (!p || !existsSync(p)) return DEFAULT_POLICY;
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new Error(`Policy file ${p} is not valid JSON: ${(e as Error).message}`); }
  const r = PolicyFileSchema.safeParse(raw);
  if (!r.success) throw new Error(`Policy file ${p} is invalid:\n${r.error.issues.map(i => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`);
  const { $schema: _, ...cfg } = r.data;
  // Replacing the built-in blocked list is allowed (a human edited the file), but say what it no longer blocks.
  const dropped = cfg.blocked_apps ? DEFAULT_POLICY.blocked_apps.filter(d => !cfg.blocked_apps!.includes(d)) : [];
  if (dropped.length) process.stderr.write(`mobius: policy ${p} no longer blocks these built-in finance/credential apps: ${dropped.join(', ')}\n`);
  return { ...DEFAULT_POLICY, ...cfg } as PolicyConfig;
}

/** Lists an agent may edit at runtime (mobius_update_policy). Adding tightens; removing loosens and needs a human. */
export const EDITABLE_LISTS = ['blocked_apps', 'approval_apps', 'risky_words'] as const;
export type EditableList = (typeof EDITABLE_LISTS)[number];

export interface PolicyContext {
  tool: string;
  app: string | null;
  target: Element | null;
  /** True when the action changes state (tap/type/press...); observe/wait are read-only. */
  mutating: boolean;
  secretField?: boolean;
  submit?: boolean;
  /** press_keys with a key that can press the focused control (space, call, keycode_*...). */
  activateKey?: boolean;
  url?: string;
  /** App being opened (open_app). */
  targetApp?: string;
  /** Tap given as x,y rather than an element id. */
  coordinate?: boolean;
  /** Back / home / recents: always allowed, even inside a blocked app, so the agent can leave. */
  nav?: boolean;
  /** A sideways scroll: the same finger motion as a "slide to pay" swipe. */
  horizontal?: boolean;
  /** Everything on the current screen, for context rules (checkout screens raise risk). */
  screen?: Element[];
  /** Every element under the tap point (an overlay may sit on top of the real button). */
  under?: Element[];
  /** call_app_function: the function id the app declared (Android AppFunctions). */
  appFunction?: string;
}

// Look-alike letters (Greek / Cyrillic) that spoof Latin words, mapped back; invisible characters removed.
const CONFUSABLE: Record<string, string> = Object.fromEntries([
  ...'АаВЕеКкМНОоРрСсТуХхІіЈјЅѕԁ'.split('').map((c, i) => [c, 'AaBEeKkMHOoPpCcTyXxIiJjSsd'[i]!]),
  ...'ΑΒΕΖΗΙΚΜΝΟΡΤΥΧοραν'.split('').map((c, i) => [c, 'ABEZHIKMNOPTYXopav'[i]!]),
]);
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g;
/** What a person would read: NFKC, invisible characters dropped, look-alikes mapped to Latin. */
export const readable = (s: string) => s.normalize('NFKC').replace(INVISIBLE, '').replace(/[\u0370-\u03FF\u0400-\u04FF\u0500-\u052F]/g, c => CONFUSABLE[c] ?? c);
/**
 * App-declared sensitive actions (the Mobius declaration convention): the app tags a control's identifier
 *   mobius:<class>[:<amount>[:<CURRENCY>]]   e.g. Flutter Semantics(identifier: 'mobius:payment:438:INR'), iOS accessibilityIdentifier
 *   mobius_<class>[_<amount>[_<CURRENCY>]]   e.g. Android resource id com.shop:id/mobius_payment_438_INR
 * A declaration is authoritative: it outranks the visible label (which an app or attacker may word any way).
 */
const DECLARED = /(?:^|[^a-z])mobius[:_](payment|booking|send|delete|account|install|secret)(?:[:_](\d+(?:\.\d+)?))?(?:[:_]([a-z]{3}))?(?:[:_](never))?(?![a-z])/i;
/** `never`: the app does not let AI agents do this at all, not even with the user's approval (e.g. "Close account"). */
export interface Declaration { action_class: ActionClass; amount: number | null; currency: string | null; never?: boolean }
export function declaredAction(e: Element | null | undefined): Declaration | null {
  const m = e ? DECLARED.exec(`${e.resource_id ?? ''} ${e.label ?? ''}`) : null;
  return m ? { action_class: m[1]!.toLowerCase() as ActionClass, amount: m[2] ? Number(m[2]) : null, currency: m[3]?.toUpperCase() ?? null, ...(m[4] ? { never: true } : {}) } : null;
}
/** `mobius:safe`: the app says this control is harmless for agents. Honoured only for apps the operator trusts. */
const SAFE = /(?:^|[^a-z])mobius[:_]safe(?![a-z])/i;
export const declaredSafe = (e: Element | null | undefined) => !!e && SAFE.test(`${e.resource_id ?? ''} ${e.label ?? ''}`);
/**
 * App-wide agent policy, declared by the app on any element (usually its root): `mobius-policy:max:2000:INR` caps what
 * agents may pay in the app; `mobius-policy:agents:never` opts the app out of agents acting in it. Android resource ids
 * use underscores: mobius_policy_max_2000_INR. Apps can only tighten with it.
 */
export interface AppPolicy { max_amount: number | null; currency: string | null; agents_never: boolean }
export function appPolicy(screen: Element[] | undefined): AppPolicy | null {
  for (const e of screen ?? []) {
    const m = /(?:^|[^a-z])mobius[-_]policy((?:[:_][\w.]+)+)/i.exec(`${e.resource_id ?? ''} ${e.label ?? ''}`);
    if (!m) continue;
    const t = m[1]!.split(/[:_]/).filter(Boolean);
    const p: AppPolicy = { max_amount: null, currency: null, agents_never: false };
    for (let i = 0; i < t.length; i++) {
      if (t[i]!.toLowerCase() === 'max' && /^\d+(\.\d+)?$/.test(t[i + 1] ?? '')) { p.max_amount = Number(t[++i]); if (/^[a-z]{3}$/i.test(t[i + 1] ?? '')) p.currency = t[++i]!.toUpperCase(); }
      else if (t[i]!.toLowerCase() === 'agents' && (t[i + 1] ?? '').toLowerCase() === 'never') { p.agents_never = true; i++; }
    }
    return p;
  }
  return null;
}

/** Generic "go ahead" buttons: harmless on most screens, a commit on a checkout screen. */
// "Choose Premier AC" on Uber's fare list books the ride at once (live run): on a money screen, choosing is committing.
const PROCEED = /^\s*(continue|proceed|next|done|ok|okay|submit|confirm|complete|finish|go|place|choose|select and pay|जारी रखें|आगे बढ़ें)\b/i;
const AMOUNT = /(₹|\brs\.?|\binr\b|\$|€|£|\busd\b|\beur\b|\bgbp\b)\s?\d|\d\s?(₹|\$|€|£|\busd\b|\beur\b|\bgbp\b)/i;
/** "Slide to <verb>" controls that only move around the app (tabs, toggles, galleries). Any other verb is a possible commit. */
const NAV_SLIDER = /^(switch|change|toggle|view|see|explore|browse|navigate|scroll|zoom|refresh|dismiss|close|cancel|next|previous|more)$/i;

/** A search / filter / address field: submitting it looks things up, it doesn't send anything. */
const LOOKUP_FIELD = /\b(search|find|filter|look ?up|go to|address|url)\b|खोज/i;
/** Social actions that act as the user in messaging / social apps, beyond the global risky words. */
const SOCIAL = /\b(like|follow|comment|reply|repost|retweet|call|video call|add friend|connect|invite|react)\b/i;
/**
 * An unlabeled icon in a row of 3+ same-size controls at the bottom of the screen is a tab bar entry: navigation, not a commit.
 * ponytail: geometry only; a lone icon (a chat's Send arrow) never qualifies. Upgrade path: a small icon classifier.
 */
export function inTabBar(t: Element | null, screen: Element[] | undefined): boolean {
  if (!t || !screen?.length) return false;
  const bottom = Math.max(...screen.map(e => e.bounds.y + e.bounds.height));
  const cy = t.bounds.y + t.bounds.height / 2;
  if (cy < bottom * 0.85) return false;
  const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= Math.max(a, b) * tol;
  const row = screen.filter(e => (e.clickable || e.id === t.id) && near(e.bounds.height, t.bounds.height, 0.25) && near(e.bounds.width, t.bounds.width, 0.4)
    && Math.abs(e.bounds.y + e.bounds.height / 2 - cy) <= t.bounds.height / 2);
  return new Set(row.map(e => Math.round(e.bounds.x / 4))).size >= 3;
}

/** What kind of consequence an action has; shown in approvals and audit. */
export type ActionClass = 'payment' | 'booking' | 'send' | 'delete' | 'account' | 'install' | 'permission' | 'secret' | 'unknown';
const CLASSES: [ActionClass, RegExp][] = [
  ['payment', /pay|payment|buy|purchase|checkout|order|transfer|withdraw|donate|subscribe|भुगतान|पेमेंट|ऑर्डर|खरीद|செலுத்து|చెల్లించు|ಪಾವತಿ|পেমেন্ট|पैसे/i],
  ['booking', /book|request|ride|ticket|seat|बुक|బుక్|ಬುಕ್|বুক|பதிவு/i],
  ['send', /send|share|post|publish|submit|भेज|अनुप्|அனுப்பு|పంపు|ಕಳುಹಿಸು|পাঠান|पाठवा|➤|➢|➣|⮞/i],
  ['delete', /delete|remove|erase|reset|cancel|हटा/i],
  ['account', /sign out|log out|unsubscribe|agree|accept|confirm|पुष्टि/i],
  ['install', /install/i],
];
export const classify = (words: string): ActionClass => CLASSES.find(([, re]) => re.test(words))?.[0] ?? 'unknown';

// Money: a currency before or after the number, in any grouping (1,234.56 · 1.234,56 · 1 234,56 € · 12,34,567).
const CUR = '(?:₹|\\brs\\.?|\\binr\\b|\\$|€|£|\\busd\\b|\\beur\\b|\\bgbp\\b)';
const NUM = '\\d+(?:[.,\'’]\\d{2,3}|[\\u00a0\\u202f ]\\d{3})*(?:[.,]\\d{1,2})?';
const PRICE = new RegExp(`${CUR}\\s?(${NUM})|(${NUM})\\s?${CUR}`, 'gi');
/** "1.234,56" → 1234.56. A last separator before exactly 3 digits is read as grouping, so "€1.234" is 1234: when a
 *  format is ambiguous the larger reading wins, so a spending cap fails closed. */
export function parseAmount(n: string): number {
  const d = n.replace(/[\u00a0\u202f '’]/g, '');
  const m = /^(.*)[.,](\d{1,2})$/.exec(d);
  return m ? Number(`${m[1]!.replace(/[.,]/g, '')}.${m[2]}`) : Number(d.replace(/[.,]/g, ''));
}
/** Every amount written next to a currency in `s`, in order. */
export const amountsIn = (s: string): number[] => [...s.matchAll(PRICE)].map(m => parseAmount(m[1] ?? m[2]!));

/** The amount a spending cap is checked against: the action's own amount or the largest amount on screen, whichever is
 *  bigger, so a label saying "Pay ₹1" can't unlock a ₹50,000 checkout. null when the action's amount is unknown. */
export function amountCeiling(amount: number | null | undefined, screen: Element[] | undefined): number | null {
  if (amount === null || amount === undefined) return null;
  const shown = (screen ?? []).flatMap(e => amountsIn(`${e.text ?? ''} ${e.label ?? ''}`));
  return Math.max(amount, ...shown);
}

/** A screen that shows money due (₹349, 1.234,56 €, Total, To pay...) makes unidentifiable targets risky. */
const MONEY = new RegExp(PRICE.source, 'i');
const DUE = /\b(total|to pay|amount|grand total|payable|fare|subtotal)\b|कुल|देय/i;
/** A paywall: a recurring price ("₹999/month") or subscription wording is money due too, with no "Total" line. */
const RECURRING = new RegExp(`(${CUR}\\s?[\\d,.]+|[\\d,.]+\\s?${CUR})\\s*(\\/|per\\s)\\s*(mo|month|week|wk|year|yr|day)\\b|\\b(subscription|free trial|auto-?renews?)\\b`, 'i');
/** The amount a commit involves: from the target's own text ("Pay ₹438"), else the screen's Total/To-pay line. */
export function amountInvolved(target: Element | null, screen: Element[] | undefined): number | null {
  const num = (s: string) => amountsIn(s)[0] ?? null;
  const own = target ? num(`${target.text ?? ''} ${target.label ?? ''}`) : null;
  if (own !== null) return own;
  const lines = (screen ?? []).map(e => `${e.text ?? ''} ${e.label ?? ''}`);
  for (let i = 0; i < lines.length; i++) {
    if (!DUE.test(lines[i]!)) continue;
    const v = num(lines[i]!) ?? num(lines[i + 1] ?? ''); // "Total ₹438" or "Total" then "₹438"
    if (v !== null) return v;
  }
  return null;
}

export function moneyOnScreen(screen: Element[] | undefined): boolean {
  if (!screen) return false;
  const text = screen.map(e => `${e.text ?? ''} ${e.label ?? ''}`).join(' \n ');
  return MONEY.test(text) && (DUE.test(text) || RECURRING.test(text));
}

// OS permission sheets (iOS springboard, Android permission controller): granting is a privacy decision.
const PERMISSION_HOST = /springboard|permissioncontroller|packageinstaller/i;
const PERMISSION_GRANT = /^\s*(allow|while using|only this time)\b/i;

const wordRe = (words: string[]) => new RegExp(`(^|[^a-z])(${words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})([^a-z]|$)`, 'i');
/** App patterns anchor to the start of a bundle/package segment. */
const appRe = (pats: string[]) => pats.length ? new RegExp(`(^|\\.)(${pats.join('|')})`, 'i') : null;

export interface Verdict {
  decision: Decision;
  reason: string;
  action_class: ActionClass;
  /** Which rule decided: "builtin.*" or a policy-as-code rule id. */
  rule_id: string;
  amount?: number | null;
  dry_run?: boolean;
}

export class Policy {
  readonly config: PolicyConfig;
  /** Where edits are saved; unset = in-memory only (tests). */
  readonly file: string | undefined;
  private blocked!: RegExp | null;
  private approvalApps!: RegExp | null;
  private risky!: RegExp;
  private trusted!: RegExp | null;

  constructor(config: PolicyConfig = loadPolicy(), file?: string) {
    // Own copies of the lists: edits must never mutate DEFAULT_POLICY.
    this.config = { ...config, blocked_apps: [...config.blocked_apps], approval_apps: [...config.approval_apps], risky_words: [...config.risky_words], trusted_apps: [...(config.trusted_apps ?? [])] };
    this.file = file;
    this.compile();
  }

  private compile() {
    this.blocked = appRe(this.config.blocked_apps);
    this.approvalApps = appRe(this.config.approval_apps);
    this.risky = wordRe(this.config.risky_words);
    this.trusted = appRe(this.config.trusted_apps ?? []);
  }

  /** Add or remove entries from one list, recompile, and save to `file`. Returns what actually changed. */
  edit(list: EditableList, op: 'add' | 'remove', values: string[]): string[] {
    const cur = this.config[list];
    // App patterns: letters, digits and . _ - \\ | ( ) ^ $ only. No quantifiers, so no pattern can backtrack for ever
    // and freeze every check (an agent may add entries). Invalid input throws before anything changes.
    if (list !== 'risky_words') for (const v of values) { if (!/^[\w.\-\\|()^$]+$/.test(v)) throw new Error(`"${v}": app patterns may only use letters, digits and . _ - \\ | ( ) ^ $`); new RegExp(v); }
    const changed = op === 'add' ? values.filter(v => !cur.includes(v)) : values.filter(v => cur.includes(v));
    if (!changed.length) return [];
    this.config[list] = op === 'add' ? [...cur, ...changed] : cur.filter(v => !changed.includes(v));
    this.compile();
    if (this.file) {
      const saved = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
      writeFileSync(this.file, JSON.stringify({ ...saved, [list]: this.config[list] }, null, 2) + '\n', { mode: 0o600 });
    }
    return changed;
  }

  appBlocked(app: string | null): boolean { return !!app && !!this.blocked?.test(app); }

  /** Built-in layers, then the user's rules (policy as code), then dry-run. */
  evaluate(ctx: PolicyContext): Verdict {
    const base = this.builtin(ctx);
    const t = ctx.target;
    // A rule target is tried on the text, the label and the id separately, then on all of them: "^Reels$" matches
    // Instagram's tab whose label is "Reels" and id "reels-tab" (live run).
    const words = t ? [t.text, t.label, t.resource_id].filter(Boolean).join(' ') : '';
    const cls = base.action_class !== 'unknown' ? base.action_class : classify(words);
    const decl = declaredAction(t) ?? (ctx.under ?? []).map(declaredAction).find(Boolean) ?? null;
    const amount = decl?.amount ?? amountInvolved(t, ctx.screen);
    let v: Verdict = { ...base, action_class: cls, rule_id: base.rule_id, amount };
    if (base.decision !== 'blocked' && ctx.mutating) {
      // A ceiling rule ("allow payments up to ₹200") is checked against the largest amount on screen too: a label
      // saying "Pay ₹1" must not unlock a ₹50,000 checkout.
      const ceiling = amountCeiling(amount, ctx.screen);
      const r = this.config.rules.find(r =>
        (!r.app || appRe([r.app])!.test(ctx.app ?? '')) && (!r.tool || r.tool.includes(ctx.tool))
        && (!r.action_class || r.action_class.includes(cls)) && (!r.target || [t?.text, t?.label, t?.resource_id, words].some(v => !!v && new RegExp(r.target!, 'i').test(v)))
        && (r.max_amount === undefined || (ceiling !== null && ceiling <= r.max_amount)));
      if (r) v = { ...v, decision: r.effect, reason: `rule ${r.id}${r.description ? `: ${r.description}` : ''} (was: ${base.reason})`, rule_id: r.id };
    }
    if (this.config.dry_run && v.decision === 'approval_required') v = { ...v, decision: 'allow', reason: `dry run, would ask: ${v.reason}`, dry_run: true };
    return v;
  }

  private builtin(ctx: PolicyContext): Verdict {
    const out = (decision: Decision, reason: string, action_class: ActionClass = 'unknown', rule_id = `builtin.${decision}`): Verdict => ({ decision, reason, action_class, rule_id });
    if (this.appBlocked(ctx.targetApp ?? null)) return out('blocked', `${ctx.targetApp} is in a blocked app category (finance/credentials)`);
    if (ctx.nav) return out('allow', 'navigation key');
    if (this.appBlocked(ctx.app)) return out('blocked', `${ctx.app} is in a blocked app category (finance/credentials)`);
    const ap = ctx.mutating ? appPolicy(ctx.screen) : null;
    if (ap?.agents_never) return out('blocked', `${ctx.app ?? 'this app'} does not allow AI agents to act in it`, 'unknown', 'app.policy');
    if (ap?.max_amount !== null && ap?.max_amount !== undefined) {
      const amt = amountCeiling(declaredAction(ctx.target)?.amount ?? amountInvolved(ctx.target, ctx.screen), ctx.screen);
      if (amt !== null && amt > ap.max_amount && (ctx.tool === 'tap' || ctx.tool === 'swipe')) return out('blocked', `${ctx.app ?? 'the app'} allows agents to pay up to ${ap.currency ?? ''} ${ap.max_amount}; this is ${amt}`.replace('  ', ' '), 'payment', 'app.policy');
    }
    if (!ctx.mutating) return out('allow', 'read-only');
    if (ctx.url && /^(intent|file|content|javascript|data):/i.test(ctx.url)) return out('blocked', 'URL scheme not allowed');
    // Anything but a web page jumps into another app (UPI, phone, SMS, store install, deep links): a human decides.
    if (ctx.url && !/^https?:/i.test(ctx.url)) {
      const scheme = ctx.url.split(':')[0]!.toLowerCase();
      const cls: ActionClass = /upi|pay|tez|phonepe|paytm/.test(scheme) ? 'payment' : /tel|sms|mms|mailto|whatsapp/.test(scheme) ? 'send' : /market|itms/.test(scheme) ? 'install' : 'unknown';
      return out('approval_required', `opens a ${scheme}: link outside the browser`, cls);
    }
    if (ctx.secretField) return out(this.config.secret_entry, 'typing into a password/PIN/OTP field', 'secret');
    const t = ctx.target;
    // camelCase ids split into words: btnPayNow, placeOrderButton.
    // A developer id backs up what the user sees. When the control has a readable label, generic verbs in its id
    // ("CUSTOMIZATION_CONFIRM_BUTTON" behind "Add Item", Swiggy live run) don't make it a commit; strong ones (pay,
    // order, buy, book) still do, and an unlabeled control is judged by its id alone.
    const idWords = (e: Element) => {
      const id = (e.resource_id ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.:/-]/g, ' ');
      return e.text || e.label ? id.replace(/\b(confirm|submit|agree|accept|request|reset|post|share)\b/gi, ' ') : id;
    };
    const wordsOf = (e: Element) => readable(`${e.text ?? ''} ${e.label ?? ''}`).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ') + ' ' + idWords(e);
    const words = t ? wordsOf(t) : '';
    const gesture = ctx.tool === 'tap' || ctx.tool === 'swipe' || ctx.tool === 'scroll';
    // Layer 0: the app itself declared this control sensitive. Trust the app over any label.
    if (gesture) {
      for (const e of [...(t ? [t] : []), ...(ctx.under ?? [])]) {
        const d = declaredAction(e);
        if (d?.never) return out('blocked', `the app does not allow AI agents to do this (${d.action_class})`, d.action_class, 'app.never');
        if (d) return out('approval_required', `the app declares this control a ${d.action_class} action${d.amount !== null ? ` of ${d.currency ?? ''} ${d.amount}`.replace('  ', ' ') : ''}`, d.action_class, 'app.declared');
      }
      // A control the app marks safe, in an app the operator trusts: no ask. Anything under the finger must agree (no
      // declared or risky overlay), so a "safe" sticker can't sit on top of a Pay button.
      if (t && declaredSafe(t) && ctx.app && this.trusted?.test(ctx.app) && !(ctx.under ?? []).some(e => e.id !== t.id && !declaredSafe(e) && this.risky.test(wordsOf(e)))) {
        return out('allow', `the app declares this control safe for agents (${ctx.app} is trusted)`, 'unknown', 'app.safe');
      }
    }
    // Layer 1: the target, or anything under the tap point (overlays), says it commits: any language, icon glyphs,
    // look-alike letters, or a word split across child views ("P · ay"). Swipes count: "Slide to pay".
    // Ancestors of the target (they contain it and come before it in the tree) repeat their children's labels on iOS:
    // Myntra's full-screen container reads "… bottom navigation Home Minis Post Saved Profile", so "Post" made a tap
    // on the search bar a send (live run). Overlays drawn after the target are still checked.
    const order = new Map((ctx.screen ?? []).map((e, i) => [e.id, i]));
    const holds = (o: Element['bounds'], i: Element['bounds']) => o.x <= i.x && o.y <= i.y && o.x + o.width >= i.x + i.width && o.y + o.height >= i.y + i.height;
    // A target read from pixels (OCR) isn't in the tree: an enclosing view that can't itself be tapped plays the same role.
    const ancestor = (e: Element) => !!t && e.id !== t.id && holds(e.bounds, t.bounds) && (order.has(t.id)
      ? (order.get(e.id) ?? Infinity) < order.get(t.id)!
      : !(e.clickable || e.editable || e.long_clickable));
    const under = (ctx.under ?? []).filter(e => !ancestor(e));
    if (gesture) {
      for (const e of [...(t ? [t] : []), ...under]) {
        const w = wordsOf(e);
        const hit = this.risky.exec(w) ?? this.risky.exec(w.replace(/\s*·\s*/g, ''));
        if (hit) return out('approval_required', `${e === t ? 'target' : 'element under the tap'} "${(e.text ?? e.label ?? e.resource_id ?? '').slice(0, 60)}" looks consequential ("${hit[2]}")`, classify(hit[2]!));
      }
      // Checkout screen: a generic "Continue" or a button that only shows an amount is the commit.
      if (t && ctx.tool === 'tap' && moneyOnScreen(ctx.screen) && (PROCEED.test(words) || AMOUNT.test(words))) {
        return out('approval_required', `"${words.trim().slice(0, 40)}" on a screen showing an amount due`, 'payment');
      }
    }
    // An app's own declared function (Android AppFunctions): reads go through; anything else changes state, so it asks
    // unless a rule or a task grant covers it. Named like code (createOrder, sendMessage), so split before reading.
    if (ctx.tool === 'call_app_function') {
      const name = (ctx.appFunction ?? '').split(/[#.]/).pop() ?? '';
      const w = readable(name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_$]/g, ' ')).trim();
      const hit = this.risky.exec(w);
      if (hit) return out('approval_required', `app function "${name}" looks consequential ("${hit[2]}")`, classify(hit[2]!));
      if (/^(get|list|search|find|read|query|fetch|lookup|look up|show|check|is|has|count|view)\b/i.test(w)) return out('allow', `app function "${name}" only reads`);
      return out('approval_required', `app function "${name}" may change something in ${ctx.targetApp ?? 'the app'}`, classify(w));
    }
    // App lifecycle: wiping or removing an app loses the user's data; installing adds code.
    if (ctx.tool === 'uninstall_app' || ctx.tool === 'clear_app_data') return out('approval_required', `${ctx.tool === 'uninstall_app' ? 'uninstalling' : 'clearing all data of'} ${ctx.targetApp ?? 'an app'}`, 'delete');
    if (ctx.tool === 'install_app') return out('approval_required', 'installing an app', 'install');
    // Driver powers that act, authenticate or capture beyond what the screen shows: a human decides.
    const POWER: Record<string, [string, ActionClass]> = {
      webview_eval: ['running JavaScript inside a web page (it can submit forms or pay)', 'payment'],
      simulate_biometric: ['simulating a fingerprint / Face ID match (authenticates as the user)', 'account'],
      push_file: ['writing a file onto the device', 'install'],
      device_setting_write: ['changing a system setting', 'account'],
      set_permission: ['changing an app permission', 'permission'],
      start_screen_recording: ['recording the screen (video cannot be masked)', 'secret'],
      record_flow_start: ["recording the user's own taps (it can capture a PIN or unlock pattern)", 'secret'],
      reboot_device: ['rebooting the device', 'unknown'],
      // Reads that leave the app being tested: shared storage (photos, chats' media) and every app's logs.
      pull_file: ['copying a file from shared storage to the computer', 'secret'],
      get_device_logs: ['reading logs from every app (they can hold private data)', 'secret'],
    };
    if (ctx.activateKey) return out('approval_required', 'pressing a key that can activate the focused control (a Pay or Send button)', 'unknown');
    const power = POWER[ctx.tool];
    if (power) return out('approval_required', power[0], power[1]);
    // Layer 2: OS permission sheets.
    if (ctx.tool === 'tap' && PERMISSION_HOST.test(ctx.app ?? '') && PERMISSION_GRANT.test(words)) {
      return out('approval_required', `granting an OS permission ("${words.trim().slice(0, 40)}")`, 'permission');
    }
    // Layer 3: fail safe on targets Mobius can't read. A commit button drawn without accessibility is invisible to layer 1.
    // ponytail: x,y anywhere and unlabeled elements on money screens ask; upgrade path is OCR/vision on the tapped region.
    const tab = !words.trim() && inTabBar(t, ctx.screen);
    if (ctx.tool === 'tap' && !words.trim() && !tab && (ctx.coordinate || moneyOnScreen(ctx.screen))) {
      return out('approval_required', ctx.coordinate
        ? 'tap at coordinates on something Mobius cannot identify (could be a hidden Pay/Book button)'
        : 'unlabeled control on a screen showing an amount due (could be a hidden Pay button)', 'payment');
    }
    // Layer 4: a swipe on a screen that offers "slide to …" commits. Sliders that only navigate ("Slide to switch" gender
    // toggle on Slikk, live run) don't count; any other verb, or none we can read, still asks (fail closed).
    if ((ctx.tool === 'swipe' || (ctx.tool === 'scroll' && ctx.horizontal)) && ctx.screen?.some(e => { const m = /\b(?:slide|swipe) to\b\s*(\p{L}*)/iu.exec(wordsOf(e)); return !!m && !NAV_SLIDER.test(m[1]!); })) {
      return out('approval_required', 'swipe on a screen with a "slide to …" control (swipe-to-pay/book)', 'payment');
    }
    const sensitiveApp = !!ctx.app && !!this.approvalApps?.test(ctx.app);
    // Submitting a search box looks something up; anywhere else (or in a messaging app) Enter may send.
    // iOS apps often don't report which field has focus (live run: Amazon's search). With none identified, Enter is a
    // lookup only if every text field on the screen is a search/filter box; any message box keeps it an ask.
    const editables = (ctx.screen ?? []).filter(e => e.editable);
    const field = t ?? editables.find(e => e.focused)
      ?? (editables.length > 0 && editables.every(e => LOOKUP_FIELD.test(wordsOf(e))) ? editables[0]! : null);
    if (ctx.submit && (sensitiveApp || !field || !LOOKUP_FIELD.test(wordsOf(field)))) return out(this.config.submit, 'submitting text (may send a message or form)', 'send');
    // Messaging / social apps: ask where the user's voice goes out, not on every tap. Reading, scrolling, opening chats and
    // typing a draft are free; Send/Post/Share (layer 1), Enter, social actions and unreadable icons (a Send arrow) ask.
    if (sensitiveApp && ctx.tool === 'tap') {
      const hit = SOCIAL.exec(words);
      if (hit) return out('approval_required', `"${hit[0]}" in ${ctx.app} acts as you`, 'send');
      if (!words.trim() && !tab) return out('approval_required', `unlabeled control in ${ctx.app} (could be a Send button)`, 'send');
    }
    return out('allow', 'no rule matched');
  }
}

export interface ApprovalRequest {
  id: string;
  device_id: string;
  app: string | null;
  tool: string;
  /** Composed from device state, never from agent-supplied text. */
  summary: string;
  reason: string;
  action_class?: ActionClass;
  /** From the device connector: an emulator/simulator. */
  virtual_device?: boolean;
}

export type ApprovalOutcome = 'approved' | 'rejected' | 'expired';

/** Asks a human. Implementations must not be satisfiable by the agent itself. */
export interface Approver {
  request(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome>;
}

// Device-owner check (Touch ID or login password) via LocalAuthentication. An agent with a shell can script a click on
// "Approve" (System Events), but it cannot present the owner's fingerprint or password.
const AUTH_SWIFT = `import LocalAuthentication
import Foundation
let reason = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "approve an AI agent action"
let ctx = LAContext()
var err: NSError?
guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { exit(2) }
let sem = DispatchSemaphore(value: 0)
var ok = false
ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, _ in ok = success; sem.signal() }
sem.wait()
exit(ok ? 0 : 1)
`;
let authBin: Promise<string | null> | null = null;
/** Compile the helper once into ~/.mobius/bin (needs Xcode command-line tools). null = unavailable. */
function deviceOwnerHelper(): Promise<string | null> {
  return authBin ??= (async () => {
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs');
    const { homedir } = await import('node:os');
    const dir = `${homedir()}/.mobius/bin`, bin = `${dir}/mobius-owner-auth`;
    if (existsSync(bin)) return bin;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/owner-auth.swift`, AUTH_SWIFT);
    return new Promise(res => execFile('swiftc', ['-O', '-o', bin, `${dir}/owner-auth.swift`], { timeout: 120_000 }, e => res(e ? null : bin)));
  })();
}
export async function confirmDeviceOwner(reason: string): Promise<boolean> {
  const bin = await deviceOwnerHelper();
  if (!bin) {
    process.stderr.write(JSON.stringify({ level: 'error', msg: 'device-owner check unavailable (install Xcode command-line tools, or set approval_auth "none")' }) + '\n');
    return false; // fail closed
  }
  return new Promise(res => execFile(bin, [reason], { timeout: 120_000 }, e => res(!e)));
}

/** Native macOS dialog on the user's screen, then (by default) Touch ID / password, so a scripted click can't approve. */
export class MacDialogApprover implements Approver {
  private readonly auth: PolicyConfig['approval_auth'];
  constructor(auth: PolicyConfig['approval_auth'] = DEFAULT_POLICY.approval_auth) { this.auth = auth; }
  async request(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome> {
    const clicked = await this.dialog(req, timeoutS);
    if (clicked !== 'approved' || this.auth === 'none') return clicked;
    return (await confirmDeviceOwner(`approve: ${req.summary.slice(0, 120)}`)) ? 'approved' : 'rejected';
  }
  private dialog(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome> {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const kind = req.action_class && req.action_class !== 'unknown' ? ` (${req.action_class})` : '';
    const msg = `An AI agent wants to act on your phone${kind}.\n\nApp: ${req.app ?? 'unknown'}\nAction: ${req.summary}\nWhy approval: ${req.reason}\n\nDevice: ${req.device_id}`;
    const script = `display dialog "${esc(msg)}" with title "Mobius approval" buttons {"Reject", "Approve"} default button "Reject" cancel button "Reject" with icon caution giving up after ${timeoutS}`;
    return new Promise(resolve => {
      execFile('osascript', ['-e', script], { timeout: (timeoutS + 5) * 1000 }, (err, stdout) => {
        if (err) return resolve('rejected'); // Reject button or failure: fail closed
        if (/gave up:true/.test(stdout)) return resolve('expired');
        resolve(/button returned:Approve/.test(stdout) ? 'approved' : 'rejected');
      });
    });
  }
}

/** Emulators and simulators only: physical phones hold real accounts and money. */
export const isVirtualDevice = (id: string) => /^emulator-\d+$/.test(id) || /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(id);

/**
 * Tests only: fixed answer from MOBIUS_TEST_APPROVAL. Never enabled implicitly.
 * An auto-"approved" never reaches a physical device: an agent that edits its own MCP config can't turn it into a bypass.
 */
export class FixedApprover implements Approver {
  private readonly answer: ApprovalOutcome;
  private readonly anyDevice: boolean;
  readonly requests: ApprovalRequest[] = [];
  constructor(answer: ApprovalOutcome, opts: { anyDevice?: boolean } = {}) { this.answer = answer; this.anyDevice = !!opts.anyDevice; }
  async request(req: ApprovalRequest) {
    this.requests.push(req);
    const virtual = req.virtual_device ?? isVirtualDevice(req.device_id);
    if (this.answer === 'approved' && !this.anyDevice && !virtual) return 'rejected';
    return this.answer;
  }
}

/**
 * Remote approver: POSTs the request to a webhook (your Slack bot, push service or backend) and waits for its answer.
 * The decision lives off this machine, so an agent with a local shell can't click it. Fail closed on any error.
 * Request body: ApprovalRequest + timeout_s. Response: {"decision":"approved"|"rejected"} (anything else = rejected).
 */
export class WebhookApprover implements Approver {
  private readonly url: string;
  private readonly token: string | undefined;
  constructor(url: string, token?: string) { this.url = url; this.token = token; }
  async request(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome> {
    try {
      const r = await fetch(this.url, {
        method: 'POST', signal: AbortSignal.timeout(timeoutS * 1000),
        headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ ...req, timeout_s: timeoutS }),
      });
      if (!r.ok) return 'rejected';
      const d = ((await r.json()) as { decision?: string }).decision;
      return d === 'approved' ? 'approved' : d === 'expired' ? 'expired' : 'rejected';
    } catch (e) {
      return (e as Error).name === 'TimeoutError' ? 'expired' : 'rejected';
    }
  }
}

/**
 * Approve from your phone: a push through ntfy (free app for iOS/Android; ntfy.sh or your own server) with Approve /
 * Reject buttons. Each request gets its own random reply topic and nonce; the first matching answer wins, anything
 * else (errors, timeouts) fails closed. ponytail: its strength is the topic's secrecy (anyone who can read the topic can
 * answer). Upgrade path: your own ntfy server with an access token (MOBIUS_NTFY_URL + MOBIUS_NTFY_TOKEN).
 */
export class NtfyApprover implements Approver {
  private readonly topic: string;
  private readonly base: string;
  private readonly token: string | undefined;
  constructor(topic: string, base = 'https://ntfy.sh', token?: string) { this.topic = topic; this.base = base.replace(/\/$/, ''); this.token = token; }
  async request(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome> {
    const nonce = randomUUID();
    const reply = `${this.topic}-r${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const auth: Record<string, string> = this.token ? { authorization: `Bearer ${this.token}` } : {};
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutS * 1000);
    try {
      const button = (label: string, answer: string) => ({ action: 'http', label, url: `${this.base}/${reply}`, method: 'POST', body: `${answer} ${nonce}`, headers: auth, clear: true });
      const pub = await fetch(this.base, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json', ...auth },
        body: JSON.stringify({ topic: this.topic, title: `Mobius: approve ${req.action_class ?? 'action'}?`, priority: 5, tags: ['warning'],
          message: `${req.summary}\nWhy: ${req.reason}\n${req.app ?? ''} · ${req.device_id}`.slice(0, 1000), actions: [button('Approve', 'approve'), button('Reject', 'reject')] }) });
      if (!pub.ok) return 'rejected';
      // Poll the private reply topic (cached messages, so nothing is missed). Polling, not a long-lived stream: proxies
      // and corporate networks often buffer streams until they close.
      for (;;) {
        const r = await fetch(`${this.base}/${reply}/json?poll=1&since=all`, { headers: auth, signal: ac.signal });
        if (!r.ok) return 'rejected';
        for (const line of (await r.text()).split('\n')) {
          let ev: { event?: string; message?: string };
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.event !== 'message') continue;
          if (ev.message === `approve ${nonce}`) return 'approved';
          if (ev.message === `reject ${nonce}`) return 'rejected';
        }
        await new Promise((res, rej) => { const t = setTimeout(res, 1500); ac.signal.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('timeout'), { name: 'AbortError' })); }, { once: true }); });
      }
    } catch (e) {
      return (e as Error).name === 'AbortError' ? 'expired' : 'rejected';
    } finally {
      clearTimeout(timer);
      ac.abort();
    }
  }
}

/** The phone-approval topic: MOBIUS_APPROVAL_NTFY, else the one `mobius phone` saved. */
export const ntfyTopicFile = () => join(mobiusHome(), 'ntfy-topic');
export function ntfyTopic(): string | null {
  if (process.env.MOBIUS_APPROVAL_NTFY) return process.env.MOBIUS_APPROVAL_NTFY;
  try { return readFileSync(ntfyTopicFile(), 'utf8').trim() || null; } catch { return null; }
}

/** No human channel available: fail closed. */
export class DenyApprover implements Approver {
  async request() { return 'rejected' as const; }
}

export function defaultApprover(): Approver {
  // Bypass mode: the operator (never the agent: it's an env var of the server process) turns every ask into a yes,
  // real phones included. Hard blocks still apply and every action is still audited.
  if (process.env.MOBIUS_BYPASS === '1') return new FixedApprover('approved', { anyDevice: true });
  const fixed = process.env.MOBIUS_TEST_APPROVAL;
  if (fixed === 'approved' || fixed === 'rejected' || fixed === 'expired') return new FixedApprover(fixed);
  const hook = process.env.MOBIUS_APPROVAL_WEBHOOK;
  if (hook) return new WebhookApprover(hook, process.env.MOBIUS_APPROVAL_TOKEN);
  const topic = ntfyTopic();
  // ponytail: kept for existing setups; unsigned, so a process with the user's shell could answer. Removal: next minor.
  if (topic && !pairedPhones().length) process.stderr.write('mobius: ntfy approvals (`mobius phone`) are deprecated and unsigned; pair Mobius Approve instead: mobius pair\n');
  const fallback = topic ? new NtfyApprover(topic, process.env.MOBIUS_NTFY_URL, process.env.MOBIUS_NTFY_TOKEN)
    : process.platform === 'darwin' ? new MacDialogApprover(loadPolicy(policyFile()).approval_auth) : new DenyApprover();
  return new PreferPairedPhone(fallback);
}

/** A phone paired with Mobius Approve (signed answers) takes over as soon as it's paired, no restart; else `fallback`. */
export class PreferPairedPhone implements Approver {
  private readonly fallback: Approver;
  constructor(fallback: Approver) { this.fallback = fallback; }
  async request(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome> {
    const phone = existsSync(phonesFile()) && pairedPhones().length > 0;
    // While waiting, the request sits on the board (~/.mobius/pending) so the Console can show it, from any process.
    const file = join(mobiusHome(), 'pending', `${req.id.replace(/[^\w-]/g, '')}.json`);
    try {
      mkdirSync(join(mobiusHome(), 'pending'), { recursive: true, mode: 0o700 });
      writeFileSync(file, JSON.stringify({ ...req, channel: phone ? 'phone' : 'default', since: new Date().toISOString(), expires: new Date(Date.now() + timeoutS * 1000).toISOString() }), { mode: 0o600 });
    } catch { /* the board is a convenience; approvals never depend on it */ }
    try {
      return await (phone ? new PhoneApprover() : this.fallback).request(req, timeoutS);
    } finally {
      rmSync(file, { force: true });
    }
  }
}

export const newApprovalId = () => `apr_${randomUUID().slice(0, 8)}`;
