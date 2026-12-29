// Packs what is attached to a release, from the build in dist: node scripts/release-file.mjs [folder]
// Not from this folder itself: package.json builds the package for whoever installs it straight from Git, and
// npm 11 and 12 would warn of that script at every installation, although nothing would run it.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = join(import.meta.dirname, '..');
const { scripts, devDependencies, ...published } = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8'),
);
const folder = mkdtempSync(join(tmpdir(), 'flowcore-release-'));
try {
  for (const name of [...published.files, 'README.md', 'LICENSE']) {
    cpSync(join(root, name), join(folder, name), { recursive: true });
  }
  writeFileSync(join(folder, 'package.json'), `${JSON.stringify(published, null, 2)}\n`);
  const { status } = spawnSync(`npm pack --pack-destination "${resolve(process.argv[2] ?? root)}"`, {
    cwd: folder,
    shell: true,
    stdio: 'inherit',
  });
  process.exitCode = status ?? 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
