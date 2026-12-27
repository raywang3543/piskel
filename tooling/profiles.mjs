// Standalone copy of Piskel's pnpm profile manager. Keep MCP stdout clean.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import app from '../package.json' with { type: 'json' };

export const root = resolve(import.meta.dirname, '..');
const modules = join(root, 'node_modules');
const selection = join(modules, '.tool-profile');
const lock = join(root, '.' + app.name + '-setup.lock');
const flags = ['--frozen-lockfile', '--prefer-offline', '--config.confirm-modules-purge=false'];

function pnpm(...args) {
  const result = spawnSync('pnpm', args, {
    cwd: root,
    shell: process.platform === 'win32',
    stdio: ['ignore', 2, 2],
  });
  if (result.error || result.status !== 0)
    throw result.error || new Error('pnpm ' + args.join(' ') + ' failed');
}

// Serialize simultaneous cold launches (including independent MCP clients).
function exclusive(task) {
  const until = Date.now() + 300_000;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const owner = Number(readFileSync(lock, 'utf8'));
        if (owner > 0) process.kill(owner, 0);
        else if (Date.now() - statSync(lock).mtimeMs > 30000) unlinkSync(lock);
      } catch (err) {
        if (err.code === 'ESRCH') {
          try { unlinkSync(lock); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        } else if (!['EPERM', 'ENOENT'].includes(err.code)) throw err;
      }
      if (Date.now() >= until) throw new Error('Timed out waiting for ' + lock);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return task();
  } finally {
    unlinkSync(lock);
  }
}

function runtimeReady() {
  const installed = statSync(join(modules, '.modules.yaml'), { throwIfNoEntry: false });
  if (!installed || statSync(join(root, 'pnpm-lock.yaml')).mtimeMs > installed.mtimeMs) return false;
  return existsSync(join(modules, 'electron/shared-runtime.cjs')) &&
    Object.entries({ ...app.dependencies, ...app.devDependencies }).every(([name, spec]) => {
      const path = join(modules, name, 'package.json');
      if (!existsSync(path)) return false;
      return !/^\d/.test(spec) || JSON.parse(readFileSync(path, 'utf8')).version === spec;
    });
}

// Verify both HTML and its bundled entry files before reusing a build.
export function stale(index, inputs, outputs = []) {
  const file = join(root, index);
  const built = statSync(file, { throwIfNoEntry: false });
  if (!built?.size) return true;
  for (const output of [index, ...outputs]) {
    const path = join(root, output);
    if (!statSync(path, { throwIfNoEntry: false })?.size) return true;
    if (!output.endsWith('.html')) continue;
    const html = readFileSync(path, 'utf8');
    for (const [, asset] of html.matchAll(/(?:src|href)=["'](?:\.?\/)?(assets\/[^"'?#]+\.(?:js|css))["']/g)) {
      if (!existsSync(resolve(path, '..', asset))) return true;
    }
  }
  function newer(path) {
    const info = statSync(path, { throwIfNoEntry: false });
    return !info || info.mtimeMs > built.mtimeMs ||
      (info.isDirectory() && readdirSync(path).some(name => newer(join(path, name))));
  }
  return ['pnpm-lock.yaml', 'package.json', ...inputs].some(path => newer(join(root, path)));
}

function runtimeOnly(caches) {
  // Filtered installs alone leave obsolete entries in the virtual store.
  rmSync(selection, { force: true });
  pnpm('--filter=*', 'install', '--prod', '--config.modules-cache-max-age=0', ...flags);
  pnpm('install', '--prod=false', ...flags);
  for (const name of ['node_modules/.vite', 'node_modules/.vite-temp', 'node_modules/.vitest-cache', ...caches]) {
    rmSync(join(root, name), { recursive: true, force: true });
  }
}

export function manage(mode, target, options = {}) {
  if (process.versions.node.split('.')[0] !== '24') throw new Error((app.productName || app.name) + ' requires Node.js 24.');
  const { build = ['.', './tooling/build'], dev = ['*'], caches = [] } = options;
  function install(filters) {
    pnpm(...filters.map(name => '--filter=' + name), 'install', '--prod=false', ...flags);
  }
  if (!existsSync(lock) && (mode === 'ensure' || mode === 'prepare') && runtimeReady() &&
      (mode === 'ensure' || !target.stale())) return;
  exclusive(() => {
    if (mode === 'runtime') return runtimeOnly(caches);
    const selected = existsSync(selection) ? readFileSync(selection, 'utf8') : 'runtime';
    if (mode === 'dev' || mode === 'build') {
      const profile = selected === 'dev' ? 'dev' : mode;
      install(profile === 'dev' ? dev : target?.filters || build);
      writeFileSync(selection, profile);
      return;
    }
    if (mode === 'ensure' || (mode === 'prepare' && !target.stale())) {
      if (!runtimeReady()) pnpm('install', '--prod=false', ...flags);
      return;
    }
    if (!['compile', 'prepare'].includes(mode) || !target?.script.startsWith('internal:') ||
        !Object.hasOwn(app.scripts, target.script)) throw new Error('Unknown build target: ' + target?.script);
    try {
      install(selected === 'dev' || target.dev ? dev : target.filters || build);
      pnpm('run', target.script);
      target.after?.();
    } finally {
      if (selected === 'runtime') runtimeOnly(caches);
      else if (selected === 'build' && target.dev) {
        runtimeOnly(caches);
        install(build);
        writeFileSync(selection, 'build');
      }
    }
  });
}
