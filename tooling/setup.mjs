// Bootstrap with Node built-ins only. MCP reserves stdout for protocol messages.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../package.json' with { type: 'json' };
import build from './build/package.json' with { type: 'json' };
import test from './test/package.json' with { type: 'json' };

export const root = fileURLToPath(new URL('../', import.meta.url));
const modules = join(root, 'node_modules');
const lock = join(root, '.piskel-setup.lock');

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

function installed(deps) {
  return Object.entries(deps).every(([name, version]) => {
    const path = join(modules, name, 'package.json');
    return existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).version === version;
  });
}

function runtimeReady() {
  return installed(app.dependencies) && existsSync(join(modules, 'electron/shared-runtime.cjs'));
}

function ensureTools(dev) {
  if (runtimeReady() && installed(build.devDependencies) && (!dev || installed(test.devDependencies))) return;
  const filters = dev ? ['--filter=*'] : ['--filter=piskel', '--filter=@piskel/build'];
  pnpm(...filters, 'install', '--frozen-lockfile', '--prefer-offline', '--prod=false');
}

function runtimeOnly() {
  // A filtered install alone leaves old packages in pnpm's local virtual store.
  // Prune all workspace devDependencies, then restore normal install flags.
  const flags = ['--config.confirm-modules-purge=false', '--frozen-lockfile', '--prefer-offline'];
  pnpm('--filter=*', 'install', '--prod', '--config.modules-cache-max-age=0', ...flags);
  pnpm('install', ...flags);
  for (const name of ['.vite', '.vite-temp', '.vitest-cache']) {
    rmSync(join(modules, name), { recursive: true, force: true });
  }
}

function compile() {
  const temporary = !existsSync(join(modules, 'vite')) && !existsSync(join(modules, 'vitest'));
  ensureTools(false);
  try {
    pnpm('run', 'build:editor');
  } finally {
    if (temporary) runtimeOnly();
  }
}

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

export function setup(mode) {
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw new Error('Piskel requires Node.js 24 or newer.');
  if (mode === 'prepare' && !existsSync(lock) && runtimeReady() && !needsBuild()) return;
  exclusive(() => {
    switch (mode) {
      case 'runtime': return runtimeOnly();
      case 'build': return ensureTools(false);
      case 'dev': return ensureTools(true);
      case 'compile': return compile();
      case 'prepare':
        if (needsBuild()) compile();
        else if (!runtimeReady()) pnpm('install', '--frozen-lockfile', '--prefer-offline');
        return;
      default: throw new Error('Unknown Piskel setup mode: ' + mode);
    }
  });
}

if (import.meta.main) setup(process.argv[2]);
