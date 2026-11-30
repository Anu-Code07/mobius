// Mobius Approve: approvals on a paired phone, signed by a key only that phone holds.
//
// Transport is ntfy (ntfy.sh or your own server): the ntfy app delivers the notification, tapping it opens Mobius
// Approve, which shows the request, asks for Face ID / fingerprint, signs the answer and posts it back. Mobius accepts
// only answers signed by a paired phone's Ed25519 key, bound to the request's id, one-time nonce and exact wording:
// knowing the topic is not enough to approve, so an agent can't approve its own action.
//
// Pairing: `mobius pair` shows a one-time code; the phone posts its public key on a topic derived from the code; the
// human checks the fingerprint matches on both screens and confirms on the Mac with Touch ID or the login password.
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mobiusHome } from '../observability/audit.ts';
import type { ApprovalOutcome, ApprovalRequest, Approver } from './policy.ts';

export interface PairedPhone { name: string; pub: string; topic: string; base: string; paired_at: string }
export const phonesFile = () => join(mobiusHome(), 'phones.json');
export function pairedPhones(): PairedPhone[] {
  try { return existsSync(phonesFile()) ? JSON.parse(readFileSync(phonesFile(), 'utf8')) : []; } catch { return []; }
}
export const savePhones = (p: PairedPhone[]) => writeFileSync(phonesFile(), JSON.stringify(p, null, 2) + '\n', { mode: 0o600 });

/** What the phone signs: request id, one-time nonce, the decision, and a hash of the exact wording the human saw. */
export const signedText = (id: string, nonce: string, decision: string, summary: string) =>
  `mobius-approve/v1|${id}|${nonce}|${decision}|${createHash('sha256').update(summary, 'utf8').digest('hex')}`;
/** Short fingerprint of a public key, shown on both screens while pairing: "3F9A-12BC-77D0". */
export const fingerprint = (pubB64: string) => createHash('sha256').update(Buffer.from(pubB64, 'base64')).digest('hex').slice(0, 12).toUpperCase().replace(/(.{4})(?!$)/g, '$1-');
/** The pairing topic for a code (the code itself never goes over the network). */
export const pairingTopic = (code: string) => `mobius-pair-${createHash('sha256').update(code.replace(/[^A-Z0-9]/gi, '').toUpperCase()).digest('hex').slice(0, 24)}`;

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
export function verifyAnswer(pubB64: string, text: string, sigB64: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(pubB64, 'base64')]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(text, 'utf8'), key, Buffer.from(sigB64, 'base64'));
  } catch { return false; }
}

/** One poll of a topic's cached messages (no long-lived stream: proxies often buffer those). */
export async function poll(base: string, topic: string, signal?: AbortSignal): Promise<{ id: string; message: string; click?: string; time: number }[]> {
  const r = await fetch(`${base}/${topic}/json?poll=1&since=all`, { signal });
  if (!r.ok) throw new Error(`ntfy ${r.status}`);
  return (await r.text()).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(e => e?.event === 'message');
}
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
});

/** The request as the app receives it (inside the notification's link, and the app reads it when polling). */
export interface PhoneRequest { t: 'req'; v: 1; id: string; nonce: string; reply: string; summary: string; reason: string; app: string | null;
  device: string; class: string | null; exp: number }
export const requestLink = (p: PhoneRequest) => `mobius-approve://r?d=${Buffer.from(JSON.stringify(p)).toString('base64url')}`;

export class PhoneApprover implements Approver {
  private readonly phones: () => PairedPhone[];
  constructor(phones: () => PairedPhone[] = pairedPhones) { this.phones = phones; }
  async request(req: ApprovalRequest, timeoutS: number): Promise<ApprovalOutcome> {
    const phones = this.phones();
    if (!phones.length) return 'rejected';
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutS * 1000);
    try {
      const nonce = randomBytes(16).toString('base64url');
      const sent = phones.map(ph => {
        const p: PhoneRequest = { t: 'req', v: 1, id: req.id, nonce, reply: `${ph.topic}-r${randomBytes(9).toString('base64url').replace(/[-_]/g, 'x')}`,
          summary: req.summary, reason: req.reason, app: req.app, device: req.device_id, class: req.action_class ?? null, exp: Math.floor(Date.now() / 1000) + timeoutS };
        return { ph, p };
      });
      for (const { ph, p } of sent) {
        const link = requestLink(p);
        const r = await fetch(ph.base, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({
          topic: ph.topic, title: `Mobius: approve ${req.action_class && req.action_class !== 'unknown' ? req.action_class : 'action'}?`, priority: 5, tags: ['lock'],
          message: `${req.summary}\nWhy: ${req.reason}\nTap to review in Mobius Approve.`.slice(0, 1000), click: link, actions: [{ action: 'view', label: 'Review', url: link, clear: true }] }) });
        if (!r.ok) return 'rejected';
      }
      // First valid signed answer from any paired phone wins; anything unsigned, forged or for another request is ignored.
      for (;;) {
        for (const { ph, p } of sent) {
          for (const ev of await poll(ph.base, p.reply, ac.signal)) {
            let a: { id?: string; nonce?: string; decision?: string; sig?: string };
            try { a = JSON.parse(ev.message); } catch { continue; }
            if (a.id !== req.id || a.nonce !== nonce || (a.decision !== 'approve' && a.decision !== 'reject') || !a.sig) continue;
            if (!verifyAnswer(ph.pub, signedText(req.id, nonce, a.decision, req.summary), a.sig)) continue;
            return a.decision === 'approve' ? 'approved' : 'rejected';
          }
        }
        await sleep(1500, ac.signal);
      }
    } catch (e) {
      return (e as Error).name === 'AbortError' ? 'expired' : 'rejected';
    } finally {
      clearTimeout(timer);
      ac.abort();
    }
  }
}

/** A one-time pairing code like "K7F2-9QXD" (40 bits; only valid while `mobius pair` waits). */
export function pairingCode(): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(8);
  const s = [...b].map(x => A[x % A.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Wait for a phone to post its key on the pairing topic. */
export async function waitForPhone(base: string, code: string, timeoutS: number): Promise<{ pub: string; name: string } | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutS * 1000);
  try {
    for (;;) {
      for (const ev of await poll(base, pairingTopic(code), ac.signal)) {
        try { const m = JSON.parse(ev.message); if (m.t === 'hello' && typeof m.pub === 'string' && Buffer.from(m.pub, 'base64').length === 32) return { pub: m.pub, name: String(m.name ?? 'Phone').slice(0, 60) }; } catch { /* not ours */ }
      }
      await sleep(1500, ac.signal);
    }
  } catch { return null; } finally { clearTimeout(timer); ac.abort(); }
}

/** Tell the phone it's paired and which topic to watch. */
export async function confirmPairing(base: string, code: string, topic: string): Promise<boolean> {
  const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: pairingTopic(code), message: JSON.stringify({ t: 'paired', topic, base, id: randomUUID() }) }) });
  return r.ok;
}
export const newPhoneTopic = () => `mobius-${randomBytes(18).toString('base64url').replace(/[-_]/g, 'x')}`;
