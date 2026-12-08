// Execution: the Mobius device driver (drivers/mobiusagent-driver, Rust). One long-lived process speaks JSON lines over stdio.
// Android: stock adb + an on-device helper. iOS: WebDriverAgent over usbmuxd (once built with ios-agent/setup.sh).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { Capability, Framework, Key } from '../../core/protocol.ts';
import { MobiusError, type Connector, type DeviceInfo, type Direction, type RawNode, type RawScreen, type TapMode } from '../connector.ts';
import { detectAndroidFramework, toRawNode } from './nodes.ts';

/**
 * The driver binary: $MOBIUS_DRIVER_BIN, the platform package npm installed (@anuraghq/mobius-driver-<os>-<cpu>, an
 * optional dependency), one bundled in bin/ (older packages), or a source build.
 */
export const driverPath = () => {
  if (process.env.MOBIUS_DRIVER_BIN) return process.env.MOBIUS_DRIVER_BIN;
  const exe = process.platform === 'win32' ? '.exe' : '';
  try { return createRequire(import.meta.url).resolve(`@anuraghq/mobius-driver-${process.platform}-${process.arch}/bin/mobiusagent-driver${exe}`); } catch { /* not installed for this platform */ }
  const bundled = fileURLToPath(new URL(`../../../bin/mobiusagent-driver-${process.platform}-${process.arch}`, import.meta.url));
  return existsSync(bundled) ? bundled : fileURLToPath(new URL(`../../../../../drivers/mobiusagent-driver/target/release/mobiusagent-driver${exe}`, import.meta.url));
};
/** The driver binary is built (`cargo build --release` in drivers/mobiusagent-driver). */
export const driverBuilt = () => existsSync(driverPath());
/** iOS needs WebDriverAgent built and signed once (drivers/mobiusagent-driver/ios-agent/setup.sh). */
export const iosAgentReady = () => {
  const dir = join(process.env.MOBIUS_WDA_DIR ?? join(homedir(), '.mobius', 'wda'), 'build', 'Build', 'Products');
  try { return readdirSync(dir).some(f => f.endsWith('.xctestrun')); } catch { return false; }
};

export interface AgentDevice { id: string; platform: 'android' | 'ios'; type: 'emulator' | 'simulator' | 'real'; name: string; model: string; version: string; state: string }

export class MobiusAgentDriver {
  private proc: ChildProcess | null = null;
  private next = 1;
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();

  private start() {
    const p = spawn(driverPath(), [], { stdio: ['pipe', 'pipe', 'pipe'] });
    // stderr is always drained (a full pipe would stall the driver); its last lines go into errors when the driver dies.
    const tail: string[] = [];
    createInterface({ input: p.stderr! }).on('line', l => {
      tail.push(l); if (tail.length > 20) tail.shift();
      if (process.env.MOBIUS_DEBUG) process.stderr.write(`[mobiusagent-driver] ${l}\n`);
    });
    const stderr = () => tail.length ? ` (driver stderr: ${tail.slice(-5).join(' | ')})` : '';
    // Every call in flight when the driver dies (crashed, killed) may or may not have reached the device.
    const failAll = (e: MobiusError) => { for (const w of this.waiting.values()) w.fail(e); this.waiting.clear(); if (this.proc === p) this.proc = null; };
    // A binary that can't start (missing, not executable) must not crash the server.
    p.on('error', e => failAll(new MobiusError('INTERNAL', `mobiusagent-driver could not run: ${e.message}${stderr()}`)));
    p.stdin!.on('error', () => { /* EPIPE to a driver that just died: 'exit' fails its calls */ });
    createInterface({ input: p.stdout! }).on('line', line => {
      let r: any; try { r = JSON.parse(line); } catch { return; }
      const w = this.waiting.get(r.id); if (!w) return;
      this.waiting.delete(r.id);
      r.ok ? w.ok(r.data) : w.fail(new MobiusError('INTERNAL', String(r.error)));
    });
    p.on('exit', (code, sig) => failAll(new MobiusError('OUTCOME_UNKNOWN', `mobiusagent-driver exited (${sig ?? `code ${code}`}) during the call; it may or may not have happened${stderr()}`, { retryable: true, hint: 'Call observe before retrying.' })));
    this.proc = p;
    return p;
  }

  // 2 minutes; a cold iOS runner start runs on in the driver, which answers "still starting, retry" after 40 s.
  call<T = any>(op: string, args: Record<string, unknown> = {}, timeoutMs = 120_000): Promise<T> {
    const p = this.proc ?? this.start();
    const id = this.next++;
    return new Promise<T>((ok, fail) => {
      // Only this call fails: the driver runs each device's ops on its own worker, so a slow op holds up only its device,
      // and killing the process would fail every in-flight call on every device. A dead driver fails its calls on 'exit'.
      const t = setTimeout(() => {
        this.waiting.delete(id);
        fail(new MobiusError('OUTCOME_UNKNOWN', `mobiusagent-driver ${op} did not answer within ${timeoutMs} ms; it may or may not have happened`, { retryable: true, hint: 'Call observe before retrying.' }));
      }, timeoutMs);
      this.waiting.set(id, { ok: v => { clearTimeout(t); ok(v); }, fail: e => { clearTimeout(t); fail(e); } });
      p.stdin!.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  async devices(): Promise<AgentDevice[]> { return (await this.call<{ devices: AgentDevice[] }>('devices')).devices; }
  close() { this.proc?.kill(); this.proc = null; }
}

const KEYS: Record<Key, string> = { back: 'back', home: 'home', recents: 'recents', enter: 'enter', notifications: 'notifications' };

/** How long a driver op may take: sessions (`seconds`), routes, installs, waits and the first OCR build get their own budget. */
export function extraTimeoutMs(op: string, args: Record<string, unknown> = {}) {
  const secs = Number(args.seconds ?? (op === 'watch_crashes' ? 300 : 30)); // the driver's defaults
  return op === 'gps_route' ? 3_700_000 : op === 'install' ? 300_000
    : ['perf_report', 'watch_crashes'].includes(op) ? (secs + 120) * 1000 : ['ocr', 'bug_report', 'replay'].includes(op) ? 180_000
    : op === 'wait_idle' ? Number(args.timeout_ms ?? 5000) + 30_000 : 60_000;
}

export class MobiusAgentConnector implements Connector {
  readonly platform: 'android' | 'ios';
  readonly deviceId: string;
  readonly capabilities: ReadonlySet<Capability> = new Set<Capability>([
    'observe', 'screenshot', 'tap', 'type', 'swipe', 'scroll', 'press_key', 'list_apps', 'open_app', 'open_url', 'wait_for',
  ]);
  readonly limitations: readonly string[];
  private size: { width: number; height: number } | null = null;
  private fwCache = new Map<string, Framework>();
  private readonly drv: MobiusAgentDriver;
  private readonly dev: AgentDevice;
  constructor(drv: MobiusAgentDriver, dev: AgentDevice) {
    this.drv = drv; this.dev = dev; this.deviceId = dev.id; this.platform = dev.platform;
    this.limitations = [
      'Interaction is coordinate-based (taps at element centres), not semantic accessibility actions.',
      ...(dev.platform === 'ios'
        ? ['iOS: real devices over USB with WebDriverAgent (developer setup). Back and Recents keys do not exist; use on-screen navigation.']
        : ['Android: FLAG_SECURE screens screenshot as black.']),
    ];
  }
  get virtual() { return this.dev.type === 'emulator' || this.dev.type === 'simulator'; }
  private get d() { return { device: this.dev.id }; }

  async info(): Promise<DeviceInfo> {
    return { device_id: this.dev.id, platform: this.dev.platform, connector: 'mobiusagent-driver', name: this.dev.name, model: this.dev.model,
      os_version: this.dev.version, online: this.dev.state === 'online', screen_on: null, locked: null };
  }

  async dump(): Promise<RawScreen> {
    const r = await this.drv.call<{ tree: { hierarchy: any[] }; width: number; height: number; rotation: number; foregroundApp: string | null }>('dump', this.d).catch(e => {
      const msg = (e as Error).message;
      if (/never went idle/i.test(msg)) throw new MobiusError('DEVICE_OFFLINE', `Could not read the screen: ${msg}`, { retryable: true, hint: 'The device is busy. Wait a moment and retry; close other automation tools (uiautomator, Appium) if one is attached.' });
      if (/screen is off|device is locked|\block(ed)?\b|unlock|passcode/i.test(msg)) throw new MobiusError('DEVICE_LOCKED', `Could not read the screen: ${msg}`, { retryable: true, hint: 'Ask the user to wake and unlock the phone.' });
      throw new MobiusError('DEVICE_OFFLINE', `Could not read the screen: ${msg}`, { retryable: true, hint: this.platform === 'ios' ? 'Check the device is connected and WebDriverAgent is running (mobius setup-ios).' : 'Check the device is connected (adb devices).' });
    });
    this.size = { width: r.width, height: r.height };
    const root: RawNode = { cls: 'hierarchy', pkg: '', text: '', desc: '', resourceId: '', clickable: false, longClickable: false,
      enabled: true, focused: false, scrollable: false, checkable: false, checked: false, selected: false, password: false,
      bounds: { x: 0, y: 0, width: r.width, height: r.height }, path: 'r', children: [] };
    r.tree.hierarchy.forEach((w, i) => { const n = toRawNode(w, `r.${i}`); if (n) root.children.push(n); });
    return { root, width: r.width, height: r.height, rotation: r.rotation, foregroundApp: r.foregroundApp };
  }

  async framework(pkg: string): Promise<Framework> {
    if (this.platform === 'ios') return 'unknown';
    const hit = this.fwCache.get(pkg); if (hit) return hit;
    const fw = await detectAndroidFramework(this.dev.id, pkg).catch((): Framework => 'unknown');
    this.fwCache.set(pkg, fw); return fw;
  }

  async screenshot(maxSize: number) { return this.drv.call<{ data: string; mimeType: string }>('screenshot', { ...this.d, max: maxSize }); }
  async tap(x: number, y: number, mode: TapMode) { await this.drv.call('tap', { ...this.d, x, y, mode }); }

  async type(text: string, submit: boolean) {
    await this.drv.call('text', { ...this.d, text, submit });
  }

  async swipe(direction: Direction, from: { x: number; y: number } | null, distance: number | null) {
    if (!this.size) this.size = await this.drv.call<{ width: number; height: number }>('size', this.d);
    const s = this.size;
    const start = from ?? { x: s.width / 2, y: s.height / 2 };
    const dist = distance ?? Math.round((direction === 'up' || direction === 'down' ? s.height : s.width) * 0.4);
    const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction];
    const clamp = (v: number, hi: number) => Math.max(1, Math.min(hi - 1, Math.round(v)));
    await this.drv.call('swipe', { ...this.d, x1: clamp(start.x, s.width), y1: clamp(start.y, s.height),
      x2: clamp(start.x + dx! * dist, s.width), y2: clamp(start.y + dy! * dist, s.height), ms: 400 });
  }

  async key(key: Key) {
    const k = KEYS[key];
    if (!k || (this.platform === 'ios' && key !== 'home' && key !== 'enter' && key !== 'back')) throw new MobiusError('UNSUPPORTED_CAPABILITY', `Key "${key}" is not available on this device`);
    await this.drv.call('key', { ...this.d, key: k });
  }

  async openApp(appId: string) {
    await this.drv.call('launch', { ...this.d, app: appId }).catch(e => {
      const msg = (e as Error).message;
      // iOS refuses launches on a locked phone (FBSOpenApplicationErrorDomain code 7, "Locked"): not a missing app.
      if (/\block(ed)?\b|FBSOpenApplicationErrorDomain Code=7\b|unlock/i.test(msg)) {
        throw new MobiusError('DEVICE_LOCKED', `The phone is locked, so ${appId} could not be opened`, { retryable: true, hint: 'Ask the user to unlock the phone, then retry.' });
      }
      // Only a launch the phone itself refuses means "not installed"; a connection problem is the device, not the app.
      if (/nothing listening|connection refused|not connected|did not start|timed out|broken pipe|reset by peer/i.test(msg)) {
        throw new MobiusError('DEVICE_OFFLINE', `Couldn't reach the phone to open ${appId}: ${msg}`, { retryable: true, hint: 'Check the phone is unlocked and connected, then retry.' });
      }
      throw new MobiusError('APP_NOT_INSTALLED', msg, { hint: 'Call list_apps to see installed apps.' });
    });
  }
  async openUrl(url: string) { await this.drv.call('url', { ...this.d, url }); }
  async listApps() { return (await this.drv.call<{ apps: string[] }>('apps', this.d)).apps; }
  async extra(op: string, args: Record<string, unknown> = {}) {
    return this.drv.call(op, { ...this.d, ...args }, extraTimeoutMs(op, args));
  }
}
