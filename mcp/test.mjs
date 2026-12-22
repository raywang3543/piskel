import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { unzipSync } from 'fflate';
import sharp from 'sharp';

const dir = await mkdtemp(join(tmpdir(), 'piskel-mcp-test-'));
const client = new Client({ name: 'test', version: '1.0.0' });
const raw = (name, args = {}) => client.callTool({ name, arguments: args });
const visited = new Set();
async function call(name, args) {
  const result = await raw(name, args);
  assert.ok(!result.isError, name + ' ' + result.content[0].text);
  visited.add(name);
  return result.content[0].type === 'text' ? JSON.parse(result.content[0].text) : result.content[0];
}
const pixel = async (x, y) => (await call('get_pixels', { points: [[x, y]] })).pixels[0].rgba;
const draw = (tool, points, opts = {}) => call('draw', { strokes: [{ tool, points, ...opts }] });
const fresh = (frames = 1) =>
  call('new_project', { width: 12, height: 10, name: '测试', description: 'Animation', frames });
before(async () =>
  client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
      cwd: dir,
    }),
  ),
);
after(async () => {
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

test('discovery, actual native drawing tools and async undo', async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 30);
  assert.ok(tools.find((t) => t.name === 'preview').annotations.readOnlyHint);
  await fresh();
  await call('brush', { size: 1, primary: '#ed1234', secondary: '#ffffff' });
  await draw('pen', [
    [1, 1],
    [6, 1],
  ]);
  assert.deepEqual(await pixel(5, 1), [237, 18, 52, 255]);
  assert.deepEqual((await call('history', { action: 'undo' })).hiddenFrames, []);
  assert.equal((await pixel(1, 1))[3], 0);
  await call('history', { action: 'redo' });
  assert.equal((await pixel(1, 1))[3], 255);
  await draw('eraser', [[1, 1]]);
  assert.equal((await pixel(1, 1))[3], 0);
  await draw('rectangle', [
    [1, 2],
    [5, 6],
  ]);
  await draw('paint-bucket', [[3, 3]], { right: true });
  assert.equal((await pixel(3, 3))[0], 255);
  await draw('colorswap', [[3, 3]], { primary: '#abcdef' });
  assert.equal((await pixel(3, 3))[0], 171);
  for (const tool of [
    'circle',
    'stroke',
    'dithering',
    'lighten',
    'vertical-mirror-pen',
    'move',
    'colorpicker',
  ]) {
    const result = await draw(tool, [
      [1, 2],
      [3, 4],
    ]);
    assert.equal(result.tool, tool);
  }
  await call('clear');
  await call('set_pixels', { pixels: [{ x: 0, y: 1, color: '#112233' }] });
  await call('transform', { action: 'flip' });
  assert.deepEqual(await pixel(11, 1), [17, 34, 51, 255]);
  await call('transform', { action: 'center' });
  const state = await call('resize_canvas', { width: 24, height: 20, scaleContent: true });
  assert.equal(state.width, 24);
  assert.equal((await call('history', { action: 'undo' })).width, 12);
});

test('selections, cross-frame clipboard, timeline and layers', async () => {
  await fresh(12);
  await draw('rectangle-select', [
    [1, 1],
    [3, 3],
  ]);
  assert.equal((await call('get_state')).selectedPixels, 9);
  await call('selection', { action: 'fill', color: '#998877' });
  await call('selection', { action: 'copy' });
  await call('selection', { action: 'dismiss' });
  await call('frame', { action: 'select', index: 1 });
  await call('selection', { action: 'paste', dx: 1 });
  assert.equal((await pixel(4, 2))[0], 153);
  await draw('shape-select', [[4, 2]]);
  assert.equal((await call('get_state')).selectedPixels, 9);
  await call('selection', { action: 'move', dx: 2 });
  await call('selection', { action: 'dismiss' });
  await draw('lasso-select', [
    [0, 0],
    [6, 0],
    [6, 6],
    [0, 6],
    [0, 0],
  ]);
  assert.ok((await call('get_state')).selectedPixels > 0);
  await call('selection', { action: 'dismiss' });
  await call('frame', { action: 'hide', index: 10 });
  await call('frame', { action: 'hide', index: 1 });
  await call('clear');
  await call('layer', { action: 'add', name: 'Ink' });
  assert.deepEqual((await call('history', { action: 'undo' })).hiddenFrames, [1, 10]);
  await call('history', { action: 'redo' });
  await call('layer', { action: 'opacity', opacity: 0.5 });
  const state = await call('layer', { action: 'rename', name: '墨' });
  assert.equal(state.layers[1].opacity, 0.5);
  assert.equal(state.layers[1].name, '墨');
  await call('layer', { action: 'duplicate' });
  await call('layer', { action: 'bottom' });
  await call('layer', { action: 'top' });
  await call('layer', { action: 'delete' });
  assert.equal((await call('layer', { action: 'mergeDown', index: 1 })).layers.length, 1);
  await call('frame', { action: 'move', index: 10, to: 0 });
  await call('frame', { action: 'duplicate' });
  await call('frame', { action: 'delete', index: 0 });
  assert.equal((await call('frame', { action: 'add' })).frames, 13);
});

test('round trip, native project, atlas, image import and animation codecs', async () => {
  await fresh();
  await call('project_settings', { fps: 10 });
  await draw('pen', [[1, 2]], { primary: '#112233' });
  await call('frame', { action: 'add' });
  await draw('pen', [[3, 4]], { primary: '#444444' });
  await call('layer', { action: 'add', name: 'Foreground' });
  const path = join(dir, '图 层.piskel');
  await call('save_project', { path });
  assert.ok((await raw('save_project', { path })).isError);
  await fresh();
  const info = await call('open_project', { path });
  assert.equal(info.name, '测试');
  assert.equal(info.frames, 2);
  assert.equal(info.layers[1].name, 'Foreground');
  assert.equal(info.fps, 10);
  assert.equal(info.dirty, false);
  assert.deepEqual(await pixel(1, 2), [17, 34, 51, 255]);
  for (const [format, ext] of [
    ['png', 'png'],
    ['atlas', 'zip'],
    ['zip', 'zip'],
    ['c', 'h'],
    ['gif', 'gif'],
  ]) {
    const path = join(dir, format + '.' + ext);
    await call('export_animation', { format, path, columns: 2 });
    const bytes = await readFile(path);
    if (ext === 'zip') {
      const files = unzipSync(bytes);
      assert.equal(
        JSON.parse(Buffer.from(files['sheet.json']).toString()).frames['frame_0001.png'].duration,
        100,
      );
      assert.equal(Object.keys(files).length, format === 'zip' ? 4 : 2);
    } else if (ext === 'gif') assert.equal((await sharp(bytes).metadata()).pages, 2);
    else if (ext === 'png') assert.equal((await sharp(bytes).metadata()).width, 24);
    else assert.match(bytes.toString(), /sheet_rgba/);
  }
  const split = join(dir, 'layers.zip');
  await call('export_animation', { format: 'zip', path: split, splitLayers: true, useLayerNames: true });
  const entries = unzipSync(await readFile(split));
  assert.equal(Object.keys(entries).length, 4);
  assert.ok(entries['l1_Foreground_frame_0001.png']);
  assert.deepEqual((await call('current_colors')).colors, ['#112233', '#444444']);
  const source = { paths: [join(dir, 'png.png')], width: 12, height: 10 };
  assert.equal((await call('import_images', source)).frames, 2);
  assert.deepEqual(await pixel(1, 2), [17, 34, 51, 255]);
  assert.equal((await call('import_images', { ...source, mode: 'layer' })).layers.length, 2);
  assert.equal((await call('import_images', { ...source, mode: 'append' })).frames, 4);
  assert.equal((await call('import_images', { paths: [join(dir, 'gif.gif')] })).frames, 2);
  const preview = await raw('preview', { indices: [1], scale: 3 });
  assert.equal((await sharp(Buffer.from(preview.content[1].data, 'base64')).metadata()).width, 36);
  assert.equal((await call('preview')).size.w, 24);
});

test('session storage, palette from image and snapshot restoration', async () => {
  await fresh();
  await draw('pen', [[2, 2]], { primary: '#ff0088' });
  const temp = join(dir, 'palette.png');
  await call('export_animation', { path: temp, format: 'png' });
  assert.ok((await call('import_palette', { path: temp })).colors.length);
  const { snapshots } = await call('backups', { action: 'backup' });
  assert.ok(snapshots.length);
  await call('session_saves', { action: 'save', name: 'checkpoint' });
  await call('clear');
  await call('session_saves', { action: 'load', name: 'checkpoint' });
  assert.deepEqual(await pixel(2, 2), [255, 0, 136, 255]);
  await call('session_saves', { action: 'delete', name: 'checkpoint' });
  await call('clear');
  await call('backups', { action: 'restore', id: snapshots[0].id });
  assert.deepEqual(await pixel(2, 2), [255, 0, 136, 255]);
});

test('preferences, shortcuts, palettes, view and input validation', async () => {
  await fresh();
  const saved = await call('palette', { action: 'save', name: 'Palette', colors: ['#ff0000', '#112233'] });
  assert.ok(saved.palettes.some((p) => p.id === saved.selected && p.name === 'Palette'));
  const gpl = join(dir, 'test.gpl');
  await call('export_palette', { path: gpl });
  const imported = await call('import_palette', { path: gpl });
  assert.deepEqual(imported.colors, ['#ff0000', '#112233']);
  await call('palette', { action: 'delete', id: saved.selected });
  assert.ok((await call('shortcuts')).length > 10);
  const keys = await call('shortcuts', { action: 'set', id: 'tool-pen', key: 'shift+P' });
  assert.deepEqual(keys.find((k) => k.id === 'tool-pen').keys, ['shift+P']);
  await call('shortcuts', { action: 'reset' });
  assert.equal((await call('viewport', { zoom: 3 })).zoom, 3);
  assert.ok((await call('preferences', { ONION_SKIN: true, GRID_ENABLED: true })).ONION_SKIN);
  if (
    process.env.PISKEL_HEADLESS !== '1' &&
    (process.platform !== 'linux' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
  ) {
    assert.ok((await call('editor_window', { visible: true })).visible);
    assert.equal((await call('editor_window', { visible: false })).visible, false);
  }
  assert.equal((await call('screenshot')).mimeType, 'image/png');
  assert.ok((await raw('new_project', { width: -1, height: 1 })).isError);
  assert.ok((await raw('frame', { action: 'delete' })).isError);
  assert.ok((await raw('layer', { action: 'delete' })).isError);
  assert.ok((await raw('draw', { strokes: [{ tool: 'pen', points: [[99, 0]] }] })).isError);
  const path = join(dir, 'bad.piskel');
  await writeFile(path, '{}');
  assert.ok((await raw('open_project', { path })).isError);
  const all = (await client.listTools()).tools.map((t) => t.name);
  assert.deepEqual(
    all.filter((n) => !visited.has(n) && n !== 'editor_window'),
    [],
  );
});
