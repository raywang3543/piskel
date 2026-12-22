const { app, BrowserWindow, dialog, protocol, session } = require('electron');
const { join, sep, extname } = require('node:path');
const { readFile, realpath } = require('node:fs/promises');

const root = join(__dirname, '..', 'dest', 'prod');
const home = 'piskel://app/';
const managed = process.argv.includes('--mcp-session');
app.setName('Piskel');
if (managed) {
  app.setPath('userData', process.env.PISKEL_SESSION_PATH);
  app.dock?.hide();
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'piskel', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
};

async function asset(req) {
  const url = new URL(req.url);
  if (url.host !== 'app' || !['GET', 'HEAD'].includes(req.method))
    return new Response(null, { status: 403 });
  try {
    const path = await realpath(
      join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)),
    );
    const type = types[extname(path)];
    if (type && path.startsWith((await realpath(root)) + sep)) {
      return new Response(req.method === 'HEAD' ? null : await readFile(path), {
        headers: {
          'Content-Type': type,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        },
      });
    }
  } catch {
    /* invalid or missing asset */
  }
  return new Response(null, { status: 404 });
}

const prefs = { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false };
app.on('web-contents-created', (_, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank')
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: prefs } };
    if (url === home + 'index.html' && !managed) openEditor();
    return { action: 'deny' };
  });
  contents.on('will-prevent-unload', (e) => {
    if (
      managed ||
      dialog.showMessageBoxSync(BrowserWindow.fromWebContents(contents), {
        type: 'warning',
        message: 'Discard unsaved changes?',
        buttons: ['Keep editing', 'Discard'],
        cancelId: 0,
      }) === 1
    )
      e.preventDefault();
  });
});
function openEditor() {
  const win = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#222222',
    show: !managed,
    webPreferences: { ...prefs, backgroundThrottling: !managed },
  });
  if (managed)
    win.on('close', (event) => {
      event.preventDefault();
      win.hide();
    });
  win.loadURL(home).catch((err) => {
    console.error(err);
    app.exit(1);
  });
}
app.whenReady().then(() => {
  protocol.handle('piskel', asset);
  session.defaultSession.setPermissionRequestHandler((_, __, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  openEditor();
});
app.on('window-all-closed', () => app.quit());
