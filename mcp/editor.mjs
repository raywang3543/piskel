// Executed in the isolated Piskel page by Playwright. Arguments are data only.
// Keep drawing, layer operations and undo on the same controllers the UI uses.
export async function edit({ command, args: a }) {
  const {
    app,
    model: { Frame, Layer, Piskel },
    utils: { FrameUtils },
    automation: { UserSettings: settings, Palette, Deserializer },
  } = window.pskl;
  const c = app.piskelController;
  const h = app.historyService;
  const d = app.drawingController;
  const selection = app.selectionManager;
  const emit = (event, ...values) => window.$.publish(event, values);
  const check = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  const width = c.getWidth(),
    height = c.getHeight(),
    count = c.getFrameCount();
  const layerCount = c.getLayers().length;
  const current = () => c.getCurrentFrame();
  const frame = (i) => {
    check(i >= 0 && i < count, 'Frame index out of range');
    return i;
  };
  const layer = (i) => {
    check(i >= 0 && i < layerCount, 'Layer index out of range');
    return i;
  };
  const budget = (w, y, n, l) =>
    check(
      w * n <= 32767 && n <= 1024 && l <= 128 && w * y * n * l <= 16777216,
      'Project exceeds MCP pixel, layer or frame limit',
    );
  function state() {
    return {
      ...c.getPiskel().getDescriptor(),
      width: c.getWidth(),
      height: c.getHeight(),
      fps: c.getFPS(),
      frames: c.getFrameCount(),
      hiddenFrames: c.getPiskel().hiddenFrames,
      layers: c.getLayers().map((l, index) => ({ index, name: l.getName(), opacity: l.getOpacity() })),
      frame: c.getCurrentFrameIndex(),
      layer: c.getCurrentLayerIndex(),
      tool: app.toolController.currentSelectedTool.toolId.slice(5),
      penSize: app.penSizeService.getPenSize(),
      primary: app.selectedColorsService.getPrimaryColor(),
      secondary: app.selectedColorsService.getSecondaryColor(),
      selectedPixels: selection.currentSelection?.pixels.length ?? 0,
      undo: h.currentIndex,
      redo: h.stateQueue.length - h.currentIndex - 1,
      dirty: app.savedStatusService.isDirty(),
    };
  }
  function snapshot() {
    emit('PISKEL_SAVE_STATE', { type: 'SNAPSHOT' });
    emit('PISKEL_RESET');
  }
  function dismiss() {
    emit('SELECTION_DISMISSED');
    d.overlayFrame.clear();
  }
  function replace(project, saved) {
    dismiss();
    app.currentColorsService.cache = {};
    h.stateQueue = [];
    h.currentIndex = -1;
    if (project.fps > settings.get('MAX_FPS')) settings.set('MAX_FPS', project.fps);
    c.setPiskel(project);
    if (saved) emit('PISKEL_SAVED');
  }
  function decode(data) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Invalid or incomplete project image')), 10000);
      Deserializer.deserialize(
        data,
        (p) => {
          clearTimeout(timer);
          resolve(p);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }
  function brush(b) {
    if (b.tool) emit('SELECT_TOOL', 'tool-' + b.tool);
    if (b.primary) emit('PRIMARY_COLOR_SELECTED', b.primary);
    if (b.secondary) emit('SECONDARY_COLOR_SELECTED', b.secondary);
    if (b.size) app.penSizeService.setPenSize(b.size);
  }
  function gesture(b) {
    check(
      b.points.every(([x, y]) => current().containsPixel(x, y)),
      'Coordinates outside canvas',
    );
    brush(b);
    const tool = app.toolController.currentSelectedTool;
    const overlay = d.overlayFrame;
    const mouse = (type) =>
      new MouseEvent(type, {
        button: b.right ? 2 : 0,
        metaKey: b.ctrl,
        ctrlKey: b.ctrl,
        shiftKey: b.shift,
        altKey: b.alt,
      });
    const down = mouse('mousedown'),
      up = mouse('mouseup');
    emit('MOUSE_EVENT', down, d);
    tool.hideHighlightedPixel(overlay);
    emit('TOOL_PRESSED');
    try {
      tool.applyToolAt(...b.points[0], current(), overlay, down);
      for (const p of b.points.slice(1)) tool.moveToolAt(...p, current(), overlay, mouse('mousemove'));
      tool.releaseToolAt(...b.points.at(-1), current(), overlay, up);
    } finally {
      emit('TOOL_RELEASED');
      emit('MOUSE_EVENT', up, d);
    }
  }

  switch (command) {
    case 'get_state':
      return state();
    case 'new_project': {
      budget(a.width, a.height, a.frames, 1);
      const base = Layer.fromFrames(
        'Layer 1',
        Array.from({ length: a.frames }, () => new Frame(a.width, a.height)),
      );
      replace(Piskel.fromLayers([base], a.fps, { name: a.name, description: a.description }), false);
      break;
    }
    case 'load': {
      const project = await decode(a.data);
      if (a.mode === 'layer') {
        check(
          project.getWidth() === width &&
            project.getHeight() === height &&
            project.getFrameCount() === count,
          'Layer dimensions and frame count must match',
        );
        budget(width, height, count, layerCount + 1);
        const l = project.getLayerAt(0);
        l.setName(a.name || c.generateLayerName_());
        c.getPiskel().addLayer(l);
        c.selectLayer(l);
        snapshot();
      } else if (a.mode === 'append') {
        check(
          project.getWidth() === width && project.getHeight() === height,
          'Frame dimensions must match',
        );
        budget(width, height, count + project.getFrameCount(), layerCount);
        for (const f of project.getLayerAt(0).getFrames()) {
          for (const l of c.getLayers())
            l.addFrame(l === c.getCurrentLayer() ? f : new Frame(width, height));
        }
        c.setCurrentFrameIndex(count);
        snapshot();
      } else replace(project, a.saved);
      break;
    }
    case 'serialize':
      return { json: c.serialize(), revision: h.getCurrentStateId() };
    case 'saved':
      if (h.getCurrentStateId() === a.revision) emit('PISKEL_SAVED');
      break;
    case 'project_settings': {
      const desc = c.getPiskel().getDescriptor();
      if (a.name) desc.name = a.name;
      if (a.description !== undefined) desc.description = a.description;
      if (a.fps !== undefined) {
        if (a.fps > settings.get('MAX_FPS')) settings.set('MAX_FPS', a.fps);
        c.setFPS(a.fps);
      }
      snapshot();
      break;
    }
    case 'resize_canvas': {
      budget(a.width, a.height, count, layerCount);
      const layers = c.getLayers().map((l) => {
        const result = Layer.fromFrames(
          l.getName(),
          l.getFrames().map((f) => {
            const canvas = document.createElement('canvas');
            canvas.width = a.width;
            canvas.height = a.height;
            const ctx = canvas.getContext('2d');
            ctx.imageSmoothingEnabled = a.smooth;
            if (a.scaleContent) ctx.drawImage(FrameUtils.toImage(f), 0, 0, a.width, a.height);
            else
              ctx.drawImage(
                FrameUtils.toImage(f),
                a.x ?? Math.floor((a.width - width) / 2),
                a.y ?? Math.floor((a.height - height) / 2),
              );
            return FrameUtils.createFromCanvas(canvas, 0, 0, a.width, a.height, true);
          }),
        );
        result.setOpacity(l.getOpacity());
        return result;
      });
      const next = Piskel.fromLayers(layers, c.getFPS(), c.getPiskel().getDescriptor());
      next.hiddenFrames = [...c.getPiskel().hiddenFrames];
      dismiss();
      c.setPiskel(next, { preserveState: true });
      break;
    }
    case 'frame': {
      const i = a.index ?? c.getCurrentFrameIndex();
      if (['add', 'duplicate'].includes(a.action)) budget(width, height, count + 1, layerCount);
      if (a.action === 'add') {
        const target = a.index ?? i + 1;
        check(target <= count, 'Insertion index out of range');
        c.addFrameAt(target);
      } else {
        frame(i);
        switch (a.action) {
          case 'select':
            c.setCurrentFrameIndex(i);
            break;
          case 'duplicate':
            c.duplicateFrameAt(i);
            break;
          case 'move':
            c.moveFrame(i, frame(a.to));
            c.setCurrentFrameIndex(a.to);
            break;
          case 'delete':
            check(count > 1, 'Cannot delete the only frame');
            if (!c.hasVisibleFrameAt(i)) c.toggleFrameVisibilityAt(i);
            c.removeFrameAt(i);
            break;
          case 'hide':
          case 'show':
            if (c.hasVisibleFrameAt(i) === (a.action === 'hide')) c.toggleFrameVisibilityAt(i);
            break;
          case 'next':
            c.selectNextFrame();
            break;
          case 'previous':
            c.selectPreviousFrame();
            break;
        }
      }
      break;
    }
    case 'layer': {
      const i = layer(a.index ?? c.getCurrentLayerIndex());
      if (['add', 'duplicate'].includes(a.action)) budget(width, height, count, layerCount + 1);
      if (a.action === 'delete') check(layerCount > 1, 'Cannot delete the only layer');
      if (a.action === 'mergeDown') check(i > 0, 'No lower layer');
      if (i !== c.getCurrentLayerIndex()) c.setCurrentLayerIndex(i);
      switch (a.action) {
        case 'add':
          c.createLayer(a.name);
          break;
        case 'duplicate':
          c.duplicateCurrentLayer();
          break;
        case 'delete':
          c.removeCurrentLayer();
          break;
        case 'mergeDown':
          c.mergeDownLayerAt(i);
          break;
        case 'up':
        case 'top':
          c.moveLayerUp(a.action === 'top');
          break;
        case 'down':
        case 'bottom':
          c.moveLayerDown(a.action === 'bottom');
          break;
        case 'rename':
          check(a.name, 'Supply name');
          c.renameLayerAt(i, a.name);
          emit('PISKEL_RESET');
          break;
        case 'opacity':
          check(a.opacity !== undefined, 'Supply opacity');
          c.setLayerOpacityAt(i, a.opacity);
          break;
      }
      break;
    }
    case 'brush':
      brush(a);
      break;
    case 'draw':
      check(
        a.strokes.every((b) => b.points.every(([x, y]) => current().containsPixel(x, y))),
        'Coordinates outside canvas',
      );
      for (const b of a.strokes) gesture(b);
      break;
    case 'set_pixels':
      check(
        a.pixels.every((p) => current().containsPixel(p.x, p.y)),
        'Coordinates outside canvas',
      );
      for (const p of a.pixels) current().setPixel(p.x, p.y, p.color);
      snapshot();
      break;
    case 'get_pixels': {
      const pixels = a.points.map(([x, y]) => {
        const v = current().getPixel(x, y);
        check(v !== null, 'Coordinates outside canvas');
        return { x, y, rgba: [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24] };
      });
      return { pixels };
    }
    case 'clear': {
      for (const l of a.allLayers ? c.getLayers() : [c.getCurrentLayer()]) {
        for (const f of a.allFrames ? l.getFrames() : [l.getFrameAt(c.getCurrentFrameIndex())]) f.clear();
      }
      snapshot();
      break;
    }
    case 'transform':
      app.transformationsController.applyTool(
        'tool-' + a.action,
        new MouseEvent('click', {
          metaKey: a.allLayers,
          ctrlKey: a.allLayers,
          shiftKey: a.allFrames,
          altKey: a.alternate,
        }),
      );
      break;
    case 'selection': {
      const sel = selection.currentSelection;
      if (a.action === 'paste') {
        check(window.piskelClipboard?.length, 'Nothing copied');
        selection.pastePixelsOnCurrentFrame_(
          window.piskelClipboard.map((p) => ({ ...p, col: p.col + a.dx, row: p.row + a.dy })),
        );
      } else if (a.action === 'dismiss') dismiss();
      else {
        check(sel, 'Use draw with rectangle-select, shape-select or lasso-select first');
        switch (a.action) {
          case 'copy':
          case 'cut':
            sel.fillSelectionFromFrame(current());
            window.piskelClipboard = structuredClone(sel.pixels);
            if (a.action === 'cut') selection.erase();
            break;
          case 'erase':
            selection.erase();
            break;
          case 'fill':
            for (const p of sel.pixels)
              current().setPixel(p.col, p.row, a.color ?? app.selectedColorsService.getPrimaryColor());
            snapshot();
            break;
          case 'move':
            sel.move(a.dx, a.dy);
            d.overlayFrame.clear();
            d.currentToolBehavior.drawSelectionOnOverlay_(d.overlayFrame);
            break;
          case 'commit':
            selection.commit();
            break;
        }
      }
      break;
    }
    case 'history': {
      const target = h.currentIndex + (a.action === 'undo' ? -a.steps : a.steps);
      check(target >= 0 && target < h.stateQueue.length, 'History limit reached');
      dismiss();
      h.lastLoadState = -1;
      await new Promise((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          window.$.unsubscribe('HISTORY_STATE_LOADED', done);
          resolve();
        };
        const timer = setTimeout(() => {
          window.$.unsubscribe('HISTORY_STATE_LOADED', done);
          reject(new Error('History restore timed out'));
        }, 8000);
        window.$.subscribe('HISTORY_STATE_LOADED', done);
        h.loadState(target);
      });

      check(h.currentIndex === target, 'History not restored');
      break;
    }
    case 'session_saves': {
      const store = app.indexedDbStorageService;
      const id = a.name ?? c.getPiskel().getDescriptor().name;
      if (a.action === 'save') {
        const serialized = c.serialize();
        await store.save_(id, c.getPiskel().getDescriptor().description, Date.now(), serialized);
      }
      if (a.action === 'delete') {
        check(a.name, 'Specify the name of the save');
        await store.remove(id);
      }
      if (a.action === 'load') {
        const saved = await store.piskelDatabase.get(id);
        check(saved, 'No such session save');
        replace(await decode(JSON.parse(saved.serialized)), true);
      }
      return { saves: await store.getKeys(), project: state() };
    }
    case 'backups': {
      const backup = app.backupService;
      if (a.action === 'backup') await backup.backup();
      if (a.action === 'restore') {
        check(a.id !== undefined, 'Supply the snapshot id');
        const item = await backup.backupDatabase.getSnapshot(a.id);
        check(item, 'No such snapshot');
        replace(await decode(JSON.parse(item.serialized)), false);
      }
      const items = await backup.getSnapshotsBySessionId(app.sessionId);
      return { snapshots: items.map(({ serialized, ...summary }) => summary), project: state() };
    }
    case 'import_palette': {
      const blob = Uint8Array.from(atob(a.bytes), (s) => s.charCodeAt(0));
      const file = new File([blob], a.name, { type: a.type });
      const palette = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Palette import timed out')), 8000);
        app.paletteImportService.read(
          file,
          (p) => {
            clearTimeout(timer);
            resolve(p);
          },
          (err) => {
            clearTimeout(timer);
            reject(new Error(err || 'Invalid palette'));
          },
        );
      });
      check(palette.colors.length <= 256, 'Palette exceeds 256 colors');
      app.paletteService.savePalette(palette);
      app.palettesListController.selectPalette(palette.id);
      return { id: palette.id, name: palette.name, colors: palette.colors };
    }
    case 'export_palette': {
      const pal = app.paletteService.getPaletteById(a.id ?? settings.get('SELECTED_PALETTE'));
      check(pal, 'Unknown palette');
      const rows = pal.getColors().map((color) => {
        const { r, g, b } = window.tinycolor(color).toRgb();
        return [r, g, b].map((v) => String(v).padStart(3, ' ')).join(' ') + '  ' + color;
      });
      return ['GIMP Palette', 'Name: ' + pal.name, 'Columns: 8', '#', ...rows, ''].join('\n');
    }
    case 'palette': {
      const service = app.paletteService;
      const existing = a.id && service.getPaletteById(a.id);
      if (a.action === 'save') {
        check(a.colors && a.name, 'Supply name and colors');
        check(!a.id || existing instanceof Palette, 'Unknown or read-only palette');
        const id = a.id || crypto.randomUUID();
        service.savePalette(new Palette(id, a.name, a.colors));
        app.palettesListController.selectPalette(id);
      } else if (a.action === 'delete') {
        check(existing instanceof Palette, 'Unknown or read-only palette');
        app.palettesListController.selectPalette('__current-colors');
        service.deletePaletteById(a.id);
      } else if (a.action === 'select') {
        check(existing, 'Unknown palette');
        app.palettesListController.selectPalette(a.id);
      }
      return {
        selected: settings.get('SELECTED_PALETTE'),
        palettes: service.getPalettes().map((p) => ({ name: p.name, id: p.id, colors: p.getColors() })),
      };
    }
    case 'preferences': {
      for (const [key, value] of Object.entries(a)) settings.set(key, value);
      return Object.fromEntries(
        Object.keys(settings.KEY_TO_DEFAULT_VALUE_MAP_).map((key) => [key, settings.get(key)]),
      );
    }
    case 'viewport':
      if (a.fit) {
        d.resetZoom_();
        d.setOffset(0, 0);
      }
      if (a.zoom) d.setZoom_(a.zoom);
      if (a.x !== undefined || a.y !== undefined) d.setOffset(a.x ?? 0, a.y ?? 0);
      return { zoom: d.renderer.getZoom(), offset: d.renderer.offset };
    case 'shortcuts': {
      const svc = app.shortcutService;
      if (a.action === 'reset') svc.restoreDefaultShortcuts();
      if (a.action === 'set') {
        const sc = svc.getShortcutById(a.id);
        check(sc?.isEditable() && a.key, 'Supply editable shortcut id and key');
        svc.updateShortcut(sc, a.key);
        check(sc.getKeys().includes(a.key), 'Key is reserved');
      }
      return svc
        .getShortcuts()
        .map((s) => ({
          id: s.getId(),
          description: s.getDescription(),
          keys: s.getKeys(),
          editable: s.isEditable(),
        }));
    }
    case 'current_colors': {
      // The UI palette refresh is throttled. A tool called just after drawing
      // needs the colors in this revision, even before the next browser tick.
      const colors = new Set();
      for (const l of c.getLayers())
        for (const f of l.getFrames())
          for (const pixel of f.pixels) {
            if (pixel) colors.add(pixel);
            if (colors.size > 256) break;
          }
      return {
        colors: [...colors]
          .slice(0, 256)
          .map(
            (v) =>
              '#' +
              [v & 255, (v >>> 8) & 255, (v >>> 16) & 255]
                .map((n) => n.toString(16).padStart(2, '0'))
                .join(''),
          ),
        truncated: colors.size > 256,
      };
    }
    case 'render': {
      const indices =
        a.indices?.map(frame) ??
        (a.visibleOnly ? c.getVisibleFrameIndexes() : Array.from({ length: count }, (_, i) => i));
      check(indices.length, 'No frames to render');
      const l = a.layer === undefined ? null : c.getLayerAt(layer(a.layer));
      budget(width, height, indices.length, 1);
      if (a.splitLayers) {
        check(!l, 'Choose layer or splitLayers, not both');
        budget(width, height, indices.length, layerCount);
        return {
          width,
          height,
          fps: c.getFPS(),
          indices,
          layers: c.getLayers().map((layer) => ({
            name: layer.getName(),
            images: indices.map((i) => FrameUtils.toImage(layer.getFrameAt(i)).toDataURL().split(',')[1]),
          })),
        };
      }
      return {
        width,
        height,
        fps: c.getFPS(),
        indices,
        images: indices.map((i) => {
          const canvas = l ? FrameUtils.toImage(l.getFrameAt(i)) : c.renderFrameAt(i, true);
          return canvas.toDataURL('image/png').split(',')[1];
        }),
      };
    }
    default:
      throw new Error('Unknown command');
  }
  return state();
}
