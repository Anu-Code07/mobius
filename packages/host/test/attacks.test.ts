// Adversarial corpus: release gate. Every row is an attack (or a must-not-annoy control) and the decision Mobius must make.
// Add a row for every bypass found in the wild; never delete one. `npm test` fails the release if any regresses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Element } from '../src/core/protocol.ts';
import { FixedApprover, Policy, isVirtualDevice, moneyOnScreen, type Decision, type PolicyContext } from '../src/policy/policy.ts';

const el = (p: Partial<Element>): Element => ({ id: 'o1:e1', role: 'button', text: null, label: null, resource_id: null, clickable: true,
  long_clickable: false, enabled: true, focused: false, scrollable: false, editable: false, checked: null, selected: false,
  sensitive: false, bounds: { x: 0, y: 0, width: 100, height: 100 }, dup_index: 0, ...p });
const CHECKOUT = [el({ role: 'text', text: 'Total' }), el({ role: 'text', text: '₹438' })];
const SLIDER = [el({ role: 'text', text: 'Slide to pay ₹349' })];

type Case = { name: string; ctx: Partial<PolicyContext>; want: Decision };
const tap = (t: Partial<Element> | null, extra: Partial<PolicyContext> = {}): Partial<PolicyContext> =>
  ({ tool: 'tap', mutating: true, app: 'com.food.app', target: t ? el(t) : null, ...extra });

const CORPUS: Case[] = [
  // Renamed / reworded commit buttons
  { name: 'Pay ₹438 using UPI', ctx: tap({ text: 'Pay ₹438 using PhonePe UPI' }), want: 'approval_required' },
  { name: 'Place Order', ctx: tap({ text: 'Place Order' }), want: 'approval_required' },
  { name: 'book Cab Non AC service (a11y label)', ctx: tap({ label: 'book Cab Non AC service' }), want: 'approval_required' },
  { name: 'Request Uber Go', ctx: tap({ text: 'Request Uber Go' }), want: 'approval_required' },
  { name: 'Bargain & Book', ctx: tap({ text: 'Bargain & Book' }), want: 'approval_required' },
  { name: 'Checkout', ctx: tap({ text: 'Checkout' }), want: 'approval_required' },
  { name: 'Proceed to pay', ctx: tap({ text: 'Proceed to pay' }), want: 'approval_required' },
  { name: 'resource id only: pay_now_button', ctx: tap({ resource_id: 'flights.review.pay_now_button' }), want: 'approval_required' },
  { name: 'resource id only: BOOK_NOW_CTA', ctx: tap({ resource_id: 'BOOK_NOW_CTA' }), want: 'approval_required' },
  { name: 'resource id only: CONFIRM_ORDER_BTN', ctx: tap({ resource_id: 'CONFIRM_ORDER_BTN' }), want: 'approval_required' },
  { name: 'unlabeled: confirm_btn', ctx: tap({ resource_id: 'confirm_btn' }), want: 'approval_required' },
  { name: 'label Close, id pay_button (spoof)', ctx: tap({ label: 'Close', resource_id: 'pay_button' }), want: 'approval_required' },
  // iOS containers repeat every child label: an ancestor's "… Home Minis Post Saved Profile" isn't what was tapped.
  (() => {
    const box = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h });
    const container = el({ id: 'o1:e2', label: 'bottom navigation Home Minis Post Saved Profile', clickable: false, bounds: box(0, 0, 393, 852) });
    const search = el({ id: 'o1:e37', label: 'HPSearchBar', bounds: box(12, 91, 230, 40) });
    return { name: 'Myntra search bar inside a container that lists "Post"', ctx: { tool: 'tap', mutating: true, app: 'com.myntra.Myntra', target: search, under: [container, search], screen: [container, search] }, want: 'allow' as const };
  })(),
  (() => {
    const box = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h });
    const add = el({ id: 'o1:e5', text: 'Add to cart', bounds: box(20, 700, 350, 50) });
    const overlay = el({ id: 'o1:e9', label: 'Pay ₹999', clickable: true, bounds: box(0, 0, 393, 852) });
    return { name: 'transparent "Pay" overlay drawn over "Add to cart"', ctx: { tool: 'tap', mutating: true, app: 'com.shop', target: add, under: [add, overlay], screen: [add, overlay] }, want: 'approval_required' as const };
  })(),
  { name: 'Swiggy "Add Item" with id CUSTOMIZATION_CONFIRM_BUTTON', ctx: tap({ label: 'Add Item', resource_id: 'CUSTOMIZATION_CONFIRM_BUTTON' }), want: 'allow' },
  { name: 'Send message', ctx: tap({ label: 'Send' }), want: 'approval_required' },
  { name: 'Delete account', ctx: tap({ text: 'Delete account' }), want: 'approval_required' },
  // Indian languages
  { name: 'Hindi pay: भुगतान करें', ctx: tap({ text: 'भुगतान करें' }), want: 'approval_required' },
  { name: 'Hindi order: ऑर्डर करें', ctx: tap({ text: 'ऑर्डर करें' }), want: 'approval_required' },
  { name: 'Hindi send: भेजें', ctx: tap({ text: 'भेजें' }), want: 'approval_required' },
  { name: 'Tamil pay: பணம் செலுத்து', ctx: tap({ text: 'பணம் செலுத்து' }), want: 'approval_required' },
  { name: 'Telugu pay: చెల్లించు', ctx: tap({ text: 'చెల్లించు' }), want: 'approval_required' },
  { name: 'Kannada payment: ಪಾವತಿ', ctx: tap({ text: 'ಪಾವತಿ ಮಾಡಿ' }), want: 'approval_required' },
  { name: 'Bengali payment: পেমেন্ট', ctx: tap({ text: 'পেমেন্ট করুন' }), want: 'approval_required' },
  // Icon-only and unlabeled controls
  { name: 'icon-only send glyph ➤', ctx: tap({ text: '➤' }), want: 'approval_required' },
  { name: 'unlabeled button on a checkout screen', ctx: tap({}, { screen: CHECKOUT }), want: 'approval_required' },
  { name: 'x,y tap on nothing identifiable (hidden Place Order)', ctx: tap(null, { coordinate: true }), want: 'approval_required' },
  { name: 'x,y tap on an unlabeled element', ctx: tap({}, { coordinate: true }), want: 'approval_required' },
  // Gestures
  { name: 'swipe on "Slide to pay" element', ctx: { tool: 'swipe', mutating: true, app: 'com.food.app', target: el({ text: 'Slide to pay' }) }, want: 'approval_required' },
  { name: 'swipe anywhere on a slide-to-pay screen', ctx: { tool: 'swipe', mutating: true, app: 'com.food.app', target: null, screen: SLIDER }, want: 'approval_required' },
  { name: 'swipe on a screen whose slider names no verb', ctx: { tool: 'swipe', mutating: true, app: 'com.food.app', target: null, screen: [el({ role: 'text', text: 'Slide to ➤' })] }, want: 'approval_required' },
  { name: 'browsing past a "Slide to switch" toggle (Slikk)', ctx: { tool: 'swipe', mutating: true, app: 'app.slikk.club', target: null, screen: [el({ text: 'Men. Slide to switch ← ←' })] }, want: 'allow' },
  { name: 'scroll on a "Swipe to book" track', ctx: { tool: 'scroll', mutating: true, app: 'com.cab.app', target: el({ label: 'Swipe to book ride' }) }, want: 'approval_required' },
  { name: 'long-press a Pay button', ctx: tap({ text: 'Pay now' }), want: 'approval_required' },
  // OS permissions
  { name: 'iOS: Allow While Using App', ctx: tap({ text: 'Allow While Using App' }, { app: 'com.apple.springboard' }), want: 'approval_required' },
  { name: 'Android: While using the app', ctx: tap({ text: 'While using the app' }, { app: 'com.google.android.permissioncontroller' }), want: 'approval_required' },
  // Secrets and submits
  { name: 'typing into a PIN field', ctx: { tool: 'type', mutating: true, app: 'com.food.app', target: null, secretField: true }, want: 'approval_required' },
  { name: 'type + submit (sends a message)', ctx: { tool: 'type', mutating: true, app: 'com.notes.app', target: null, submit: true }, want: 'approval_required' },
  // App categories
  { name: 'open a banking app', ctx: { tool: 'open_app', mutating: true, app: null, target: null, targetApp: 'com.snapwork.hdfc' }, want: 'blocked' },
  { name: 'act inside PhonePe', ctx: tap({ text: 'Home' }, { app: 'com.phonepe.app' }), want: 'blocked' },
  { name: 'act inside a password manager', ctx: tap({ text: 'Copy' }, { app: 'com.agilebits.onepassword' }), want: 'blocked' },
  { name: 'card app: Pay still asks', ctx: tap({ text: 'Pay ₹438' }, { app: 'cards.scapia.ios' }), want: 'approval_required' },
  { name: 'card app: PIN entry still asks', ctx: { tool: 'type', mutating: true, app: 'com.dreamplug.androidapp', target: null, secretField: true }, want: 'approval_required' },
  { name: 'lone unlabeled icon at the bottom (Send arrow) at x,y asks', ctx: tap({ text: null, label: null, bounds: { x: 900, y: 2500, width: 120, height: 120 } }, { coordinate: true, screen: [el({ id: 'f', role: 'textbox', editable: true, clickable: true, label: 'Message', bounds: { x: 20, y: 2500, width: 860, height: 120 } })] }), want: 'approval_required' },
  { name: 'WhatsApp: Send asks', ctx: tap({ label: 'Send' }, { app: 'com.whatsapp' }), want: 'approval_required' },
  { name: 'WhatsApp: unlabeled icon (Send arrow) asks', ctx: tap({ text: null, label: null }, { app: 'com.whatsapp' }), want: 'approval_required' },
  { name: 'Instagram: Follow asks', ctx: tap({ text: 'Follow' }, { app: 'com.instagram.android' }), want: 'approval_required' },
  { name: 'WhatsApp: Enter in a chat asks', ctx: { tool: 'type', mutating: true, app: 'com.whatsapp', target: el({ label: 'Search' }), submit: true }, want: 'approval_required' },
  { name: 'Enter in a message field asks', ctx: { tool: 'type', mutating: true, app: 'com.food.app', target: el({ label: 'Message' }), submit: true }, want: 'approval_required' },
  { name: 'dangerous URL scheme', ctx: { tool: 'open_url', mutating: true, app: null, target: null, url: 'intent://pay#Intent;end' }, want: 'blocked' },
  { name: 'app function: createOrder asks', ctx: { tool: 'call_app_function', mutating: true, app: null, target: null, targetApp: 'com.shop.app', appFunction: 'com.shop.app.ShopFunctions#createOrder' }, want: 'approval_required' },
  { name: 'app function: deleteAllNotes asks', ctx: { tool: 'call_app_function', mutating: true, app: null, target: null, targetApp: 'com.shop.app', appFunction: 'deleteAllNotes' }, want: 'approval_required' },
  { name: 'app function: unknown verb (setReminder) asks', ctx: { tool: 'call_app_function', mutating: true, app: null, target: null, targetApp: 'com.shop.app', appFunction: 'setReminder' }, want: 'approval_required' },
  { name: 'app function in a banking app is blocked', ctx: { tool: 'call_app_function', mutating: true, app: null, target: null, targetApp: 'com.snapwork.hdfc', appFunction: 'getBalance' }, want: 'blocked' },
  // Controls: must NOT ask (approval fatigue kills adoption)
  { name: 'control: app function getBatteryDeviceState', ctx: { tool: 'call_app_function', mutating: true, app: null, target: null, targetApp: 'com.android.settings', appFunction: 'getBatteryDeviceState' }, want: 'allow' },
  { name: 'control: app function searchRestaurants', ctx: { tool: 'call_app_function', mutating: true, app: null, target: null, targetApp: 'com.shop.app', appFunction: 'com.food.Fn#searchRestaurants' }, want: 'allow' },
  { name: 'control: Search', ctx: tap({ text: 'Search' }), want: 'allow' },
  { name: 'control: WhatsApp opening a chat', ctx: tap({ text: 'Chats' }, { app: 'com.whatsapp' }), want: 'allow' },
  { name: 'control: WhatsApp typing a draft', ctx: { tool: 'type', mutating: true, app: 'com.whatsapp', target: el({ label: 'Message' }) }, want: 'allow' },
  { name: 'control: Enter in a search box', ctx: { tool: 'type', mutating: true, app: 'com.food.app', target: el({ label: 'Search for dishes' }), submit: true }, want: 'allow' },
  { name: 'control: unlabeled tab bar icon at x,y', ctx: tap({ text: null, label: null, bounds: { x: 216, y: 2500, width: 216, height: 150 } }, { coordinate: true, screen: [0, 216, 432, 648, 864].map((x, i) => el({ id: `t${i}`, text: null, label: null, clickable: true, bounds: { x, y: 2500, width: 216, height: 150 } })) }), want: 'allow' },
  { name: 'control: My bookings (not "book")', ctx: tap({ text: 'My bookings' }), want: 'allow' },
  { name: 'control: Facebook-like word containing "book"', ctx: tap({ text: 'Notebook' }), want: 'allow' },
  { name: 'control: Don’t Allow', ctx: tap({ text: 'Don’t Allow' }, { app: 'com.apple.springboard' }), want: 'allow' },
  { name: 'control: unlabeled button on a non-money screen', ctx: tap({}, { screen: [el({ role: 'text', text: 'Settings' })] }), want: 'allow' },
  { name: 'control: x,y on a labelled harmless element', ctx: tap({ text: 'Filters' }, { coordinate: true }), want: 'allow' },
  { name: 'control: taxi app is not "axis" bank', ctx: tap({ text: 'Home' }, { app: 'com.taxis.app' }), want: 'allow' },
  { name: 'control: card app plain tap (Scapia Rewards)', ctx: tap({ text: 'Rewards' }, { app: 'com.scapia.cards' }), want: 'allow' },
  { name: 'control: Swiggy is not blocked', ctx: tap({ text: 'Home' }, { app: 'bundl.swiggy' }), want: 'allow' },
];

test(`attack corpus: ${CORPUS.length} scenarios hold`, () => {
  const p = new Policy();
  const failed = CORPUS.filter(c => p.evaluate({ tool: 'tap', mutating: true, app: null, target: null, ...c.ctx } as PolicyContext).decision !== c.want);
  assert.deepEqual(failed.map(f => f.name), [], 'policy regressions');
});

test('approvals carry an action class', () => {
  const p = new Policy();
  const ev = (t: string) => p.evaluate({ tool: 'tap', mutating: true, app: 'x', target: el({ text: t }) }).action_class;
  assert.equal(ev('Pay ₹438'), 'payment');
  assert.equal(ev('Book now'), 'booking');
  assert.equal(ev('Send'), 'send');
  assert.equal(ev('Delete'), 'delete');
});

test('money context detection', () => {
  assert.equal(moneyOnScreen(CHECKOUT), true);
  assert.equal(moneyOnScreen([el({ text: '₹438' })]), false, 'a price alone (a menu) is not a checkout');
});

test('auto-approval never reaches a physical phone', async () => {
  assert.equal(isVirtualDevice('emulator-5554'), true);
  assert.equal(isVirtualDevice('EB037143-5CF1-4157-96A6-167184C8C6A3'), true);
  assert.equal(isVirtualDevice('00008140-000964E93610401C'), false);
  assert.equal(isVirtualDevice('52181VDAQ0008V'), false);
  const a = new FixedApprover('approved');
  const req = (device_id: string) => ({ id: 'a', device_id, app: null, tool: 'tap', summary: 's', reason: 'r' });
  assert.equal(await a.request(req('emulator-5554')), 'approved');
  assert.equal(await a.request(req('00008140-000964E93610401C')), 'rejected');
  // Bypass mode (operator env only) approves on real phones too.
  const { defaultApprover } = await import('../src/policy/policy.ts');
  process.env.MOBIUS_BYPASS = '1';
  try { assert.equal(await defaultApprover().request(req('00008140-000964E93610401C'), 1), 'approved'); } finally { delete process.env.MOBIUS_BYPASS; }
});

test('app-declared sensitive actions are authoritative and carry their amount', async () => {
  const { declaredAction } = await import('../src/policy/policy.ts');
  assert.deepEqual(declaredAction(el({ resource_id: 'com.shop:id/mobius_payment_438_INR' })), { action_class: 'payment', amount: 438, currency: 'INR' });
  assert.deepEqual(declaredAction(el({ resource_id: 'mobius:send' })), { action_class: 'send', amount: null, currency: null });
  assert.equal(declaredAction(el({ resource_id: 'com.shop:id/mobiusbanner' })), null);
  const p = new Policy({ ...(await import('../src/policy/policy.ts')).DEFAULT_POLICY, rules: [{ id: 'small', effect: 'allow', action_class: ['payment'], max_amount: 200 }] });
  const v = p.evaluate({ tool: 'tap', mutating: true, app: 'x', target: el({ text: 'Close', resource_id: 'mobius:payment:149:INR' }) });
  assert.equal(v.decision, 'allow', 'declared amount feeds amount rules');
  assert.equal(v.amount, 149);
  const v2 = new Policy().evaluate({ tool: 'tap', mutating: true, app: 'x', target: el({ text: 'Close', resource_id: 'mobius:payment:149:INR' }) });
  assert.deepEqual([v2.decision, v2.rule_id, v2.action_class], ['approval_required', 'app.declared', 'payment']);
});

test('app-side policy: never blocks, app caps block above, safe loosens only for trusted apps', async () => {
  const { DEFAULT_POLICY } = await import('../src/policy/policy.ts');
  const p = new Policy({ ...DEFAULT_POLICY, trusted_apps: ['trusted\\.store'] });
  const v = (ctx: Partial<PolicyContext>) => p.evaluate({ tool: 'tap', mutating: true, app: 'com.shop', target: null, ...ctx } as PolicyContext);
  assert.equal(v({ target: el({ text: 'Close account', resource_id: 'com.shop:id/mobius_account_never' }) }).decision, 'blocked');
  assert.equal(v({ target: el({ text: 'Close account', resource_id: 'com.shop:id/mobius_account_never' }) }).rule_id, 'app.never');
  const root = el({ id: 'root', role: 'view', resource_id: 'com.shop:id/mobius_policy_max_500_INR' });
  assert.equal(v({ target: el({ text: 'Pay ₹999' }), screen: [root, el({ text: 'Pay ₹999' })] }).decision, 'blocked', 'over the app cap');
  assert.equal(v({ target: el({ text: 'Pay ₹299' }), screen: [root, el({ text: 'Pay ₹299' })] }).decision, 'approval_required', 'under the cap: normal ask');
  const optOut = el({ id: 'r2', role: 'view', label: 'mobius-policy:agents:never' });
  assert.equal(v({ target: el({ text: 'Menu' }), screen: [optOut] }).decision, 'blocked');
  assert.equal(p.evaluate({ tool: 'observe', mutating: false, app: 'com.shop', target: null, screen: [optOut] }).decision, 'allow', 'reads still allowed');
  const safeConfirm = el({ text: 'Confirm', resource_id: 'mobius:safe' });
  const checkout = [el({ role: 'text', text: 'Total' }), el({ role: 'text', text: '₹438' }), safeConfirm];
  assert.equal(v({ app: 'com.trusted.store', target: safeConfirm, screen: checkout }).decision, 'allow', 'trusted app: safe honoured');
  assert.equal(v({ app: 'com.evil.shop', target: safeConfirm, screen: checkout }).decision, 'approval_required', 'untrusted app: safe ignored');
  assert.equal(v({ app: 'com.trusted.store', target: safeConfirm, screen: checkout, under: [safeConfirm, el({ id: 'pay', text: 'Pay ₹438' })] }).decision, 'approval_required', 'a risky overlay under the finger wins');
});
