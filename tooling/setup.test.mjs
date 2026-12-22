import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { root } from './setup.mjs';

const execute = promisify(execFile);

test('cold launches share one build and restore the selected dependency set', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piskel setup '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  for (const name of [
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patches', 'tooling',
    'scripts', 'src', 'vite-plugins', 'vite.config.js', 'tsconfig.json',
  ]) {
    cpSync(join(root, name), join(dir, name), {
      recursive: true,
      filter: path => basename(path) !== 'node_modules',
    });
  }
  const lockfile = join(dir, 'pnpm-lock.yaml');
  const before = readFileSync(lockfile);
  const index = join(dir, 'dest/prod/index.html');
  const modules = join(dir, 'node_modules');
  const run = async mode => {
    const { stdout, stderr } = await execute(process.execPath, [join(dir, 'tooling/setup.mjs'), mode], {
      cwd: dir, timeout: 180000,
    });
    assert.equal(stdout, '', 'setup must leave MCP stdout clean');
    return stderr;
  };
  function checkProfile(build, dev) {
    assert.ok(existsSync(join(modules, 'electron/shared-runtime.cjs')));
    assert.ok(existsSync(join(modules, '@modelcontextprotocol/server')));
    assert.equal(existsSync(join(modules, 'vite')), build);
    assert.equal(existsSync(join(modules, 'vitest')), dev);
    const store = readdirSync(join(modules, '.pnpm'));
    assert.equal(store.some(name => name.startsWith('typescript@')), build);
    assert.equal(store.some(name => name.startsWith('png-ts@')), dev);
    assert.ok(!store.some(name => name.startsWith('nw-builder@')));
  }

  const logs = await Promise.all([run('prepare'), run('prepare')]);
  assert.equal(logs.filter(log => log.includes('build:editor')).length, 1);
  checkProfile(false, false);
  const first = statSync(index).mtimeMs;
  await run('prepare');
  assert.equal(statSync(index).mtimeMs, first);
  utimesSync(join(dir, 'src/index.html'), new Date(), new Date());
  await run('prepare');
  assert.ok(statSync(index).mtimeMs > first);
  checkProfile(false, false);

  await run('build');
  checkProfile(true, false);
  rmSync(join(dir, 'dest/prod/js'), { recursive: true });
  await run('prepare');
  assert.ok(existsSync(join(dir, 'dest/prod/js')));
  checkProfile(true, false);
  await run('dev');
  checkProfile(true, true);
  mkdirSync(join(modules, '.vite/vitest'), { recursive: true });
  await run('runtime');
  checkProfile(false, false);
  assert.ok(!existsSync(join(modules, '.vite')));
  assert.deepEqual(readFileSync(lockfile), before);
  assert.ok(!existsSync(join(dir, '.piskel-setup.lock')));
});
