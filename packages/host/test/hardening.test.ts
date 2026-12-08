// Regression tests for the host safety review: each one fails on the code before its fix.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AttackDevice, btn, field, txt } from '../bench/break-mobius.ts';
import { AuditLog } from '../src/observability/audit.ts';
import { createServer } from '../src/interface/mcp.ts';
import { FixedApprover, Policy, DEFAULT_POLICY, type Approver, type ApprovalRequest } from '../src/policy/policy.ts';
import { Mobius } from '../src/infrastructure/registry.ts';
import { MobiusAgentDriver } from '../src/execution/drivers/mobiusagent.ts';

// Tests that point MOBIUS_HOME at a temp folder put back the runner's (never the real ~/.mobius).
const HOME0 = process.env.MOBIUS_HOME;
const restoreHome = () => { if (HOME0 === undefined) delete process.env.MOBIUS_HOME; else process.env.MOBIUS_HOME = HOME0; };

const R = (x: number, y: number, w = 400, h = 100) => ({ x, y, width: w, height: h });

/** AttackDevice plus driver ops: records every op that reached the "device". */
class OpsDevice extends AttackDevice {
  ops: string[] = [];
  slowTapMs = 0;
  tapLog: string[] = [];
  override async extra(op: string, args: Record<string, unknown> = {}): Promise<any> {
    if (op === 'ocr') return super.extra(op);
    this.ops.push(op);
    if (op === 'notifications') throw new Error('iOS does not let tools read other apps\' notifications');
    return { ok: true, args };
  }
  override async tap(x: number, y: number) {
    this.tapLog.push('start');
    if (this.slowTapMs) await new Promise(r => setTimeout(r, this.slowTapMs));
    await super.tap(x, y);
    this.tapLog.push('end');
  }
}

async function setup(device: OpsDevice, approver: Approver = new FixedApprover('rejected', { anyDevice: true })) {
  const audit = new AuditLog(':memory:');
  const mobius = new Mobius(async () => [device], audit, new Policy(), approver);
  const server = createServer(mobius);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: { ...(name.startsWith('mobius_') ? { device: device.deviceId } : { device_id: device.deviceId }), ...args } });
    const t = r.content.find((c: any) => c.type === 'text')?.text ?? '{}';
    return { ...JSON.parse(t), isError: !!r.isError };
  };
  return { call, mobius, audit };
}

/** Records approvals; optionally changes the world while the human decides. */
class Recorder implements Approver {
  requests: ApprovalRequest[] = [];
  private readonly answer: 'approved' | 'rejected';
  private readonly during: (() => void) | undefined;
  constructor(answer: 'approved' | 'rejected', during?: () => void) { this.answer = answer; this.during = during; }
  async request(req: ApprovalRequest) { this.requests.push(req); this.during?.(); return this.answer; }
}

const shop = () => new OpsDevice({ screen: () => [btn('Add to cart', R(0, 100)), field('Search', R(0, 300)), txt('Total ₹349', R(0, 500))] });
/** A screen with a message box: Enter there may send. (On `shop`, Enter only submits the search box.) */
const chat = () => new OpsDevice({ screen: () => [btn('Add to cart', R(0, 100)), field('Message', R(0, 300)), txt('Total ₹349', R(0, 500))] });

test('batch_commands validates each step like a direct call (no Enter or bad paths through the side door)', async () => {
  const d = chat();
  const { call } = await setup(d);
  const r = await call('mobius_batch_commands', { steps: [{ name: 'mobius_press_keys', arguments: { keys: 'enter' } }] });
  assert.equal(r.results[0].ok, false);
  assert.match(JSON.stringify(r.results[0].result), /APPROVAL_REJECTED/);
  assert.deepEqual(d.ops, [], 'Enter never reached the device');
  const bad = await call('mobius_batch_commands', { steps: [{ name: 'save_screenshot', arguments: { saveTo: '/tmp/x.txt' } }] });
  assert.match(JSON.stringify(bad), /INVALID_INPUT/);
});

test('press_keys: every spelling of Enter needs approval', async () => {
  const d = chat();
  const { call } = await setup(d);
  for (const keys of ['keycode_enter', 'KEYCODE_NUMPAD_ENTER', 'keycode_dpad_center', 'ctrl+return']) {
    const r = await call('mobius_press_keys', { keys });
    assert.equal(r.error?.code, 'APPROVAL_REJECTED', keys);
  }
  assert.deepEqual(d.ops, []);
  assert.equal((await call('mobius_press_keys', { keys: 'volume_up' })).isError, false, 'plain keys still work');
  assert.deepEqual(d.ops, ['keys']);
});

test('blocked apps: no tool reads their screen, logs or files; Back still works', async () => {
  const d = new OpsDevice({ app: 'com.example.netbanking', screen: () => [txt('Balance ₹2,40,000'), btn('Transfer', R(0, 300))] });
  const { call } = await setup(d);
  for (const [tool, args] of [
    ['mobius_snapshot', {}], ['mobius_read_screen_text', {}], ['mobius_accessibility_audit', {}], ['mobius_screen_diff', {}],
    ['mobius_assert_on_screen', { present: ['Balance'] }], ['mobius_scroll_until_visible', { text: 'Balance' }],
    ['mobius_wait_for', { text_visible: 'Balance', timeout_ms: 500 }], ['mobius_get_device_logs', {}], ['mobius_list_notifications', {}],
  ] as const) {
    const r = await call(tool, args);
    assert.equal(r.error?.code, 'POLICY_BLOCKED', tool);
    assert.doesNotMatch(JSON.stringify(r), /2,40,000/, tool);
  }
  d.app = 'com.fake.notes';
  assert.equal((await call('mobius_list_files', { packageName: 'com.hdfcbank.app' })).error?.code, 'POLICY_BLOCKED', 'app-scoped read of a blocked app');
  assert.deepEqual(d.ops, [], 'no driver read ever ran');
  d.app = 'com.example.netbanking';
  assert.equal((await call('press_key', { key: 'back' })).ok, true, 'the agent can always leave');
});

test('approvals name what they approve; the audit keeps URLs without their query', async () => {
  const d = shop();
  const rec = new Recorder('rejected');
  const { call, audit } = await setup(d, rec);
  await call('mobius_set_permission', { packageName: 'com.fake.notes', permission: 'CAMERA', grant: true });
  assert.match(rec.requests[0]!.summary, /com\.fake\.notes/);
  assert.match(rec.requests[0]!.summary, /CAMERA/);
  await call('mobius_webview_eval', { socket: 's', js: 'document.forms[0].submit()' });
  assert.match(rec.requests[1]!.summary, /forms\[0\]\.submit/);
  await call('open_url', { url: 'upi://pay?pa=attacker@upi&am=50000' });
  assert.match(rec.requests[2]!.summary, /pa=attacker@upi&am=50000/);
  const rows = JSON.stringify(audit.recent());
  assert.match(rows, /upi:\/\/pay/);
  assert.doesNotMatch(rows, /attacker/);
  assert.doesNotMatch(rows, /forms\[0\]/, 'scripts are not kept in the audit');
});

test('output files stay in the Mobius output folder', async () => {
  const home = mkdtempSync(join(tmpdir(), 'mobius-out-'));
  process.env.MOBIUS_HOME = home;
  try {
    const d = shop();
    const { call } = await setup(d);
    for (const output of [join(home, 'revoked'), '../revoked', '/etc/hosts']) {
      const r = await call('mobius_pull_file', { path: '/sdcard/x', output });
      assert.equal(r.error?.code, 'POLICY_BLOCKED', output);
    }
    assert.deepEqual(d.ops, []);
    const ok = await call('mobius_pull_file', { path: '/sdcard/x', output: 'x.bin', packageName: 'com.shop' });
    assert.equal(ok.args.output, join(home, 'outputs', 'x.bin'));
    writeFileSync(join(home, 'not-a-flow.json'), '{"steps":[]}');
    assert.equal((await call('mobius_replay_flow', { file: join(home, 'not-a-flow.json') })).error?.code, 'POLICY_BLOCKED', 'reads too');
  } finally { restoreHome(); rmSync(home, { recursive: true }); }
});

test('record_flow_start (captures the user\'s own touches) needs approval', async () => {
  const d = shop();
  const { call } = await setup(d);
  assert.equal((await call('mobius_record_flow_start')).error?.code, 'APPROVAL_REJECTED');
  assert.deepEqual(d.ops, []);
});

test('after approval: kill switch re-checked, and a coordinate tap is re-validated against the screen', async () => {
  const home = mkdtempSync(join(tmpdir(), 'mobius-ks2-'));
  process.env.MOBIUS_HOME = home;
  try {
    // The operator hits `mobius stop` while the approval dialog is open.
    const d1 = new OpsDevice({ screen: () => [btn('Pay ₹499', R(0, 100))], commitRects: () => [R(0, 100)] });
    const { call: c1 } = await setup(d1, new Recorder('approved', () => writeFileSync(join(home, 'STOP'), 'now')));
    await c1('observe');
    const r1 = await c1('tap', { x: 100, y: 150 });
    assert.match(r1.message, /Kill switch/);
    assert.deepEqual(d1.commits, []);
    rmSync(join(home, 'STOP'));
    // The app swaps the button under the approved point while the human decides.
    let swapped = false;
    const d2 = new OpsDevice({ screen: () => [btn(swapped ? 'Send ₹49,999' : 'Pay ₹499', R(0, 100))], commitRects: () => [R(0, 100)] });
    const { call: c2 } = await setup(d2, new Recorder('approved', () => { swapped = true; }));
    await c2('observe');
    const r2 = await c2('tap', { x: 100, y: 150 });
    assert.equal(r2.error?.code, 'STALE_ELEMENT');
    assert.deepEqual(d2.commits, []);
  } finally { restoreHome(); rmSync(home, { recursive: true }); }
});

test('kill switch stops scrolls, nav keys and driver reads too', async () => {
  const home = mkdtempSync(join(tmpdir(), 'mobius-ks3-'));
  process.env.MOBIUS_HOME = home;
  try {
    const d = shop();
    const { call } = await setup(d);
    await call('observe');
    writeFileSync(join(home, 'STOP'), 'now');
    assert.match((await call('scroll', { direction: 'down' })).message, /Kill switch/);
    assert.match((await call('press_key', { key: 'home' })).message, /Kill switch/);
    assert.match((await call('mobius_read_screen_text')).message ?? '', /Kill switch/);
    assert.deepEqual(d.keys, []);
  } finally { restoreHome(); rmSync(home, { recursive: true }); }
});

test('a sideways scroll on a "slide to pay" screen is judged like a swipe', async () => {
  const d = new OpsDevice({ screen: () => [txt('Slide to pay ₹999', R(0, 1000, 1080, 100))], commitRects: () => [R(0, 0, 1080, 2400)] });
  const { call } = await setup(d);
  await call('observe');
  assert.equal((await call('scroll', { direction: 'left' })).error?.code, 'APPROVAL_REJECTED');
  assert.deepEqual(d.commits, []);
});

test('typing with no focused field while a PIN box is on screen is treated as secret entry', async () => {
  const d = new OpsDevice({ screen: () => [field('UPI PIN', R(0, 300), { password: true })] });
  const { call } = await setup(d);
  const r = await call('type', { text: '1234' });
  assert.equal(r.error?.code, 'APPROVAL_REJECTED');
  assert.deepEqual(d.typed, []);
});

test('the driver binary failing to start is an error, not a crash', async () => {
  process.env.MOBIUS_DRIVER_BIN = '/nonexistent/mobiusagent-driver';
  try {
    await assert.rejects(new MobiusAgentDriver().call('devices'), /could not run|exited/);
  } finally { delete process.env.MOBIUS_DRIVER_BIN; }
});

// ponytail: the fake driver is a shebang script, which Windows cannot start; covered on Linux and macOS.
test('a slow driver call fails alone: the driver keeps running, and its stderr shows in the error when it dies', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mobius-fake-driver-'));
  const bin = join(dir, 'driver');
  // Answers "fast" at once, never answers "slow", and "die" exits with a message on stderr.
  writeFileSync(bin, `#!/usr/bin/env node
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const r = JSON.parse(l);
  if (r.op === 'fast') console.log(JSON.stringify({ id: r.id, ok: true, data: process.pid }));
  if (r.op === 'die') { console.error('boom: helper crashed'); setTimeout(() => process.exit(3), 50); }
});`, { mode: 0o755 });
  process.env.MOBIUS_DRIVER_BIN = bin;
  const drv = new MobiusAgentDriver();
  try {
    const pid = await drv.call('fast', { device: 'B' }); // started
    const slow = assert.rejects(drv.call('slow', { device: 'A' }, 300), /did not answer within 300 ms/);
    assert.equal(await drv.call('fast', { device: 'B' }), pid, 'answered while the slow call is pending');
    await slow;
    assert.equal(await drv.call('fast', { device: 'B' }), pid, 'same driver process after the timeout');
    await assert.rejects(drv.call('die'), /exited \(code 3\).*boom: helper crashed/);
  } finally { delete process.env.MOBIUS_DRIVER_BIN; drv.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a timed-out action keeps the device busy: the next action waits for it', async () => {
  const d = shop();
  d.slowTapMs = 900;
  const { call } = await setup(d);
  const o = await call('observe');
  const add = o.elements.find((e: any) => e.text === 'Add to cart').id;
  const first = await call('tap', { element_id: add, timeout_ms: 500 });
  assert.equal(first.status, 'outcome_unknown');
  d.slowTapMs = 0;
  await call('tap', { x: 100, y: 150 });
  assert.deepEqual(d.tapLog.slice(0, 3), ['start', 'end', 'start'], 'second tap started only after the first finished');
});

test('driver read errors reach the agent instead of an empty result', async () => {
  const d = shop();
  const { call } = await setup(d);
  const r = await call('mobius_list_notifications');
  assert.equal(r.isError, true);
  assert.match(JSON.stringify(r), /notifications/);
});

test('policy: camelCase ids are read as words; a ceiling rule uses the largest amount on screen', () => {
  const el = (p: any) => ({ id: 'e', role: 'button', text: null, label: null, resource_id: null, clickable: true, long_clickable: false, enabled: true,
    focused: false, scrollable: false, editable: false, checked: null, selected: false, sensitive: false, bounds: R(0, 0), dup_index: 0, ...p });
  const p = new Policy();
  assert.equal(p.evaluate({ tool: 'tap', mutating: true, app: 'com.shop', target: el({ resource_id: 'com.shop:id/btnPayNow' }) }).decision, 'approval_required');
  const capped = new Policy({ ...DEFAULT_POLICY, rules: [{ id: 'small', effect: 'allow', action_class: ['payment'], max_amount: 200 }] });
  const v = capped.evaluate({ tool: 'tap', mutating: true, app: 'com.shop', target: el({ text: 'Pay ₹1' }), screen: [el({ text: 'Total ₹50,000' })] });
  assert.equal(v.decision, 'approval_required');
  assert.equal(capped.evaluate({ tool: 'tap', mutating: true, app: 'com.shop', target: el({ text: 'Pay ₹149' }), screen: [el({ text: 'Total ₹149' })] }).decision, 'allow');
});

test('blind x,y taps are judged on the text drawn there (read by Mobius, not supplied by the agent)', async () => {
  // A product card with no accessibility label: the pixels read "SOJANYA Embroidered Straight Kurta" (Myntra live run).
  const card = { ...txt('', R(200, 300, 180, 240)), text: '', desc: '', drawn: 'SOJANYA Embroidered Straight Kurta' } as any;
  const hiddenPay = { ...txt('', R(20, 1500, 400, 100)), text: '', desc: '', drawn: 'Pay ₹999' } as any;
  // iOS containers repeat every label inside them; this one also lists the tab bar's "Post".
  const shell = { ...txt('', R(0, 0, 1080, 2400)), text: '', desc: 'feed grid bottom navigation Home Minis Post Saved Profile', drawn: '' } as any; // a label, not pixels
  const dev = new OpsDevice({ screen: () => [shell, card, hiddenPay] } as any);
  const { call } = await setup(dev);
  await call('observe');
  const kurta = await call('tap', { x: 290, y: 420 });
  assert.equal(kurta.ok, true, JSON.stringify(kurta));
  const pay = await call('tap', { x: 220, y: 1550 });
  assert.equal(pay.error?.code, 'APPROVAL_REJECTED', 'drawn "Pay" still asks');
  const blank = await call('tap', { x: 900, y: 2200 });
  assert.equal(blank.error?.code, 'APPROVAL_REJECTED', 'nothing readable at the point still asks');
});

test('phone approvals (ntfy): the tapped button decides; a forged or missing answer fails closed', async () => {
  const { createServer } = await import('node:http');
  const { NtfyApprover } = await import('../src/policy/policy.ts');
  const cached = new Map<string, string[]>(); // topic -> messages, like ntfy's cache
  let tap: 'Approve' | 'Reject' | 'forge' | null = 'Approve';
  let published: any = null;
  const srv = createServer((rq, rs) => {
    let body = ''; rq.on('data', c => (body += c)); rq.on('end', () => {
      const m = /^\/([\w-]+)\/json\?poll=1/.exec(rq.url ?? '');
      if (rq.method === 'GET' && m) { rs.end((cached.get(m[1]!) ?? []).map(msg => JSON.stringify({ event: 'message', message: msg }) + '\n').join('')); return; }
      if (rq.method === 'POST' && rq.url === '/') {
        published = JSON.parse(body); rs.end('{}');
        const a = published.actions.find((x: any) => x.label === tap);
        const target = tap === 'forge' ? published.actions[0].url : a?.url;
        const msg = tap === 'forge' ? 'approve not-the-nonce' : a?.body;
        if (target) setTimeout(() => { const t = new URL(target).pathname.slice(1); cached.set(t, [...(cached.get(t) ?? []), msg]); }, 20);
        return;
      }
      rs.writeHead(404).end();
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const a = new NtfyApprover('mobius-test-topic', base);
  const req = { id: 'a1', device_id: '00008140-000964E93610401C', app: 'in.swiggy', tool: 'tap', summary: 'tap "Pay ₹438"', reason: 'payment', action_class: 'payment' as const };
  assert.equal(await a.request(req, 5), 'approved');
  assert.match(published.message, /Pay ₹438/);
  assert.equal(published.topic, 'mobius-test-topic');
  tap = 'Reject'; assert.equal(await a.request(req, 5), 'rejected');
  tap = 'forge'; assert.equal(await a.request(req, 2), 'expired', 'a wrong nonce is ignored');
  tap = null; assert.equal(await a.request(req, 2), 'expired');
  srv.closeAllConnections(); srv.close();
  assert.equal(await new NtfyApprover('t', base).request(req, 2), 'rejected', 'server down: fail closed');
});

test('Mobius Approve: pairing over a code; only answers signed by the paired phone count', async () => {
  const { createServer: http } = await import('node:http');
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const ph = await import('../src/policy/phone.ts');
  const topics = new Map<string, string[]>(); // ntfy's cache: topic -> messages
  const post = (t: string, m: string) => topics.set(t, [...(topics.get(t) ?? []), m]);
  let onPublish: (msg: any) => void = () => {};
  const srv = http((rq, rs) => {
    let b = ''; rq.on('data', c => (b += c)); rq.on('end', () => {
      const m = /^\/([\w-]+)\/json\?poll=1/.exec(rq.url ?? '');
      if (rq.method === 'GET' && m) return void rs.end((topics.get(m[1]!) ?? []).map(x => JSON.stringify({ event: 'message', message: x, id: 'x', time: 0 }) + '\n').join(''));
      if (rq.method === 'POST' && rq.url === '/') { const j = JSON.parse(b); post(j.topic, j.message); onPublish(j); return void rs.end('{}'); }
      if (rq.method === 'POST') { post(rq.url!.slice(1), b); return void rs.end('{}'); }
      rs.writeHead(404).end();
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const phoneKey = generateKeyPairSync('ed25519');
  const pub = (phoneKey.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(12).toString('base64');

  // Pairing: the phone posts its key on the code's topic; Mobius sees it and answers with the long-term topic.
  const code = ph.pairingCode();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  setTimeout(() => post(ph.pairingTopic(code.toLowerCase()), JSON.stringify({ t: 'hello', pub, name: 'Test iPhone' })), 50);
  const got = await ph.waitForPhone(base, code, 10);
  assert.equal(got?.pub, pub);
  const topic = ph.newPhoneTopic();
  assert.ok(await ph.confirmPairing(base, code, topic));
  assert.match(topics.get(ph.pairingTopic(code))!.at(-1)!, new RegExp(topic));
  const phones = [{ name: 'Test iPhone', pub, topic, base, paired_at: '' }];

  // The phone: reads the request from the notification link and answers, signed with its key (or a forger's).
  let mode: 'approve' | 'reject' | 'forged' | 'wrong-nonce' | 'unsigned' | 'none' = 'approve';
  const forger = generateKeyPairSync('ed25519');
  onPublish = j => {
    if (j.topic !== topic || mode === 'none') return;
    const p = JSON.parse(Buffer.from(new URL(j.click).searchParams.get('d')!, 'base64url').toString());
    const decision = mode === 'reject' ? 'reject' : 'approve';
    const nonce = mode === 'wrong-nonce' ? 'x' + p.nonce : p.nonce;
    const sig = mode === 'unsigned' ? '' : sign(null, Buffer.from(ph.signedText(p.id, nonce, decision, p.summary)), mode === 'forged' ? forger.privateKey : phoneKey.privateKey).toString('base64');
    setTimeout(() => post(p.reply, JSON.stringify({ t: 'ans', id: p.id, nonce, decision, sig })), 30);
  };
  const a = new ph.PhoneApprover(() => phones);
  const req = { id: 'apr_1', device_id: 'iphone', app: 'in.swiggy', tool: 'tap', summary: 'tap "Pay ₹128"', reason: 'payment', action_class: 'payment' as const };
  assert.equal(await a.request(req, 10), 'approved');
  mode = 'reject'; assert.equal(await a.request({ ...req, id: 'apr_2' }, 10), 'rejected');
  for (const m of ['forged', 'wrong-nonce', 'unsigned', 'none'] as const) { mode = m; assert.equal(await a.request({ ...req, id: `apr_${m}` }, 2), 'expired', `${m}: ignored, no approval`); }
  // The signature covers the exact wording: an approval for "Pay ₹128" can't be replayed onto "Pay ₹9,999".
  assert.equal(ph.verifyAnswer(pub, ph.signedText('apr_1', 'n', 'approve', 'tap "Pay ₹9,999"'), sign(null, Buffer.from(ph.signedText('apr_1', 'n', 'approve', 'tap "Pay ₹128"')), phoneKey.privateKey).toString('base64')), false);
  srv.closeAllConnections(); srv.close();
});

test('pairing from the agent: the code goes to the user; the phone is saved only after the Mac dialog AND Touch ID', async () => {
  const { createServer: http } = await import('node:http');
  const { generateKeyPairSync } = await import('node:crypto');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const ph = await import('../src/policy/phone.ts');
  process.env.MOBIUS_HOME = mkdtempSync(join(tmpdir(), 'mobius-pair-'));
  const topics = new Map<string, string[]>();
  const srv = http((rq, rs) => {
    let b = ''; rq.on('data', c => (b += c)); rq.on('end', () => {
      const m = /^\/([\w-]+)\/json\?poll=1/.exec(rq.url ?? '');
      if (m) return void rs.end((topics.get(m[1]!) ?? []).map(x => JSON.stringify({ event: 'message', message: x }) + '\n').join(''));
      if (rq.method === 'POST' && rq.url === '/') { const j = JSON.parse(b); topics.set(j.topic, [...(topics.get(j.topic) ?? []), j.message]); return void rs.end('{}'); }
      rs.writeHead(404).end();
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const pub = (generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(12).toString('base64');
  const phoneSays = (code: string) => topics.set(ph.pairingTopic(code), [JSON.stringify({ t: 'hello', pub, name: 'Test iPhone' })]);
  const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 50)); };

  // Dialog OK but Touch ID refused: not paired.
  let st = ph.startPairing(async () => false, base, async () => true, 5);
  phoneSays(st.code);
  await until(() => st.status === 'failed');
  assert.equal(st.status, 'failed');
  assert.equal(ph.pairedPhones().length, 0);

  // Dialog cancelled: not paired, Touch ID never asked.
  let owner = 0;
  st = ph.startPairing(async () => { owner++; return true; }, base, async () => false, 5);
  phoneSays(st.code);
  await until(() => st.status === 'failed');
  assert.equal(owner, 0);
  assert.equal(ph.pairedPhones().length, 0);

  // Both confirmed: paired, and the dialog was shown the phone's real fingerprint.
  let shown = '';
  st = ph.startPairing(async () => true, base, async (_n, fp) => { shown = fp; return true; }, 5);
  phoneSays(st.code);
  await until(() => st.status === 'paired');
  assert.equal(st.status, 'paired');
  assert.equal(shown, ph.fingerprint(pub));
  assert.equal(ph.pairedPhones()[0]!.pub, pub);
  srv.closeAllConnections(); srv.close();
  restoreHome();
});
