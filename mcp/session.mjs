import { _electron } from 'playwright-core';
import { root, prepare } from '../launch.mjs';
import { edit } from './editor.mjs';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';

export class Session {
  #instance;
  #profile;
  #page;
  #web;
  #queue = Promise.resolve();
  run(operation) {
    const task = this.#queue.then(operation);
    this.#queue = task.catch(() => {});
    return task;
  }
  async page() {
    if (this.#page && !this.#page.isClosed()) return this.#page;
    prepare();
    this.#web =
      process.env.PISKEL_HEADLESS === '1' ||
      (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
    try {
      if (this.#web) {
        const { chromium } = await import('playwright');
        this.#instance = await chromium.launch({ headless: true });
        this.#page = await this.#instance.newPage({ viewport: { width: 1400, height: 920 } });
        const { serve } = await import('../scripts/serve.js');
        const server = serve(0, false, true);
        try {
          await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
          await this.#page.goto('http://127.0.0.1:' + server.address().port + '/');
        } finally {
          server.close();
        }
      } else {
        const { default: electron } = await import('electron');
        this.#profile = await mkdtemp(join(tmpdir(), 'piskel-session-'));
        const env = { ...process.env, PISKEL_SESSION_PATH: this.#profile };
        delete env.ELECTRON_RUN_AS_NODE;
        this.#instance = await _electron.launch({
          executablePath: electron,
          cwd: root,
          env,
          args: [join(root, 'electron/main.cjs'), '--mcp-session'],
          timeout: 20000,
        });
        this.#page = await this.#instance.firstWindow({ timeout: 10000 });
      }
      await this.#page.waitForFunction(
        () => window.pskl?.app?.drawingLoop && !document.querySelector('#loading-mask'),
        null,
        { timeout: 10000 },
      );
      return this.#page;
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async edit(command, args = {}) {
    const page = await this.page();
    return page.evaluate(edit, { command, args });
  }
  async window(visible) {
    await this.page();
    if (this.#web) throw new Error('Editor window unavailable in headless mode');
    return this.#instance.evaluate(({ BrowserWindow, app }, visible) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === 'piskel://app/');
      if (visible) {
        app.dock?.show();
        win.show();
        win.focus();
      } else {
        win.hide();
        app.dock?.hide();
      }
      return { visible: win.isVisible() };
    }, visible);
  }
  async close() {
    const instance = this.#instance;
    this.#page = this.#instance = undefined;
    if (instance && this.#web) await instance.close();
    else if (instance) {
      const child = instance.process();
      if (child.exitCode === null && !child.signalCode) {
        const exit = once(child, 'exit');
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
        try {
          await instance.evaluate(({ app }) => app.exit(0)).catch(() => child.kill());
          await exit;
        } finally {
          clearTimeout(timer);
        }
      }
    }
    if (this.#profile) await rm(this.#profile, { recursive: true, force: true, maxRetries: 5 });
    this.#profile = undefined;
  }
}
