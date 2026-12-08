// npm test on any OS: a fresh MOBIUS_HOME and the test files found by Node, not by a POSIX shell (cmd.exe has no mktemp or globs).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const files = readdirSync('packages').flatMap(p => { try { return readdirSync(join('packages', p, 'test')).filter(f => f.endsWith('.test.ts')).map(f => join('packages', p, 'test', f)); } catch { return []; } });
const env = { ...process.env, MOBIUS_TOOLS: 'full', MOBIUS_HOME: mkdtempSync(join(tmpdir(), 'mobius-test-')) };
process.exit(spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env }).status ?? 1);
