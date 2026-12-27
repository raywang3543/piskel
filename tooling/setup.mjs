import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { manage, root } from './profiles.mjs';

export { root };

function needsBuild() {
  const dir = join(root, 'dest/prod');
  const index = join(dir, 'index.html');
  const built = statSync(index, { throwIfNoEntry: false });
  if (!built?.size) return true;
  const version = readFileSync(index, 'utf8').match(/const version = "([-0-9]+)"/)?.[1];
  if (!version || !existsSync(join(dir, 'css/piskel-style-packaged' + version + '.css')) ||
      !existsSync(join(dir, 'js/piskel-packaged-min' + version + '.js'))) return true;
  const inputs = ['pnpm-lock.yaml', 'package.json', 'vite.config.js', 'tsconfig.json', 'tooling/build/package.json'];
  for (const folder of ['src', 'vite-plugins', 'scripts']) {
    inputs.push(folder, ...readdirSync(join(root, folder), { recursive: true }).map(p => join(folder, p)));
  }
  return inputs.some(p => statSync(join(root, p)).mtimeMs > built.mtimeMs);
}

export function setup(mode, name = 'build:editor') {
  const release = { release: 'copy-to-piskel-website.js', 'release-piskel-web': 'copy-to-piskel-web.js' };
  const copy = Object.hasOwn(release, name) && release[name];
  manage(mode, {
    script: 'internal:' + (copy ? 'build:editor' : name),
    stale: needsBuild,
    after: copy ? () => execFileSync(process.execPath, [join(root, 'bin', copy), ...process.argv.slice(4)],
      { cwd: root, stdio: 'inherit' }) : undefined,
  });
}

if (import.meta.main) setup(process.argv[2], process.argv[3]);
