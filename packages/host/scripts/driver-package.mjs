// Makes the npm package for one platform's device driver: node scripts/driver-package.mjs <os>-<cpu> <binary> <out dir>
// e.g. linux-x64 or win32-x64 (Android only: iOS needs a Mac) → @anuraghq/mobius-driver-linux-x64, installed by npm only on that platform (os/cpu fields).
// The Android helper (android-agent/mobius-agent.dex) is compiled into the binary; ios-agent ships in @anuraghq/mobius.
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const [target, binary, out] = process.argv.slice(2);
const [os, cpu] = target?.split('-') ?? [];
if (!os || !cpu || !binary || !out) throw new Error('usage: driver-package.mjs <os>-<cpu> <binary> <out dir>');
const host = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const exe = `mobiusagent-driver${os === 'win32' ? '.exe' : ''}`;
mkdirSync(`${out}/bin`, { recursive: true });
cpSync(binary, `${out}/bin/${exe}`);
chmodSync(`${out}/bin/${exe}`, 0o755);
cpSync(new URL('../../../LICENSE', import.meta.url), `${out}/LICENSE`);
writeFileSync(`${out}/package.json`, JSON.stringify({
  name: `@anuraghq/mobius-driver-${target}`, version: host.version,
  description: `Mobius device driver for ${target}. Installed by @anuraghq/mobius; not used on its own.`,
  license: host.license, repository: host.repository, os: [os], cpu: [cpu], files: ['bin', 'LICENSE'],
  publishConfig: { access: 'public' },
}, null, 2) + '\n');
console.log(`${out}: @anuraghq/mobius-driver-${target}@${host.version}`);
