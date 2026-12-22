import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { paletteFile, importImages, openProject, output, render } from './files.mjs';
import pkg from '../package.json' with { type: 'json' };

const dim = z.int().min(1).max(4096);
const index = z.int().min(0).max(1023);
const coord = z.int().min(0).max(4095);
const offset = z.int().min(-4096).max(4096);
const point = z.tuple([coord, coord]);
const color = z.string().regex(/^(?:#[\da-f]{6}|transparent)$/i);
const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^<>]+$/);
const fps = z.int().min(0).max(240);
const bool = z.boolean().optional();
const fraction = z.number().min(0).max(1);
const path = z.string().trim().min(1).max(4096).describe('Local file path. Prefer an absolute path.');
const file = { path, overwrite: z.boolean().default(false) };
const destination = { width: dim, height: dim };
const tool = z.enum([
  'pen',
  'vertical-mirror-pen',
  'eraser',
  'paint-bucket',
  'colorswap',
  'stroke',
  'rectangle',
  'circle',
  'move',
  'lighten',
  'dithering',
  'colorpicker',
  'shape-select',
  'rectangle-select',
  'lasso-select',
]);
const brush = {
  tool: tool.optional(),
  size: z.int().min(1).max(32).optional(),
  primary: color.optional(),
  secondary: color.optional(),
};
const stroke = z.strictObject({
  ...brush,
  tool,
  points: z.array(point).min(1).max(4096),
  right: bool,
  ctrl: bool,
  shift: bool,
  alt: bool,
});
const scope = { allLayers: bool, allFrames: bool };
const renderArgs = {
  indices: z.array(index).min(1).max(1024).optional(),
  layer: index.optional(),
  visibleOnly: bool,
  scale: z.int().min(1).max(32).default(1),
  columns: z.int().min(1).max(1024).optional(),
};
const text = (data) => ({ type: 'text', text: JSON.stringify(data) });
const image = (data) => ({ type: 'image', mimeType: 'image/png', data: data.toString('base64') });
const actions = (...names) => z.enum(names);

export function createMcpServer(session) {
  const server = new McpServer(
    { name: 'piskel', title: 'Piskel', version: pkg.version },
    {
      instructions:
        'One isolated live editor per stdio process. Indices start at 0, bottom layer first, pixels from top left. Use get_state, new_project or open_project, draw, preview, save_project. Save before replacing the project or disconnecting. Colors are #RRGGBB or transparent. Files are on the MCP host.',
    },
  );
  function register(id, description, shape, handler, readOnly = false) {
    server.registerTool(
      id,
      {
        description,
        inputSchema: z.strictObject(shape),
        annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false },
      },
      (args) =>
        session.run(async () => {
          try {
            const result = await (handler ? handler(args) : session.edit(id, args));
            return { content: result?.content ?? [text(result)] };
          } catch (err) {
            return { isError: true, content: [{ type: 'text', text: err.message.split('\n    at ')[0] }] };
          }
        }),
    );
  }
  register(
    'current_colors',
    'Read up to 256 distinct painted colors across all frames and layers, without waiting for the UI palette to refresh.',
    {},
    null,
    true,
  );
  register(
    'get_state',
    'Inspect project, layers, active brush, selection, dirty flag and undo/redo counts.',
    {},
    null,
    true,
  );
  register('new_project', 'Replace the session with a blank sprite and reset history.', {
    ...destination,
    frames: z.int().min(1).max(1024).default(1),
    name: name.default('New Piskel'),
    description: z.string().max(4096).default(''),
    fps: fps.default(12),
  });
  register('open_project', 'Replace the current sprite with a local Piskel v2 file.', { path }, async (a) =>
    session.edit('load', { data: await openProject(a.path), saved: true }),
  );
  register(
    'save_project',
    'Save the whole editable project as .piskel. Existing files require overwrite=true.',
    file,
    async (a) => {
      const { json, revision } = await session.edit('serialize');
      const saved = await output(a.path, Buffer.from(json), ['.piskel'], a.overwrite);
      await session.edit('saved', { revision });
      return saved;
    },
  );
  register(
    'import_images',
    'Load PNG, GIF, WebP or JPEG in order. Optional width/height slice sheets row-first. Replace project, append frames to current layer or add matching layer. Piskel uses a single FPS and binary pixel alpha.',
    {
      paths: z.array(path).min(1).max(1024),
      mode: actions('replace', 'append', 'layer').default('replace'),
      name: name.optional(),
      fps: fps.default(12),
      width: dim.optional(),
      height: dim.optional(),
      gap: coord.default(0),
      x: coord.default(0),
      y: coord.default(0),
      limit: z.int().min(1).max(1024).default(1024),
    },
    async (a) => session.edit('load', { mode: a.mode, name: a.name, data: await importImages(a) }),
  );
  register('project_settings', 'Change title, description or playback FPS (0 pauses).', {
    name: name.optional(),
    description: z.string().max(4096).optional(),
    fps: fps.optional(),
  });
  register(
    'resize_canvas',
    'Resize every layer and frame. Center by default, x/y position the old top left. scaleContent resamples instead.',
    {
      ...destination,
      x: offset.optional(),
      y: offset.optional(),
      scaleContent: bool,
      smooth: bool,
    },
  );
  register(
    'frame',
    'Edit timeline. Default index is current. Add inserts before index or after current if omitted. Move requires to.',
    {
      action: actions('select', 'next', 'previous', 'add', 'duplicate', 'move', 'delete', 'hide', 'show'),
      index: index.optional(),
      to: index.optional(),
    },
  );
  register(
    'layer',
    'Edit layers. Index 0 is the bottom. Rename needs name, opacity needs 0..1. Add creates above current.',
    {
      action: actions(
        'select',
        'add',
        'duplicate',
        'delete',
        'mergeDown',
        'up',
        'down',
        'top',
        'bottom',
        'rename',
        'opacity',
      ),
      index: index.optional(),
      name: name.optional(),
      opacity: fraction.optional(),
    },
  );
  register('brush', 'Select a native tool and change primary/secondary colors or pen size.', brush);
  register(
    'draw',
    'Draw strokes in order. points are [x,y] in sprite pixels. Use one for a click, first/last for shapes. right uses secondary. ctrl maps to Command on macOS. Shift constrains shapes. Move uses alt to wrap. Move or colorswap uses ctrl for all layers, shift for all frames.',
    {
      strokes: z.array(stroke).min(1).max(256),
    },
  );
  register('set_pixels', 'Set exact pixel colors on active frame/layer as one undo step.', {
    pixels: z
      .array(z.strictObject({ x: coord, y: coord, color }))
      .min(1)
      .max(65536),
  });
  register(
    'get_pixels',
    'Read exact active-layer RGBA values at [x,y] points.',
    { points: z.array(point).min(1).max(4096) },
    null,
    true,
  );
  register('clear', 'Erase current frame on current layer, or extend scope.', scope);
  register(
    'transform',
    'Flip horizontally or rotate left (alternate: vertical/right). Clone to all frames of this layer. Crop to selection or content.',
    {
      action: actions('flip', 'rotate', 'clone', 'center', 'crop'),
      ...scope,
      alternate: bool,
    },
  );
  register(
    'selection',
    'Use draw to select. Move shifts outline. Paste uses original copy coordinates + dx/dy, including across frames. Private clipboard.',
    {
      action: actions('copy', 'cut', 'paste', 'erase', 'fill', 'move', 'commit', 'dismiss'),
      dx: offset.default(0),
      dy: offset.default(0),
      color: color.optional(),
    },
  );
  register('history', 'Restore one or several editor history steps.', {
    action: actions('undo', 'redo'),
    steps: z.int().min(1).max(500).default(1),
  });
  register(
    'session_saves',
    'List, save by name (replacing that entry), load or delete from the temporary editor database. Use save_project to persist beyond disconnect.',
    {
      action: actions('list', 'save', 'load', 'delete').default('list'),
      name: name.optional(),
    },
  );
  register(
    'backups',
    'List or update the session backup using native snapshot rotation, or restore by id. Backups expire on disconnect.',
    {
      action: actions('list', 'backup', 'restore').default('list'),
      id: z.int().positive().optional(),
    },
  );
  register(
    'import_palette',
    'Create and select a palette from GPL, PAL, TXT, PNG, JPEG, GIF or WebP.',
    { path },
    async (a) => session.edit('import_palette', await paletteFile(a.path)),
  );
  register(
    'export_palette',
    'Save a .gpl palette, defaulting to the selected palette.',
    { ...file, id: z.string().max(160).optional() },
    async (a) =>
      output(
        a.path,
        Buffer.from(await session.edit('export_palette', { id: a.id })),
        ['.gpl'],
        a.overwrite,
      ),
  );
  register(
    'palette',
    'List, save (name + colors, optional id to update), select or delete a session palette by id.',
    {
      action: actions('list', 'save', 'select', 'delete').default('list'),
      id: z.string().max(160).optional(),
      name: name.optional(),
      colors: z.array(color).max(256).optional(),
    },
  );
  register(
    'preferences',
    'Read all session settings or update grid, onion skin, tile mode, layers and preview.',
    {
      GRID_ENABLED: bool,
      GRID_COLOR: color.optional(),
      GRID_WIDTH: z.int().min(1).max(4).optional(),
      GRID_SPACING: dim.optional(),
      ONION_SKIN: bool,
      LAYER_PREVIEW: bool,
      LAYER_OPACITY: fraction.optional(),
      SEAMLESS_MODE: bool,
      SEAMLESS_OPACITY: fraction.optional(),
      MAX_FPS: fps.min(1).optional(),
      PREVIEW_SIZE: actions('original', 'best', 'full').optional(),
      CANVAS_BACKGROUND: actions(
        'light-canvas-background',
        'medium-canvas-background',
        'lowcont-medium-canvas-background',
        'lowcont-dark-canvas-background',
      ).optional(),
      TRANSFORM_SHOW_MORE: bool,
      COLOR_FORMAT: actions('hex', 'rgb').optional(),
      DEFAULT_SIZE: z.strictObject(destination).optional(),
      EXPORT_SCALE: z.int().min(1).max(32).optional(),
      EXPORT_GIF_REPEAT: bool,
    },
  );
  register('viewport', 'Inspect or set canvas zoom and pan. fit resets the view.', {
    fit: bool,
    zoom: z.number().min(0.1).max(256).optional(),
    x: offset.optional(),
    y: offset.optional(),
  });
  register('shortcuts', 'List, reset or reassign an editable keyboard shortcut for this session.', {
    action: actions('list', 'set', 'reset').default('list'),
    id: z.string().max(128).optional(),
    key: z
      .string()
      .regex(/^(?:(?:ctrl|shift|alt)\+)*[A-Z0-9]$/)
      .optional(),
  });
  register(
    'editor_window',
    'Show the exact Electron editor controlled by this MCP session, or hide it. Closing the window hides it until disconnect.',
    { visible: z.boolean() },
    (a) => session.window(a.visible),
  );
  register(
    'screenshot',
    'Capture the whole live editor including panels, selection and preview.',
    {},
    async () => {
      const page = await session.page();
      return { content: [image(await page.screenshot({ timeout: 8000 }))] };
    },
    true,
  );
  register(
    'preview',
    'Return a PNG contact sheet of all or specified frames. Omit layer for composited output.',
    renderArgs,
    async (a) => {
      const { data, ...info } = await render(await session.edit('render', a), a);
      if (data.length > 5242880) throw new Error('Preview over 5 MiB. Choose fewer frames.');
      return { content: [text(info), image(data)] };
    },
    true,
  );
  register(
    'export_animation',
    'Write a PNG sheet, animated GIF, atlas ZIP (PNG + Aseprite-style JSON for Flame), ZIP with individual PNGs too, or RGBA C header (.h). Choose indices for subsets or custom order.',
    {
      ...file,
      ...renderArgs,
      splitLayers: bool,
      useLayerNames: bool,
      inline: bool,
      prefix: z
        .string()
        .max(64)
        .regex(/^[a-zA-Z0-9_-]*$/)
        .optional(),
      format: actions('png', 'gif', 'zip', 'atlas', 'c'),
      loop: bool,
      fps: fps.min(1).optional(),
    },
    async (a) => {
      if (a.splitLayers && a.format !== 'zip') throw new Error('splitLayers requires zip');
      const { data, ext, ...info } = await render(await session.edit('render', a), a);
      return { ...info, ...(await output(a.path, data, [ext], a.overwrite)) };
    },
  );
  return server;
}
