import { readFile, stat, writeFile, rename, unlink } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { zipSync } from 'fflate';

const maxPixels = 16777216;
const maxInput = 64 * 1024 * 1024;
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
async function read(path) {
  const info = await stat(path);
  check(info.isFile() && info.size <= maxInput, 'Input must be a file up to 64 MiB');
  return readFile(path);
}

export async function paletteFile(path) {
  const name = basename(path);
  check(!/[<>"\r\n]/.test(name), 'Invalid palette filename');
  const bytes = await read(path);
  const ext = extname(name).toLowerCase();
  if (['.gpl', '.pal', '.txt'].includes(ext)) {
    check(bytes.length <= 1048576 && bytes.toString().trim(), 'Invalid or oversized palette file');
    return { bytes: bytes.toString('base64'), name, type: 'text/plain' };
  }
  const img = sharp(bytes, { limitInputPixels: maxPixels });
  check(
    ['png', 'jpeg', 'gif', 'webp'].includes((await img.metadata()).format),
    'Use a palette file or raster image',
  );
  return { bytes: (await img.png().toBuffer()).toString('base64'), name, type: 'image/png' };
}

export async function output(path, data, extensions, overwrite) {
  path = resolve(path);
  check(extensions.includes(extname(path).toLowerCase()), 'Expected extension: ' + extensions.join(', '));
  if (!overwrite) await writeFile(path, data, { flag: 'wx' });
  else {
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, data, { flag: 'wx' });
      await rename(temp, path);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  return { path, bytes: data.length };
}

function dimensions(w, h, n, l = 1) {
  check(
    [w, h, n, l].every((v) => Number.isInteger(v) && v >= 1) &&
      w <= 4096 &&
      h <= 4096 &&
      w * n <= 32767 &&
      n <= 1024 &&
      l <= 128 &&
      w * h * n * l <= maxPixels,
    'Invalid dimensions or project over 4096 per side, 1024 frames, 128 layers, 32767 pixels per history strip or 16M pixels',
  );
}

// Verify chunk sizes, indices and embedded PNGs before involving the browser decoder.
export async function openProject(path) {
  check(extname(path).toLowerCase() === '.piskel', 'Expected a .piskel file');
  const doc = JSON.parse((await read(path)).toString());
  const p = doc.piskel;
  check(doc.modelVersion === 2 && Array.isArray(p?.layers) && p.layers.length, 'Expected Piskel v2');
  check(
    typeof p.name === 'string' &&
      p.name.length < 65536 &&
      (p.description === undefined ||
        (typeof p.description === 'string' && p.description.length < 65536)) &&
      Number.isFinite(p.fps) &&
      p.fps >= 0 &&
      p.fps <= 1000,
    'Invalid project metadata',
  );
  let frames;
  for (const serialized of p.layers) {
    const l = JSON.parse(serialized);
    frames ??= l.frameCount;
    dimensions(p.width, p.height, frames, p.layers.length);
    check(
      frames === l.frameCount &&
        typeof l.name === 'string' &&
        l.name.length < 65536 &&
        (l.opacity === undefined || (Number.isFinite(l.opacity) && l.opacity >= 0 && l.opacity <= 1)),
      'Invalid layer',
    );
    const chunks = l.chunks ?? [
      { base64PNG: l.base64PNG, layout: Array.from({ length: frames }, (_, i) => [i]) },
    ];
    const seen = new Set();
    for (const { layout, base64PNG } of chunks) {
      check(
        Array.isArray(layout) && layout.length && /^data:image\/png;base64,/.test(base64PNG),
        'Invalid layer chunk',
      );
      for (const col of layout) {
        check(Array.isArray(col) && col.length === layout[0].length && col.length, 'Invalid column');
        for (const i of col) {
          check(Number.isInteger(i) && i >= 0 && i < frames && !seen.has(i), 'Bad frame layout');
          seen.add(i);
        }
      }
      const img = sharp(Buffer.from(base64PNG.slice(22), 'base64'), { limitInputPixels: maxPixels });
      const meta = await img.metadata();
      check(
        meta.format === 'png' &&
          meta.width === p.width * layout.length &&
          meta.height === p.height * layout[0].length,
        'Invalid PNG dimensions',
      );
      await img.raw().toBuffer();
    }
    check(seen.size === frames, 'Missing frame data');
  }
  check(
    (p.hiddenFrames ?? []).every((i) => Number.isInteger(i) && i >= 0 && i < frames),
    'Invalid hidden frame',
  );
  return doc;
}

export async function importImages(a) {
  const chunks = [];
  let width = a.width,
    height = a.height,
    bytes = 0,
    frameCount = 0;
  check(!!width === !!height, 'Supply both cell width and height');
  for (const path of a.paths) {
    const source = await read(path);
    bytes += source.length;
    check(bytes <= maxInput, 'Combined inputs exceed 64 MiB');
    const img = sharp(source, { animated: true, limitInputPixels: maxPixels });
    const meta = await img.metadata();
    check(['png', 'webp', 'jpeg', 'gif'].includes(meta.format), 'Use PNG, JPEG, GIF or WebP');
    const pageHeight = meta.pageHeight ?? meta.height;
    width ??= meta.width;
    height ??= pageHeight;
    const cols = Math.floor((meta.width - a.x + a.gap) / (width + a.gap));
    const rows = Math.floor((pageHeight - a.y + a.gap) / (height + a.gap));
    check(
      cols > 0 && rows > 0 && (a.width || (meta.width === width && pageHeight === height)),
      'Check cell sizes, source dimensions and offsets',
    );
    const n = cols * rows * (meta.pages ?? 1);
    dimensions(width, height, frameCount + Math.min(n, a.limit - frameCount));
    const data = await img.ensureAlpha().toColourspace('srgb').raw().toBuffer();
    for (let i = 0; i < n && frameCount < a.limit; i++) {
      const left = a.x + (i % cols) * (width + a.gap);
      const top =
        Math.floor(i / (cols * rows)) * pageHeight + a.y + (Math.floor(i / cols) % rows) * (height + a.gap);
      const png = await sharp(data, { raw: { width: meta.width, height: meta.height, channels: 4 } })
        .extract({ left, top, width, height })
        .png()
        .toBuffer();
      chunks.push({
        layout: [[frameCount++]],
        base64PNG: 'data:image/png;base64,' + png.toString('base64'),
      });
    }
    if (frameCount === a.limit) break;
  }
  return {
    modelVersion: 2,
    piskel: {
      name: a.name ?? basename(a.paths[0], extname(a.paths[0])),
      description: '',
      width,
      height,
      fps: a.fps,
      hiddenFrames: [],
      layers: [JSON.stringify({ name: 'Layer 1', opacity: 1, frameCount, chunks })],
    },
  };
}

export async function render({ images, layers, width, height, fps, indices }, a) {
  if (layers) {
    const files = {};
    const w = width * a.scale,
      h = height * a.scale;
    check(w * h * indices.length * layers.length <= 33554432, 'Layer export too large');
    for (const [index, layer] of layers.entries()) {
      const label = a.useLayerNames
        ? '_' + layer.name.replace(/[^a-zA-Z0-9_\-\p{L}]/gu, '_').slice(0, 80)
        : '';
      for (const [i, img] of layer.images.entries()) {
        const key =
          'l' + index + label + '_' + (a.prefix ?? 'frame_') + String(i + 1).padStart(4, '0') + '.png';
        files[key] = await sharp(Buffer.from(img, 'base64'))
          .resize(w, h, { kernel: 'nearest' })
          .png()
          .toBuffer();
      }
    }
    return { width: w, height: h, indices, ext: '.zip', data: zipSync(files, { level: 0 }) };
  }
  const w = width * a.scale,
    h = height * a.scale,
    n = images.length;
  const cols = Math.min(n, a.columns ?? Math.ceil(Math.sqrt(n))),
    rows = Math.ceil(n / cols);
  check(
    w * h * cols * rows <= 33554432 && w * cols <= 32768 && h * rows <= 32768,
    'Output too large. Reduce scale or export fewer frames.',
  );
  const buffers = [];
  for (const img of images) {
    buffers.push(
      await sharp(Buffer.from(img, 'base64'))
        .resize(w, h, { kernel: 'nearest' })
        .ensureAlpha()
        .raw()
        .toBuffer(),
    );
  }
  const raw = { width: w, height: h, channels: 4 };
  const duration = Math.round(1000 / (a.fps || fps || 12));
  const result = { width: w, height: h, indices, duration };
  if (a.format === 'gif') {
    const data = await sharp(Buffer.concat(buffers), { raw: { ...raw, height: h * n, pageHeight: h } })
      .gif({ loop: a.loop === false ? 1 : 0, delay: Array(n).fill(duration), keepDuplicateFrames: true })
      .toBuffer();
    return { ...result, data, ext: '.gif' };
  }
  const files = {};
  const frames = {};
  const sheet = Buffer.alloc(w * h * cols * rows * 4);
  for (const [i, buf] of buffers.entries()) {
    const x = (i % cols) * w,
      y = Math.floor(i / cols) * h;
    const key = (a.prefix ?? 'frame_') + String(i).padStart(4, '0') + '.png';
    frames[key] = {
      frame: { x, y, w, h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w, h },
      sourceSize: { w, h },
      duration,
    };
    if (a.format === 'zip') files[key] = await sharp(buf, { raw }).png().toBuffer();
    for (let row = 0; row < h; row++)
      buf.copy(sheet, ((y + row) * w * cols + x) * 4, row * w * 4, (row + 1) * w * 4);
  }
  const size = { w: w * cols, h: h * rows };
  const png = await sharp(sheet, { raw: { ...raw, width: size.w, height: size.h } })
    .png()
    .toBuffer();
  if (a.format === 'atlas' || a.format === 'zip') {
    files['sheet.png'] = png;
    files['sheet.json'] = Buffer.from(
      JSON.stringify(
        {
          frames,
          meta: {
            image: a.inline ? 'data:image/png;base64,' + png.toString('base64') : 'sheet.png',
            size,
            format: 'RGBA8888',
            scale: '1',
          },
        },
        null,
        2,
      ),
    );
    return { ...result, size, ext: '.zip', data: zipSync(files, { level: 0 }) };
  }
  if (a.format === 'c') {
    check(sheet.length <= 2000000, 'C export limited to 2 MB raw');
    const bytes = sheet.toString('hex').match(/.{2}/g);
    return {
      ...result,
      size,
      ext: '.h',
      data: Buffer.from(
        '#pragma once\nstatic const unsigned int sheet_width = ' +
          size.w +
          ', sheet_height = ' +
          size.h +
          ';\nstatic const unsigned char sheet_rgba[] = {0x' +
          bytes.join(',0x') +
          '};\n',
      ),
    };
  }
  return { ...result, size, ext: '.png', data: png };
}
