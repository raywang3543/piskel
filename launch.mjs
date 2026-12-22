import { spawn } from 'node:child_process';
import { root, setup } from './tooling/setup.mjs';

export { root };
export function prepare() {
  setup('prepare');
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  const usage = mode === 'web' ? 'start-service [port] (default 7012)' : 'start-client';
  if (['-h', '--help'].includes(args[0])) {
    console.log('Usage: ' + usage);
  } else if (
    !['web', 'client'].includes(mode) ||
    args.length > (mode === 'web' ? 1 : 0) ||
    (args.length && (!/^[1-9]\d{0,4}$/.test(args[0]) || Number(args[0]) > 65535))
  ) {
    console.error('Usage: ' + usage);
    process.exitCode = 1;
  } else {
    prepare();
    if (mode === 'web') {
      const { serve } = await import('./scripts/serve.js');
      serve(Number(args[0] || 7012), false);
    } else {
      const { default: electron } = await import('electron');
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(electron, ['electron/main.cjs'], { cwd: root, env, stdio: 'inherit' });
      for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
      child.on('exit', (code) => {
        process.exitCode = code ?? 1;
      });
    }
  }
}
