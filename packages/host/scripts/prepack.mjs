// Packs what `npx @anuraghq/mobius` needs: the README (links made absolute for the npm page), LICENSE and the iOS runner
// setup. The device driver ships separately, one npm package per platform (scripts/driver-package.mjs), installed as an
// optional dependency; .github/workflows/release.yml publishes those first and adds them to optionalDependencies.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
const repo = '../..';
const gh = 'https://github.com/Anu-Code07/mobius', raw = 'https://raw.githubusercontent.com/Anu-Code07/mobius/main';
if (process.env.npm_command === 'publish' && !JSON.parse(readFileSync('package.json', 'utf8')).optionalDependencies)
  throw new Error('No driver packages in optionalDependencies: publish through .github/workflows/release.yml');
const readme = readFileSync(`${repo}/README.md`, 'utf8')
  .replace(/src="(?!https?:)([^"]+)"/g, (_, p) => `src="${raw}/${p}"`)
  .replace(/\]\((?!https?:|#|mailto:)([^)]+)\)/g, (_, p) => `](${gh}/blob/main/${p})`);
writeFileSync('README.md', readme);
cpSync(`${repo}/LICENSE`, 'LICENSE');
cpSync(`${repo}/drivers/mobiusagent-driver/ios-agent`, 'ios-agent', { recursive: true });
console.log('packed README, LICENSE, ios-agent');
