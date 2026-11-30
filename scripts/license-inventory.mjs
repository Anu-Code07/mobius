// Writes docs/LICENSES.md: every third-party dependency Mobius ships, with its license, for due diligence.
// Sources: the npm package's production dependency tree, the Rust driver's resolved crates (cargo metadata), and the
// Flutter packages' lockfiles (license text detected from the pub cache). Copyleft or unknown licenses are flagged.
//   node scripts/license-inventory.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
// Reviewed: why a flagged package is acceptable. Shown next to it in the report.
const REVIEWED = {
  dbus: 'MPL-2.0 (file-level copyleft, used unmodified). Pulled in only by the Linux desktop plugins; not compiled into the iOS or Android app.',
  gtk: 'MPL-2.0 (file-level copyleft, used unmodified). Linux desktop plugin only; not in the iOS or Android app.',
};
const FLAG = /\b(A?GPL|LGPL|MPL|EPL|CDDL|SSPL|BUSL|Commons Clause|UNLICENSED|UNKNOWN)\b/i;

// ---- npm: production dependencies of @anuraghq/mobius ----
function npmDeps() {
  const tree = JSON.parse(execFileSync('npm', ['ls', '--omit=dev', '--all', '--json', '-w', 'packages/host'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }));
  const seen = new Map();
  const walk = deps => {
    for (const [name, d] of Object.entries(deps ?? {})) {
      if (!d.version) continue; // an optional peer that isn't installed isn't shipped
      const key = `${name}@${d.version}`;
      if (seen.has(key)) continue;
      let license = 'UNKNOWN';
      for (const dir of [join(root, 'node_modules', name), join(root, 'packages/host/node_modules', name)]) {
        if (existsSync(join(dir, 'package.json'))) { const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); license = typeof p.license === 'string' ? p.license : p.license?.type ?? (p.licenses?.map(l => l.type).join(' OR ') || 'UNKNOWN'); break; }
      }
      seen.set(key, { name, version: d.version, license });
      walk(d.dependencies);
    }
  };
  const ws = tree.dependencies?.['@anuraghq/mobius'] ?? Object.values(tree.dependencies ?? {})[0];
  walk(ws?.dependencies);
  return [...seen.values()];
}

// ---- Rust: crates the driver actually builds (normal dependencies) ----
function rustDeps() {
  const m = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--manifest-path', join(root, 'drivers/mobiusagent-driver/Cargo.toml')], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  const byId = new Map(m.packages.map(p => [p.id, p]));
  const nodes = new Map(m.resolve.nodes.map(n => [n.id, n]));
  const out = new Map();
  const stack = [m.resolve.root];
  while (stack.length) {
    const n = nodes.get(stack.pop());
    for (const d of n?.deps ?? []) {
      if (!d.dep_kinds.some(k => k.kind === null)) continue; // skip dev/build-only
      if (out.has(d.pkg)) continue;
      const p = byId.get(d.pkg);
      out.set(d.pkg, { name: p.name, version: p.version, license: p.license ?? (p.license_file ? `see ${p.license_file}` : 'UNKNOWN') });
      stack.push(d.pkg);
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Flutter / Dart: packages in a lockfile (main dependencies, direct and transitive) ----
function detect(text) {
  if (/Apache License[\s\S]{0,200}Version 2\.0/i.test(text)) return 'Apache-2.0';
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT';
  if (/Redistribution and use in source and binary forms/i.test(text)) return /Neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  if (/Mozilla Public License/i.test(text)) return 'MPL-2.0';
  if (/GNU (LESSER|LIBRARY) GENERAL PUBLIC/i.test(text)) return 'LGPL';
  if (/GNU GENERAL PUBLIC/i.test(text)) return 'GPL';
  if (/SIL OPEN FONT LICENSE/i.test(text)) return 'OFL-1.1';
  return 'UNKNOWN';
}
function dartDeps(lockPath) {
  const lock = readFileSync(lockPath, 'utf8');
  const out = [];
  const re = /^ {2}(\S+):\n(?:\s{4}.*\n)*?\s{4}dependency: "?([\w ]+)"?\n(?:\s{4}.*\n)*?\s{4}source: (\w+)\n\s{4}version: "([^"]+)"/gm;
  for (const m of lock.matchAll(re)) {
    const [, name, kind, source, version] = m;
    if (kind.includes('dev')) continue;
    if (source === 'sdk') { out.push({ name, version: 'Flutter SDK', license: 'BSD-3-Clause' }); continue; }
    const dir = join(homedir(), '.pub-cache/hosted/pub.dev', `${name}-${version}`);
    const lic = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].map(f => join(dir, f)).find(existsSync);
    out.push({ name, version, license: lic ? detect(readFileSync(lic, 'utf8')) : 'UNKNOWN' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const sections = [
  ['npm package `@anuraghq/mobius` (production dependencies)', npmDeps()],
  ['Rust device driver `mobiusagent-driver`', rustDeps()],
  ['Mobius Approve (Flutter app)', dartDeps(join(root, 'apps/mobius_approve/pubspec.lock'))],
  ['`mobius_protect` (Flutter SDK)', existsSync(join(root, 'packages/mobius_protect/pubspec.lock')) ? dartDeps(join(root, 'packages/mobius_protect/pubspec.lock')) : []],
];
const all = sections.flatMap(([, d]) => d);
const flagged = all.filter(d => FLAG.test(d.license) && !/(MIT|Apache-2\.0|BSD)/.test(d.license.split(' OR ')[0]));
const open = flagged.filter(d => !REVIEWED[d.name]);
const count = list => Object.entries(list.reduce((m, d) => ((m[d.license] = (m[d.license] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} (${n})`).join(', ');
const table = list => `| Package | Version | License |\n|---|---|---|\n${list.map(d => `| ${d.name} | ${d.version} | ${FLAG.test(d.license) ? `**${d.license}**` : d.license} |`).join('\n')}`;

writeFileSync(join(root, 'docs/LICENSES.md'), `# Licenses

Generated by \`node scripts/license-inventory.mjs\` on ${new Date().toISOString().slice(0, 10)}. Re-run it after changing dependencies.

## Mobius's own components

| Component | License |
|---|---|
| Engine: MCP server, REST API, policy, approvals, audit (\`packages/host\`), npm \`@anuraghq/mobius\` | FSL-1.1-ALv2 ([LICENSE](../LICENSE)); each release becomes Apache-2.0 two years after it ships |
| Device driver (\`drivers/mobiusagent-driver\`) | FSL-1.1-ALv2 |
| Mobius Approve (\`apps/mobius_approve\`, [Anu-Code07/mobius-approve](https://github.com/Anu-Code07/mobius-approve)) | FSL-1.1-ALv2 |
| Protocol spec and JSON Schemas (\`docs/spec\`) | Apache-2.0 |
| Break Mobius benchmark (\`docs/benchmark\`, \`packages/host/bench\`) | Apache-2.0 |
| \`mobius_protect\` Flutter SDK (\`packages/mobius_protect\`) | Apache-2.0 |
| Releases 0.1.0 to 0.1.4 | Apache-2.0 (unchanged) |

## Bundled or downloaded third-party components (not package dependencies)

| Component | Where | License |
|---|---|---|
| WebDriverAgent (Appium), built and patched on the user's Mac by \`ios-agent/setup.sh\` | iPhone runner | BSD-3-Clause |
| Unbounded font (subset) | Mobius Approve, website | SIL Open Font License 1.1 |
| Flutter engine and framework | Mobius Approve | BSD-3-Clause |

## Summary

${sections.map(([t, d]) => `- **${t}:** ${d.length} packages. ${count(d) || 'none'}`).join('\n')}

${open.length ? `**Needs legal review (copyleft or unknown):** ${open.map(d => `${d.name}@${d.version} (${d.license})`).join(', ')}` : '**No unreviewed copyleft or unknown licenses** (checked for GPL, LGPL, AGPL, MPL, EPL, SSPL, BUSL, unknown).'}

${flagged.filter(d => REVIEWED[d.name]).map(d => `- Reviewed: **${d.name}@${d.version}**: ${REVIEWED[d.name]}`).join('\n')}

${sections.map(([t, d]) => `## ${t}\n\n${d.length ? table(d) : 'None.'}`).join('\n\n')}
`);
console.log(`docs/LICENSES.md: ${all.length} packages, ${flagged.length} flagged, ${open.length} unreviewed`);
if (open.length) process.exitCode = 1;
