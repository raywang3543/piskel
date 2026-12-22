import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from '@playwright/test';
import { _electron } from 'playwright-core';
import electron from 'electron';
import { root, prepare } from '../launch.mjs';

const windows = process.platform === 'win32';
const script = (name) => join(root, 'start-' + name + (windows ? '.bat' : '.sh'));
const launchOptions = { shell: windows, cwd: tmpdir(), timeout: 20000 };
prepare();

test('portable launchers resolve from a different working directory', () => {
  for (const name of ['client', 'service']) {
    const run = spawnSync(script(name), ['--help'], launchOptions);
    assert.equal(run.status, 0, run.stderr.toString());
    assert.match(run.stdout.toString(), /Usage/);
  }
  assert.notEqual(spawnSync(script('service'), ['65536'], launchOptions).status, 0);
});

async function editor(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForFunction(
    () => window.pskl?.app.drawingLoop && !document.querySelector('#loading-mask'),
    null,
    { timeout: 10000 },
  );
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.locator('#drawing-canvas-container').click();
  await page.keyboard.press('n');
  const state = await page.evaluate(() => {
    const c = window.pskl.app.piskelController;
    return [
      c.getFrameCount(),
      c
        .getLayerAt(0)
        .getFrameAt(0)
        .getPixels()
        .some((v) => v !== 0),
    ];
  });
  assert.deepEqual(state, [2, true]);
  assert.deepEqual(errors, []);
}

test('web launcher, port collision, editor and path boundaries', async () => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(script('service'), [String(port)], launchOptions);
  try {
    const url = 'http://127.0.0.1:' + port;
    const [log] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    assert.ok(log.toString().includes(url), log.toString());
    assert.equal((await fetch(url + '/package.json')).status, 404);
    assert.equal((await fetch(url + '/%2e%2e%2f%2e%2e%2fpackage.json')).status, 404);
    assert.equal((await fetch(url + '/%zz')).status, 400);
    const busy = spawnSync(script('service'), [String(port)], launchOptions);
    assert.notEqual(busy.status, 0);
    assert.match(busy.stderr.toString(), /EADDRINUSE/);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(url);
      await editor(page);
    } finally {
      await browser.close();
    }
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      if (windows) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
      else child.kill();
      await exit;
    }
  }
});

test('Electron local protocol, sandbox, drawing, preview, new window', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'piskel-client-test-'));
  const desktop = await _electron.launch({
    executablePath: electron,
    args: [join(root, 'electron/main.cjs'), '--user-data-dir=' + profile],
    cwd: tmpdir(),
    timeout: 20000,
  });
  try {
    const page = await desktop.firstWindow({ timeout: 10000 });
    await editor(page);
    assert.equal(page.url(), 'piskel://app/');
    assert.equal(await page.evaluate(async () => (await fetch('/package.json')).status), 404);
    const popup = desktop.waitForEvent('window', { timeout: 5000 });
    await page.evaluate(() => window.pskl.app.previewController.openPopupPreview());
    const preview = await popup;
    await preview.waitForFunction(() => document.title === 'Piskel - preview', null, { timeout: 5000 });
    await preview.close();
    const next = desktop.waitForEvent('window', { timeout: 5000 });
    await page.locator('.new-piskel-desktop').click();
    await (await next).waitForFunction(() => window.pskl?.app?.historyService, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.pskl.app.piskelController.getFrameCount()), 2);
  } finally {
    const exit = once(desktop.process(), 'exit');
    await desktop.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await exit;
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
