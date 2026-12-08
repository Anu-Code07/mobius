#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AuditLog } from './observability/audit.ts';
import { createServer } from './interface/mcp.ts';
import { createEngine } from './interface/engine.ts';
import { createHttpServer } from './interface/http.ts';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname as pathDirname, join as pathJoin } from 'node:path';
import { issueSession, rotateInstallKey, verifySession } from './observability/signing.ts';
/** Session tokens are verified with this install's key, or an operator key (MOBIUS_SESSION_PUBKEY = path to a PEM). */
const operatorKey = process.env.MOBIUS_SESSION_PUBKEY ? readFileSync(process.env.MOBIUS_SESSION_PUBKEY, 'utf8') : undefined;
import { driverBuilt, driverPath, iosAgentReady, MobiusAgentConnector, MobiusAgentDriver } from './execution/drivers/mobiusagent.ts';
import type { Connector } from './execution/connector.ts';

/** Every online device through the Mobius driver. iOS devices need the Mobius Agent runner, which builds itself in the
 *  background the first time an iPhone or simulator shows up (see iosInBackground). */
const connectors = (driver: MobiusAgentDriver) => async (): Promise<Connector[]> => {
  if (!driverBuilt()) throw new Error(`No Mobius driver for ${process.platform}-${process.arch} in this install (looked for ${driverPath()}). ` +
    'Build it from https://github.com/Anu-Code07/mobius (`cargo build --release` in drivers/mobiusagent-driver) and point MOBIUS_DRIVER_BIN at the binary.');
  const all = (await driver.devices()).filter(d => d.state === 'online');
  const ios = iosAgentReady();
  if (!ios && all.some(d => d.platform === 'ios')) await iosInBackground(); // decides now, builds in the background
  return all.filter(d => d.platform === 'android' || ios).map(d => new MobiusAgentConnector(driver, d));
};

/** iOS setup without a setup step: built once, in the background, while Android keeps working. Never writes to stdout
 *  (that is the MCP channel); progress goes to ~/.mobius/setup-ios.log and to device_list's notes. */
let iosState: { kind: 'idle' | 'building' | 'failed' | 'needs_team' | 'no_xcode'; detail?: string } = { kind: 'idle' };
async function iosInBackground() {
  if (iosState.kind !== 'idle' || process.platform !== 'darwin') return;
  if (!hasXcode()) { iosState = { kind: 'no_xcode' }; return; }
  const t = await resolveTeam();
  if ('choices' in t) { iosState = { kind: 'needs_team', detail: t.choices.map(([id, n]) => `${id} (${n})`).join(', ') }; return; }
  if (!t.team) { iosState = { kind: 'needs_team', detail: 'none: add an Apple ID in Xcode → Settings → Accounts' }; return; }
  const script = await setupScript();
  if (!script) { iosState = { kind: 'failed', detail: 'setup.sh missing from this install' }; return; }
  iosState = { kind: 'building' };
  const { spawn } = await import('node:child_process');
  const { openSync } = await import('node:fs');
  const { join } = await import('node:path');
  const log = join(mobiusHome(), 'setup-ios.log');
  const child = spawn('sh', [script], { env: { ...process.env, MOBIUS_TEAM_ID: t.team }, stdio: ['ignore', openSync(log, 'w'), openSync(log, 'a')] });
  child.on('exit', code => { iosState = code === 0 ? { kind: 'idle' } : { kind: 'failed', detail: `see ${log}` }; });
}
function iosNotes(): string[] {
  switch (iosState.kind) {
    case 'building': return iosAgentReady()
      ? ['iOS: iPhones are ready; simulator support finishes in about a minute.']
      : ['iOS: preparing the Mobius runner for iPhones and simulators (one time, about 2 minutes). iOS devices appear here when it is done; Android works now.'];
    case 'needs_team': return [`iOS: choose the Apple team that signs the Mobius runner, then call device_list again. Ask the user which one, and run: MOBIUS_TEAM_ID=<id> npx -y @anuraghq/mobius setup-ios. Teams found: ${iosState.detail}`];
    case 'no_xcode': return ['iOS: install Xcode from the App Store to use iPhones and simulators. Android works now.'];
    case 'failed': return [`iOS: the runner build failed (${iosState.detail}). Run "npx -y @anuraghq/mobius doctor" for the fix.`];
    default: return [];
  }
}
import { defaultApprover, loadPolicy, NtfyApprover, ntfyTopicFile, Policy, policyFile } from './policy/policy.ts';
import { writeFileSync, rmSync } from 'node:fs';
import { killSwitchPath, revokedPath } from './infrastructure/plane.ts';
import { mobiusHome } from './observability/audit.ts';
import { Mobius } from './infrastructure/registry.ts';

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }) + '\n'); // stdout is the MCP channel

// No command: an agent starting the server (stdin is a pipe) gets `mcp`; a person in a terminal gets the help.
const cmd = process.argv[2] ?? (process.stdin.isTTY ? 'help' : 'mcp');
// `mobius doctor | head` closes the pipe early: that's fine, not a crash.
process.stdout.on('error', e => { if ((e as NodeJS.ErrnoException).code === 'EPIPE') process.exit(0); throw e; });
/** The package version, from package.json next to dist/ (npm) or src/ (repo). */
function version(): string {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return 'unknown'; }
}
const HELP = `mobius: let AI agents use a real phone, safely

Usage: npx -y @anuraghq/mobius <command>

  init (or install)           Set everything up: installs adb, builds the iOS runner, adds Mobius to your MCP clients
                              (Claude Code, Codex, Cursor, VS Code, Claude Desktop, Windsurf, Gemini, Copilot, Kiro, Amp, opencode...)
                              --clients cursor,vscode  only those; --no-agents, --no-ios, --no-install to skip steps
  mcp [--bypass]              Run the MCP server (what your agent starts); --bypass auto-approves, blocks still apply
  doctor [--json]             Check your setup: Node, driver, Android, iOS
  upgrade                     Point your agents at this version (run: npx -y @anuraghq/mobius@latest upgrade)
  setup-ios                   Build and sign the iOS runner once (finds your Apple team)
  serve [--port 7777]         REST API with the same engine
  pair [list | remove]        Pair a phone running Mobius Approve: signed approvals with Face ID / fingerprint
  phone [off]                 Deprecated: use "pair". Approve from your phone through ntfy (not signed)
  stop | resume               Kill switch: refuse, or allow again, every agent action
  audit verify | export       Check or print the signed audit log
  test "<goal>" | tests.json  Plain-English tests run by Claude Code with Mobius attached: PASS / FAIL, reports, JUnit
  compliance [--since date] [--threshold n] [--out f]
                              Evidence pack: every money action had a human approval or an approved grant within budget
  report [session] [--out f]  HTML report of an agent session (default: the latest); --list shows sessions
  session issue | revoke      Signed agent sessions
  keys [--all] | keys rotate  The install's signing key
  --version                   Print the version

Docs: https://github.com/Anu-Code07/mobius#readme
`;

type CheckOpts = { quietTail?: boolean };
/** `doctor --json`: checks are collected here instead of printed. */
const jsonOut: { status: 'ok' | 'problem' | 'info'; message: string; fix?: string }[] | null = process.argv.includes('--json') ? [] : null;
const say = (m: string) => {
  if (!jsonOut) return void process.stdout.write(m + '\n');
  const info = /^\s*· (.*)$/s.exec(m); // headings are dropped; "·" lines are information
  if (info) jsonOut.push({ status: 'info', message: info[1]! });
};
const okLine = (m: string) => jsonOut ? void jsonOut.push({ status: 'ok', message: m }) : say(`  ✓ ${m}`);
const badLine = (m: string, fix: string) => jsonOut ? void jsonOut.push({ status: 'problem', message: m, fix }) : say(`  ✗ ${m}\n      → ${fix}`);

async function sh(c: string, a: string[], opts: { inherit?: boolean } = {}) {
  const { spawnSync } = await import('node:child_process');
  const o = { encoding: 'utf8' as const, timeout: opts.inherit ? 0 : 20_000, stdio: opts.inherit ? 'inherit' as const : 'pipe' as const };
  let r = spawnSync(c, a, o);
  // Windows: npm-installed CLIs (claude, codex, gemini...) are .cmd scripts, which only start through cmd.
  if (r.error && process.platform === 'win32') r = spawnSync('cmd', ['/c', c, ...a], o);
  return r.error ? null : r;
}
function hasXcode(): boolean {
  try { return require_('node:child_process').spawnSync('xcodebuild', ['-version'], { encoding: 'utf8' }).status === 0; } catch { return false; }
}
// ponytail: createRequire only to keep hasXcode synchronous; everything else is async.
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);

/** Node, driver, Android (adb + devices) and iOS (Xcode, runner, devices), each with the exact fix. Returns problem count. */
async function checks(o: CheckOpts = {}): Promise<number> {
  let problems = 0;
  const bad = (m: string, fix: string) => { problems++; badLine(m, fix); };
  say('Basics');
  const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
  maj > 22 || (maj === 22 && min >= 13) ? okLine('Node.js') : bad(`Node ${process.versions.node} is too old`, 'Install Node 22.13 or newer (https://nodejs.org)');
  driverBuilt() ? okLine(`Device driver for ${process.platform}-${process.arch}`) : bad(`No device driver for ${process.platform}-${process.arch}`, 'Reinstall so npm fetches the driver for this platform (macOS arm64/x64, Linux x64/arm64, Windows x64): npx -y @anuraghq/mobius@latest doctor. From source: cargo build --release in drivers/mobiusagent-driver, or set MOBIUS_DRIVER_BIN.');
  // Without the Mac dialog, approvals go to a paired phone; with none, anything that needs approval is refused.
  if (process.platform !== 'darwin') {
    const { pairedPhones } = await import('./policy/phone.ts');
    pairedPhones().length ? okLine('Approvals go to your paired phone') : say('  · Approvals: pair your phone (npx -y @anuraghq/mobius pair). Until then, actions that need approval are refused');
  }
  say('\nAndroid');
  const adb = await sh('adb', ['devices']);
  if (!adb || adb.status !== 0) bad('adb not found', process.platform === 'darwin' ? 'brew install android-platform-tools' : 'Install Android platform-tools and put adb on your PATH');
  else {
    okLine('adb installed');
    const rows = adb.stdout.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(r => r.length >= 2);
    if (!rows.length) say('  · No Android device yet: start an emulator, or plug in a phone with USB debugging on (Settings → Developer options)');
    for (const [id, state] of rows) {
      if (state === 'device') okLine(`${id} ready`);
      else if (state === 'unauthorized') bad(`${id} is unauthorized`, 'Unlock the phone and accept the "Allow USB debugging?" prompt');
      else bad(`${id} is ${state}`, 'Reconnect the cable, or run: adb kill-server && adb start-server');
    }
  }
  if (process.platform === 'darwin') {
    say('\niOS');
    const xc = await sh('xcodebuild', ['-version']);
    if (xc && xc.status === 0) okLine(xc.stdout.split('\n')[0]!);
    else bad('Xcode not found', 'Install Xcode from the App Store, then run: sudo xcode-select -s /Applications/Xcode.app');
    if (iosAgentReady()) okLine('iOS runner built');
    else if (o.quietTail) say('  · iOS runner not built yet (built next)');
    else bad('iOS runner not built', 'npx -y @anuraghq/mobius setup-ios');
    if (driverBuilt()) {
      const driver = new MobiusAgentDriver();
      try {
        const ios = (await driver.devices()).filter(d => d.platform === 'ios');
        if (!ios.length) say('  · No iPhone or simulator yet: boot a simulator (open -a Simulator), or connect an unlocked iPhone with Developer Mode on');
        // A paired iPhone that isn't plugged in or on Wi-Fi right now is not a setup problem.
        for (const d of ios) d.state === 'online' ? okLine(`${d.name} (${d.type}) ready`) : say(`  · ${d.name} is ${d.state}: unlock it and tap Trust when asked, if you want to use it now`);
      } catch (e) { bad('Could not list iOS devices', (e as Error).message); }
      driver.close();
    }
  }
  return problems;
}

/** Apple developer teams from valid "Apple Development" certificates in the login keychain: [teamId, name]. */
async function appleTeams(): Promise<[string, string][]> {
  const r = await sh('security', ['find-certificate', '-a', '-c', 'Apple Development', '-p']);
  if (!r || r.status !== 0) return [];
  const { X509Certificate } = await import('node:crypto');
  const teams = new Map<string, string>();
  for (const pem of r.stdout.split(/(?<=-----END CERTIFICATE-----)/).map(x => x.trim()).filter(Boolean)) {
    try {
      const x = new X509Certificate(pem);
      if (new Date(x.validTo) < new Date()) continue;
      const ou = /OU=([A-Z0-9]{10})/.exec(x.subject)?.[1];
      if (ou) teams.set(ou, /CN=([^\n]+)/.exec(x.subject)?.[1] ?? ou);
    } catch { /* not a certificate */ }
  }
  return [...teams];
}

/** The team a previous runner build was signed with, so re-runs never switch accounts silently. */
async function previousTeam(): Promise<string | null> {
  const { join } = await import('node:path');
  const { homedir } = await import('node:os');
  const app = join(process.env.MOBIUS_WDA_DIR ?? join(homedir(), '.mobius', 'wda'), 'build', 'Build', 'Products', 'Debug-iphoneos', 'WebDriverAgentRunner-Runner.app');
  if (!existsSync(app)) return null;
  const r = await sh('codesign', ['-dv', app]);
  return /TeamIdentifier=([A-Z0-9]{10})/.exec((r?.stderr ?? '') + (r?.stdout ?? ''))?.[1] ?? null;
}

/** The Apple team, decided without asking: MOBIUS_TEAM_ID, the previous build's team, or the only team. Otherwise the choices. */
async function resolveTeam(): Promise<{ team: string | null; why?: string } | { choices: [string, string][] }> {
  if (process.env.MOBIUS_TEAM_ID) return { team: process.env.MOBIUS_TEAM_ID, why: 'MOBIUS_TEAM_ID' };
  const prev = await previousTeam();
  if (prev) return { team: prev, why: 'your previous Mobius build' };
  const teams = await appleTeams();
  if (teams.length === 1) return { team: teams[0]![0], why: teams[0]![1] };
  if (!teams.length) return { team: null };
  return { choices: teams };
}

/** Interactive team choice for setup-ios / init: decides when it can, asks in a terminal, explains otherwise. */
async function pickTeam(): Promise<string | null> {
  const r = await resolveTeam();
  if ('team' in r && r.team) { say(`  Using team ${r.team} (${r.why}).`); return r.team; }
  if ('team' in r) {
    say('  No Apple Development certificate found. In Xcode: Settings \u2192 Accounts \u2192 add your Apple ID \u2192 Manage Certificates \u2192 + Apple Development. A free Apple ID works.');
    return null;
  }
  const teams = r.choices;
  say('  You have more than one Apple team:');
  teams.forEach(([id, name], i) => say(`    ${i + 1}. ${id}  ${name}`));
  if (process.stdin.isTTY) {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ans = (await rl.question('  Which one should sign the Mobius runner? [1] ')).trim() || '1';
    rl.close();
    const t = teams[Number(ans) - 1];
    if (t) return t[0];
  }
  say(`  Re-run with one of them, for example:\n    MOBIUS_TEAM_ID=${teams[0]![0]} npx -y @anuraghq/mobius setup-ios`);
  return null;
}

async function setupScript(): Promise<string | undefined> {
  const { fileURLToPath } = await import('node:url');
  return [new URL('../ios-agent/setup.sh', import.meta.url), new URL('../../../drivers/mobiusagent-driver/ios-agent/setup.sh', import.meta.url)]
    .map(u => fileURLToPath(u)).find(p => existsSync(p));
}

async function setupIos(): Promise<number> {
  if (process.platform !== 'darwin') { say('iOS needs a Mac with Xcode.'); return 1; }
  const script = await setupScript();
  if (!script) { say('ios-agent/setup.sh not found in this install'); return 1; }
  const team = await pickTeam();
  if (!team) return 2;
  process.env.MOBIUS_TEAM_ID = team;
  return (await sh('sh', [script], { inherit: true }))?.status ?? 1;
}

/** init installs Android platform-tools when adb is missing and Homebrew is there; elsewhere doctor prints the command. */
async function installAdb() {
  const adb = await sh('adb', ['version']);
  if (adb && adb.status === 0) return;
  const brew = await sh('brew', ['--version']);
  if (!brew || brew.status !== 0) return;
  say('Installing Android platform-tools (adb) with Homebrew...');
  const r = await sh('brew', ['install', 'android-platform-tools'], { inherit: true });
  say(r && r.status === 0 ? '  \u2713 adb installed\n' : '  \u2717 Homebrew could not install adb; see above.\n');
}

/** Every MCP client Mobius can add itself to: found by its CLI on PATH or its config folder; never overwrites an entry. */
type Client = { id: string; name: string } & (
  | { kind: 'cli'; bin: string; list: string[]; add: string[]; get?: string[]; remove: string[] }
  | { kind: 'json'; dir: string; file: string; key: string; entry: unknown }
);
// Agents run the exact version that was set up, not @latest: no npm round trip on every start, works offline, and the
// policy engine never changes under the user without them asking (`mobius upgrade`).
const PKG = `@anuraghq/mobius@${version() === 'unknown' ? 'latest' : version()}`;
function clients(home: string, join: (...p: string[]) => string): Client[] {
  // Windows MCP clients start commands without a shell, and npx there is a .cmd script: run it through cmd.
  const NPX = process.platform === 'win32' ? ['cmd', '/c', 'npx'] : ['npx'];
  const std = { command: NPX[0]!, args: [...NPX.slice(1), '-y', PKG, 'mcp'] };
  const appSupport = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : process.env.APPDATA ?? join(home, '.config');
  return [
    { id: 'claude', name: 'Claude Code', kind: 'cli', bin: 'claude', list: ['mcp', 'list'], get: ['mcp', 'get', 'mobius'], add: ['mcp', 'add', 'mobius', '-s', 'user', '--', ...NPX, '-y', PKG, 'mcp'], remove: ['mcp', 'remove', 'mobius', '-s', 'user'] },
    { id: 'codex', name: 'Codex', kind: 'cli', bin: 'codex', list: ['mcp', 'list'], add: ['mcp', 'add', 'mobius', '--', ...NPX, '-y', PKG, 'mcp'], remove: ['mcp', 'remove', 'mobius'] },
    { id: 'gemini', name: 'Gemini CLI', kind: 'cli', bin: 'gemini', list: ['mcp', 'list'], add: ['mcp', 'add', '-s', 'user', 'mobius', ...NPX, '-y', PKG, 'mcp'], remove: ['mcp', 'remove', '-s', 'user', 'mobius'] },
    { id: 'amp', name: 'Amp', kind: 'cli', bin: 'amp', list: ['mcp', 'list'], add: ['mcp', 'add', 'mobius', '--', ...NPX, '-y', PKG, 'mcp'], remove: ['mcp', 'remove', 'mobius'] },
    { id: 'cursor', name: 'Cursor', kind: 'json', dir: join(home, '.cursor'), file: join(home, '.cursor', 'mcp.json'), key: 'mcpServers', entry: std },
    { id: 'vscode', name: 'VS Code', kind: 'json', dir: join(appSupport, 'Code', 'User'), file: join(appSupport, 'Code', 'User', 'mcp.json'), key: 'servers', entry: { type: 'stdio', ...std } },
    { id: 'claude-desktop', name: 'Claude Desktop', kind: 'json', dir: join(appSupport, 'Claude'), file: join(appSupport, 'Claude', 'claude_desktop_config.json'), key: 'mcpServers', entry: std },
    { id: 'windsurf', name: 'Windsurf', kind: 'json', dir: join(home, '.codeium', 'windsurf'), file: join(home, '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers', entry: std },
    { id: 'kiro', name: 'Kiro', kind: 'json', dir: join(home, '.kiro'), file: join(home, '.kiro', 'settings', 'mcp.json'), key: 'mcpServers', entry: std },
    { id: 'copilot', name: 'Copilot CLI', kind: 'json', dir: join(home, '.copilot'), file: join(home, '.copilot', 'mcp-config.json'), key: 'mcpServers', entry: { type: 'local', ...std, tools: ['*'] } },
    { id: 'antigravity', name: 'Antigravity', kind: 'json', dir: join(home, '.gemini', 'antigravity'), file: join(home, '.gemini', 'config', 'mcp_config.json'), key: 'mcpServers', entry: std },
    { id: 'opencode', name: 'opencode', kind: 'json', dir: join(home, '.config', 'opencode'), file: join(home, '.config', 'opencode', 'opencode.json'), key: 'mcp', entry: { type: 'local', command: [...NPX, '-y', PKG, 'mcp'], enabled: true } },
  ];
}

/** Add Mobius to the MCP clients here. `upgrade` re-points entries Mobius wrote (any @anuraghq/mobius version) at this one. */
async function registerAgents(only?: Set<string>, upgrade = false): Promise<number> {
  let failed = 0;
  const { join, dirname } = await import('node:path');
  const { homedir } = await import('node:os');
  const { copyFileSync, mkdirSync } = await import('node:fs');
  // Find what's installed.
  const found: Client[] = [];
  for (const c of clients(homedir(), join)) {
    if (only && !only.has(c.id)) continue;
    if (c.kind === 'cli') { const r = await sh(c.bin, ['--version']); if (r && r.status === 0) found.push(c); }
    else if (existsSync(c.dir)) found.push(c);
  }
  if (!found.length) {
    say(`  · No MCP client found. Add this to yours:\n    {"mcpServers": {"mobius": {"command": "npx", "args": ["-y", "${PKG}", "mcp"]}}}`);
    return 0;
  }
  // In a terminal, confirm; an agent running init (no terminal) gets every client it found.
  if (process.stdin.isTTY && !only && !upgrade) {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    say(`  Found: ${found.map(c => c.name).join(', ')}`);
    const ans = (await rl.question('  Add Mobius to all of them? [Y/n] ')).trim().toLowerCase();
    rl.close();
    if (ans === 'n' || ans === 'no') { say('  Skipped. Pick some with: npx -y @anuraghq/mobius init --clients cursor,vscode'); return 0; }
  }
  for (const c of found) {
    if (c.kind === 'cli') {
      // `claude mcp list` starts every configured server to health-check it (tens of seconds); `get` asks about one.
      if (process.stdout.isTTY) process.stdout.write(`  … ${c.name}: checking`);
      const has = c.get ? (await sh(c.bin, c.get))?.status === 0 : /\bmobius\b/.test((await sh(c.bin, c.list))?.stdout ?? '');
      if (has && upgrade) await sh(c.bin, c.remove);
      const r = has && !upgrade ? null : await sh(c.bin, c.add);
      if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
      if (has && !upgrade) { okLine(`${c.name}: already has Mobius`); continue; }
      if (!(r && r.status === 0)) failed++;
      r && r.status === 0 ? okLine(`${c.name}: added`) : badLine(`${c.name}: could not add Mobius`, `${c.bin} ${c.add.map(a => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
      continue;
    }
    let cfg: Record<string, unknown> = {};
    if (existsSync(c.file)) {
      try { cfg = JSON.parse(readFileSync(c.file, 'utf8') || '{}'); }
      catch { failed++; badLine(`${c.name}: ${c.file} isn't valid JSON, left untouched`, `Add "mobius": ${JSON.stringify(c.entry)} under "${c.key}" by hand`); continue; }
    }
    const servers = (cfg[c.key] ?? {}) as Record<string, unknown>;
    const ours = JSON.stringify(servers.mobius ?? '').includes('@anuraghq/mobius');
    if (servers.mobius && !(upgrade && ours)) { okLine(`${c.name}: ${upgrade ? 'has a custom Mobius entry, left as is' : 'already has Mobius'}`); continue; }
    const had = existsSync(c.file);
    if (had) copyFileSync(c.file, c.file + '.bak-mobius');
    mkdirSync(dirname(c.file), { recursive: true });
    writeFileSync(c.file, JSON.stringify({ ...cfg, [c.key]: { ...servers, mobius: c.entry } }, null, 2) + '\n');
    okLine(`${c.name}: ${servers.mobius ? `now on ${PKG}` : 'added'}${had ? ' (backup: ' + c.file + '.bak-mobius)' : ''}`);
  }
  return failed;
}


const [nodeMaj = 0, nodeMin = 0] = process.versions.node.split('.').map(Number);
if ((nodeMaj < 22 || (nodeMaj === 22 && nodeMin < 13)) && !['doctor', 'help', '--help', '-h', 'version', '--version', '-v'].includes(cmd)) {
  process.stderr.write(`mobius needs Node 22.13 or newer (this is ${process.versions.node}). Install it from https://nodejs.org, then try again.\n`);
  process.exit(1);
}
if ((process.argv.includes('--help') || process.argv.includes('-h'))) { process.stdout.write(HELP); process.exit(0); }

if (cmd === 'mcp') {
  if (process.argv.includes('--bypass')) process.env.MOBIUS_BYPASS = '1';
  if (process.env.MOBIUS_BYPASS === '1') log('warn', 'bypass mode: approvals are auto-approved, hard blocks still apply');
  // ponytail: stdio server owns devices directly. The shared daemon + bridge from DESIGN.md arrives
  // with the Android app connector, when a long-lived WebSocket owner is actually needed.
  const driver = new MobiusAgentDriver();
  const audit = new AuditLog();
  const mobius = new Mobius(
    connectors(driver),
    audit,
    new Policy(loadPolicy(policyFile()), policyFile()),
    defaultApprover(),
  );
  mobius.persistIds = true;
  mobius.notes = iosNotes;
  // A signed agent session handed to this MCP server by its operator (identity + policy version for every action).
  const tok = process.env.MOBIUS_SESSION_TOKEN;
  if (tok) {
    const check = () => verifySession(tok, operatorKey ?? audit.signer.publicKeyPem);
    const v = check();
    // Re-verified on every action: a key rotation or expiry takes effect mid-session (revocation is checked in the gate).
    mobius.plane.session = () => { const r = check(); return r.ok ? r.claims : { invalid: r.reason }; };
    log(v.ok ? 'info' : 'error', v.ok ? 'agent session verified' : 'agent session token rejected', v.ok ? { agent: v.claims.sub, policy: v.claims.policy_version ?? null } : { reason: v.reason });
  }
  const server = createServer(mobius);
  await server.connect(new StdioServerTransport());
  log('info', 'mobius mcp ready');
  const shutdown = async () => { driver.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', shutdown);
} else if (cmd === 'serve') {
  // REST front door (same engine as MCP). Local by default; put it behind your own TLS proxy to expose it.
  const args = process.argv.slice(3);
  const opt = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1]! : d; };
  const port = Number(opt('port', '7777')), host = opt('host', '127.0.0.1');
  let token = process.env.MOBIUS_API_TOKEN ?? '';
  if (!token) { token = randomBytes(24).toString('base64url'); process.stderr.write(`MOBIUS_API_TOKEN not set; generated one for this run:\n  ${token}\n`); }
  const driver = new MobiusAgentDriver();
  const audit = new AuditLog();
  const mobius = new Mobius(connectors(driver), audit, new Policy(loadPolicy(policyFile()), policyFile()), defaultApprover());
  mobius.persistIds = true;
  mobius.notes = iosNotes;
  const engine = await createEngine(mobius);
  createHttpServer(engine, audit, token, operatorKey).listen(port, host, () => log('info', 'mobius rest ready', { url: `http://${host}:${port}/v1` }));
  const shutdown = async () => { await engine.close().catch(() => {}); driver.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else if (cmd === 'keys' && process.argv[3] === 'rotate') {
  // Retire the install key (its public half is kept so old audit entries still verify) and start a new one.
  rotateInstallKey(mobiusHome());
  process.stdout.write('Key rotated. Running Mobius servers switch to the new key on their next action.\nEvery session token signed by the old key is now refused: issue new ones with `mobius session issue`.\n');
} else if (cmd === 'keys') {
  // The public half of this install's key: verifies its audit logs and the session tokens it issues.
  // --all: every key it has used, oldest first, as JSON (what an auditor needs to verify a log across rotations).
  const a = new AuditLog();
  process.stdout.write(process.argv[3] === '--all' ? JSON.stringify(a.keyring(), null, 2) + '\n' : a.signer.publicKeyPem);
} else if (cmd === 'session' && process.argv[3] === 'revoke') {
  // mobius session revoke <jti>: the jti is printed at issue time and recorded on every audit entry.
  const jti = process.argv[4];
  if (!jti || !/^[\w.-]{1,128}$/.test(jti)) { process.stderr.write('usage: mobius session revoke <session id (jti), e.g. ses_1a2b3c>\n'); process.exit(2); }
  appendFileSync(revokedPath(), jti + '\n', { mode: 0o600 });
  process.stdout.write(`Session ${jti} revoked: every Mobius on this machine refuses its actions from now on.\n`);
} else if (cmd === 'session' && process.argv[3] === 'issue') {
  // mobius session issue --agent acme-bot/1.0 [--ttl 8h] [--policy-version v3] [--issuer ops-team]
  const args = process.argv.slice(4);
  const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const agent = opt('agent');
  if (!agent) { process.stderr.write('usage: mobius session issue --agent <name/version> [--ttl 8h] [--policy-version <v>] [--issuer <who>]\n'); process.exit(2); }
  const m = /^(\d+)(m|h|d)$/.exec(opt('ttl') ?? '8h');
  if (!m) { process.stderr.write('--ttl: e.g. 30m, 8h, 7d\n'); process.exit(2); }
  const now = Math.floor(Date.now() / 1000);
  const pv = opt('policy-version'), iss = opt('issuer');
  const jti = `ses_${randomBytes(6).toString('hex')}`;
  process.stderr.write(`session id ${jti} (revoke with: mobius session revoke ${jti})\n`);
  process.stdout.write(issueSession(new AuditLog().signer, {
    sub: agent, jti, iat: now, exp: now + Number(m[1]) * { m: 60, h: 3600, d: 86400 }[m[2] as 'm' | 'h' | 'd'],
    ...(pv ? { policy_version: pv } : {}), ...(iss ? { iss } : {}),
  }) + '\n');
} else if (cmd === 'setup-ios') {
  // One-time iOS setup: build, patch, sign and install the Mobius Agent runner with your Apple developer team.
  process.exit(await setupIos());
} else if (cmd === 'pair') {
  // Pair a phone running Mobius Approve: approvals then go to it, and only answers signed by its key count.
  const ph = await import('./policy/phone.ts');
  const { confirmDeviceOwner } = await import('./policy/policy.ts');
  if (process.argv[3] === 'list') { for (const p of ph.pairedPhones()) say(`${p.name}  ${ph.fingerprint(p.pub)}  paired ${p.paired_at}`); process.exit(0); }
  if (process.argv[3] === 'remove') { ph.savePhones([]); say('All phones unpaired. Approvals go back to the Mac dialog (or `mobius phone`).'); process.exit(0); }
  // A person must be at this terminal: an agent running commands has no TTY to answer the prompt below.
  if (!process.stdin.isTTY) { say('Run `mobius pair` yourself in a terminal: pairing needs a person at the keyboard.'); process.exit(2); }
  const base = (process.env.MOBIUS_NTFY_URL ?? 'https://ntfy.sh').replace(/\/$/, '');
  const code = ph.pairingCode();
  say(`Pair a phone with Mobius Approve\n\n  1. Install the "ntfy" app and Mobius Approve on the phone.\n  2. In Mobius Approve, tap Pair and enter this code:\n\n         ${code}\n${base !== 'https://ntfy.sh' ? `     (server: ${base})\n` : ''}\nWaiting for the phone (5 minutes)...`);
  const phone = await ph.waitForPhone(base, code, 300);
  if (!phone) { say('No phone answered. Run `mobius pair` again.'); process.exit(1); }
  const fp = ph.fingerprint(phone.pub);
  say(`\n"${phone.name}" wants to approve your agent's actions.\nKey fingerprint: ${fp}\nCheck the phone shows exactly the same fingerprint.`);
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const yes = /^y(es)?$/i.test((await rl.question('Pair this phone? [y/N] ')).trim());
  rl.close();
  if (!yes) { say('Not paired.'); process.exit(1); }
  if (process.platform === 'darwin' && !(await confirmDeviceOwner(`pair "${phone.name}" to approve AI agent actions`))) { say('Touch ID / password not confirmed. Not paired.'); process.exit(1); }
  const topic = ph.newPhoneTopic();
  if (!(await ph.confirmPairing(base, code, topic))) { say('Could not reach the phone. Not paired.'); process.exit(1); }
  ph.savePhones([...ph.pairedPhones().filter(p => p.pub !== phone.pub), { name: phone.name, pub: phone.pub, topic, base, paired_at: new Date().toISOString() }]);
  say(`✓ Paired "${phone.name}" (${fp}). Approvals now go to the phone; only answers signed by it count.\n  Restart your agent so Mobius picks it up. \`mobius pair list\` / \`mobius pair remove\`.`);
  process.exit(0);
} else if (cmd === 'phone') {
  // Approvals on your phone through ntfy: a random topic only your phone subscribes to, then one test approval.
  if (process.argv[3] === 'off') { rmSync(ntfyTopicFile(), { force: true }); say('Phone approvals off: approvals go back to the Mac dialog.'); process.exit(0); }
  say('Deprecated: ntfy approvals are not signed, so anything that can read ~/.mobius on this computer could answer one. Use `mobius pair` with the Mobius Approve app instead.\n');
  const base = (process.env.MOBIUS_NTFY_URL ?? 'https://ntfy.sh').replace(/\/$/, '');
  const topic = existsSync(ntfyTopicFile()) ? readFileSync(ntfyTopicFile(), 'utf8').trim() : `mobius-${randomBytes(18).toString('base64url')}`;
  writeFileSync(ntfyTopicFile(), topic + '\n', { mode: 0o600 });
  say(`Approve Mobius actions from your phone:\n\n  1. Install the free "ntfy" app (App Store / Google Play).\n  2. Subscribe to this topic (keep it secret: anyone with it can answer):\n\n       ${topic}${base !== 'https://ntfy.sh' ? `\n       on server ${base}` : ''}\n\n     or open ${base}/${topic} on the phone.\n  3. Restart your agent so Mobius picks it up.\n\nSending a test approval now; tap Approve on the phone (2 minutes)...`);
  const r = await new NtfyApprover(topic, base, process.env.MOBIUS_NTFY_TOKEN).request({ id: 'test', device_id: 'test', app: null, tool: 'test', summary: 'Test from `mobius phone`: tap Approve', reason: 'checking phone approvals work' }, 120);
  say(r === 'approved' ? '✓ Phone approvals work. `mobius phone off` switches back to the Mac dialog.' : `✗ No approval received (${r}). Check the subscription, then run \`mobius phone\` again.`);
  process.exit(r === 'approved' ? 0 : 1);
} else if (cmd === 'stop') {
  // Kill switch: every running Mobius refuses state-changing actions until `mobius resume`.
  writeFileSync(killSwitchPath(), new Date().toISOString());
  process.stdout.write('Kill switch engaged: all agent actions are stopped. Run `mobius resume` to allow them again.\n');
} else if (cmd === 'resume') {
  rmSync(killSwitchPath(), { force: true });
  process.stdout.write('Kill switch released.\n');
} else if (cmd === 'test') {
  // Plain-English tests from the command line or CI: each goal is run by Claude Code (headless) with Mobius attached;
  // Mobius records the evidence and the verdict. Exit 0 only if every test passes.
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { readdirSync } = await import('node:fs');
  const argv = process.argv.slice(3);
  const opt = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const valued = new Set(['--app', '--device', '--name', '--model', '--out', '--max-minutes']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1] ?? ''));
  if (!positional.length) { say('Usage: mobius test "<goal>" [--app id] [--device id] [--name n]   or   mobius test tests.json\n  tests.json: [{"name": "...", "goal": "...", "app": "...", "device": "..."}]  (or a .txt file: one goal per line)\n  --approve-on-emulator  approvals answer yes on emulators/simulators (never on real phones); default in CI: no\n  --model m  --out dir (default ./mobius-results)'); process.exit(2); }
  type T = { name?: string; goal: string; app?: string; device?: string };
  let tests: T[];
  const first = positional[0]!;
  if (existsSync(first) && first.endsWith('.json')) tests = JSON.parse(readFileSync(first, 'utf8'));
  else if (existsSync(first)) tests = readFileSync(first, 'utf8').split('\n').map(l => l.replace(/^\s*[-*]\s*/, '').trim()).filter(l => l && !l.startsWith('#')).map(goal => ({ goal }));
  else tests = [{ goal: positional.join(' '), name: opt('--name'), app: opt('--app'), device: opt('--device') }];
  if (!spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout) { say('mobius test runs each goal with Claude Code. Install it: npm i -g @anthropic-ai/claude-code (and set ANTHROPIC_API_KEY in CI).'); process.exit(2); }
  const out = opt('--out') ?? 'mobius-results';
  mkdirSync(out, { recursive: true });
  const outAbs = (await import('node:path')).resolve(out);
  const cfg = pathJoin(outAbs, '.mcp.json');
  const env: Record<string, string> = { MOBIUS_OUTPUT_DIR: outAbs, ...(argv.includes('--approve-on-emulator') ? { MOBIUS_TEST_APPROVAL: 'approved' } : process.env.CI ? { MOBIUS_TEST_APPROVAL: 'rejected' } : {}) };
  for (const k of ['MOBIUS_DRIVER_BIN', 'MOBIUS_HOME', 'MOBIUS_POLICY', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'PATH', 'HOME']) if (process.env[k]) env[k] = process.env[k]!;
  writeFileSync(cfg, JSON.stringify({ mcpServers: { mobius: { command: process.execPath, args: [fileURLToPath(import.meta.url), 'mcp'], env } } }, null, 2));
  const results: { name: string; verdict: string; report?: string; junit?: string }[] = [];
  for (const [i, t] of tests.entries()) {
    const name = t.name ?? (t.goal.length > 60 ? `${t.goal.slice(0, 57)}...` : t.goal);
    say(`\n▶ ${i + 1}/${tests.length} ${name}`);
    const before = new Set(existsSync(pathJoin(outAbs, 'tests')) ? readdirSync(pathJoin(outAbs, 'tests')) : []);
    const prompt = `Run a test with Mobius${t.device ? ` on device ${t.device}` : ''}${t.app ? ` against ${t.app}` : ''}.\nName: ${name}\nGoal: ${t.goal}\n\n1. Call mobius_test_start with this name and goal.\n2. ${t.app ? `Launch ${t.app}, then do` : 'Do'} the steps like a user would (observe, one action, check the result).\n3. Verify each expected outcome with mobius_assert_on_screen.\n4. Call mobius_test_finish with passed true/false and a one-line summary. Then reply with just the verdict.\nDo not pay, send messages or change accounts unless the goal says so.`;
    const args = ['-p', prompt, '--mcp-config', cfg, '--strict-mcp-config', '--allowedTools', 'mcp__mobius', ...(opt('--model') ? ['--model', opt('--model')!] : [])];
    const r = spawnSync('claude', args, { stdio: ['ignore', 'inherit', 'inherit'], timeout: Number(opt('--max-minutes') ?? 15) * 60_000 });
    const fresh = (existsSync(pathJoin(outAbs, 'tests')) ? readdirSync(pathJoin(outAbs, 'tests')) : []).filter(f => f.endsWith('.json') && !before.has(f));
    const res = fresh.length ? JSON.parse(readFileSync(pathJoin(outAbs, 'tests', fresh.sort().at(-1)!), 'utf8')) : null;
    const verdict = res?.verdict ?? (r.error ? 'ERROR (timed out)' : 'ERROR (the agent did not finish the test)');
    const base = res ? pathJoin(outAbs, 'tests', fresh.sort().at(-1)!.replace(/\.json$/, '')) : undefined;
    results.push({ name, verdict, ...(base ? { report: `${base}.html`, junit: `${base}.xml` } : {}) });
    say(`${verdict === 'PASS' ? '✓' : '✗'} ${verdict}: ${name}${base ? `\n  ${base}.html` : ''}`);
  }
  // One JUnit file for CI: every testcase, failures for anything but PASS.
  const x = (v: string) => v.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const failed = results.filter(r => r.verdict !== 'PASS');
  writeFileSync(pathJoin(outAbs, 'junit.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="mobius" tests="${results.length}" failures="${failed.length}">\n${results.map(r => `  <testcase classname="mobius" name="${x(r.name)}">${r.verdict === 'PASS' ? '' : `<failure message="${x(r.verdict)}">${x(r.report ? `report: ${r.report}` : r.verdict)}</failure>`}</testcase>`).join('\n')}\n</testsuite>\n`);
  say(`\n${results.length - failed.length}/${results.length} passed · ${pathJoin(outAbs, 'junit.xml')}`);
  process.exit(failed.length ? 1 : 0);
} else if (cmd === 'compliance') {
  // Evidence that every money action an agent took had a human behind it (approval, or an approved grant within budget).
  const { compliancePack, complianceHtml } = await import('./observability/compliance.ts');
  const arg = (f: string) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : undefined; };
  const pack = compliancePack(new AuditLog(), { since: arg('--since'), threshold: arg('--threshold') ? Number(arg('--threshold')) : undefined });
  const base = arg('--out') ?? pathJoin(mobiusHome(), 'outputs', `compliance-${pack.generated.slice(0, 10)}`);
  mkdirSync(pathDirname(base), { recursive: true });
  writeFileSync(`${base}.html`, complianceHtml(pack), { mode: 0o600 });
  writeFileSync(`${base}.json`, JSON.stringify(pack, null, 2), { mode: 0o600 });
  const t = pack.totals;
  say(`${t.money_actions} money actions: ${t.human_approved} approved by a human, ${t.by_grant} inside approved grants, ${t.by_rule} by your policy rules, ${t.exceptions} exceptions, ${t.refused_or_blocked} refused/blocked. Log ${pack.log_verified ? 'verified' : 'FAILED verification'}.\n${base}.html\n${base}.json`);
  process.exit(t.exceptions || !pack.log_verified ? 1 : 0);
} else if (cmd === 'report') {
  // Shareable HTML report of one agent session (default: the latest) from the signed audit log.
  const { sessionReport } = await import('./observability/report.ts');
  const audit = new AuditLog();
  if (process.argv[3] === '--list') { for (const x of audit.sessions().slice(0, 20)) say(`${x.session_id}  ${x.started}  ${x.actions} actions`); process.exit(0); }
  const sid = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : undefined;
  const oi = process.argv.indexOf('--out');
  try {
    const { html, session_id } = sessionReport(audit, sid);
    const out = oi > 0 && process.argv[oi + 1] ? process.argv[oi + 1]! : pathJoin(mobiusHome(), 'outputs', `session-${session_id}.html`);
    mkdirSync(pathDirname(out), { recursive: true });
    writeFileSync(out, html, { mode: 0o600 });
    say(`Report for ${session_id}: ${out}`);
  } catch (e) { say((e as Error).message); process.exit(1); }
} else if (cmd === 'audit' && process.argv[3] === 'export') {
  process.stdout.write(new AuditLog().exportJsonl() + '\n');
} else if (cmd === 'audit' && process.argv[3] === 'verify') {
  const r = new AuditLog().verify();
  process.stdout.write(r.ok ? `Audit log intact: ${r.rows} entries, chain and signatures verified${r.legacy_unsigned ? ` (${r.legacy_unsigned} older unsigned entries)` : ''}.\n` : `TAMPERED at ${r.broken_at}: ${r.reason} (${r.rows} entries).\n`);
  process.exit(r.ok ? 0 : 1);
} else if (cmd === 'audit') {
  process.stderr.write('Usage: mobius audit verify   check the chain and signatures\n       mobius audit export   print every entry as JSON lines\n');
  process.exit(2);
} else if (cmd === 'upgrade') {
  process.stdout.write(`Pointing your agents at Mobius ${version()}\n\n`);
  const failed = await registerAgents(undefined, true);
  process.stdout.write(failed ? `\n${failed} client${failed > 1 ? 's' : ''} need a manual step (above).\n` : '\nDone. Restart your agent to use it.\n');
  process.exit(failed ? 1 : 0);
} else if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  process.stdout.write(version() + '\n');
} else if (cmd === 'doctor') {
  // Checks everything a first run needs and says exactly how to fix what's missing.
  const problems = await checks();
  if (jsonOut) { process.stdout.write(JSON.stringify({ version: version(), ok: !problems, problems, checks: jsonOut }, null, 2) + '\n'); process.exit(problems ? 1 : 0); }
  process.stdout.write(problems ? `\n${problems} thing${problems > 1 ? 's' : ''} to fix.\n` : '\nAll good. Add Mobius to your agents: npx -y @anuraghq/mobius init\n');
  process.exit(problems ? 1 : 0);
} else if (cmd === 'init' || cmd === 'install') {
  // Zero-friction onboarding: check the machine, build the iOS runner if needed, and register Mobius with the agents
  // installed here (Claude Code, Cursor, Claude Desktop). Safe to re-run; existing entries and files are kept.
  const flags = new Set(process.argv.slice(3));
  process.stdout.write(`Setting up Mobius ${version()}\n\n`);
  if (!flags.has('--no-install')) await installAdb();
  let problems = await checks({ quietTail: true });
  if (process.platform === 'darwin' && !flags.has('--no-ios') && !iosAgentReady() && hasXcode()) {
    process.stdout.write('\nBuilding the iOS runner (one time, about 2 minutes)...\n');
    const code = await setupIos();
    if (code === 0) problems = Math.max(0, problems - 1);
  }
  const argv = process.argv.slice(3);
  const ci = argv.indexOf('--clients');
  const only = ci >= 0 && argv[ci + 1] ? new Set(argv[ci + 1]!.split(',').map(x => x.trim()).filter(Boolean)) : undefined;
  let manual = 0;
  if (!flags.has('--no-agents')) { process.stdout.write('\nAgents\n'); manual = await registerAgents(only); }
  process.stdout.write(problems
    ? `\n${problems} thing${problems > 1 ? 's' : ''} still to fix (see above). Re-run "npx -y @anuraghq/mobius init" after fixing.\n`
    : `\nReady${manual ? ` (${manual} client${manual > 1 ? 's need' : ' needs'} a manual step above)` : ''}. Restart your agent, then ask it: "What devices are connected?"\n`);
  process.exit(problems ? 1 : 0);
} else if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  process.stdout.write(HELP);
} else {
  process.stderr.write(`mobius: unknown command "${cmd}"\n\n${HELP}`);
  process.exit(2);
}
