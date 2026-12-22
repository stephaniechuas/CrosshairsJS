// Stages every package under packages/ on npm with `npm stage publish`.
// pnpm turns workspace:* into real versions when it packs, but npm does not,
// so this rewrites those ranges to the exact workspace version first (CI checkout only).
// Pass --dry-run to check without staging anything.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dryRun = process.argv.includes('--dry-run');
const dirs = readdirSync('packages').map((d) => join('packages', d));
const manifests = new Map(dirs.map((d) => [d, JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'))]));
const versions = new Map([...manifests.values()].map((m) => [m.name, m.version]));

for (const [dir, pkg] of manifests) {
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (!range.startsWith('workspace:')) continue;
      if (!versions.has(name)) throw new Error(`${pkg.name}: ${name} is not a workspace package`);
      pkg[field][name] = versions.get(name);
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
}

// Packages with fewer workspace dependencies go first (runtime before cli).
const workspaceDeps = (dir) => Object.keys(manifests.get(dir).dependencies ?? {}).filter((n) => versions.has(n)).length;
const order = [...manifests.keys()].sort((a, b) => workspaceDeps(a) - workspaceDeps(b));

for (const dir of order) {
  const { name, version } = manifests.get(dir);
  console.log(`\n== ${dryRun ? 'Checking' : 'Staging'} ${name}@${version}`);
  execFileSync('npm', ['stage', 'publish', '--access', 'public', ...(dryRun ? ['--dry-run'] : [])], { cwd: dir, stdio: 'inherit' });
}
