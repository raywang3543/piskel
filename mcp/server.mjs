import { prepare } from '../launch.mjs';
prepare();
const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
const { Session } = await import('./session.mjs');
const { createMcpServer } = await import('./index.mjs');
const session = new Session();
const transport = serveStdio(() => createMcpServer(session));
let stopping;
function stop() {
  stopping ??= transport.close().finally(() => session.run(() => session.close()));
}
process.stdin.once('end', stop);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
