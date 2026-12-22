import { type App, app } from "./app";
import { Frame } from "./model/Frame";
import { Layer } from "./model/Layer";
import { Palette } from "./model/Palette";
import { Piskel } from "./model/Piskel";
import { HistoryService } from "./service/HistoryService";
import { FrameUtils } from "./utils/FrameUtils";
import { UserSettings } from "./utils/UserSettings";
import { colorToInt } from "./utils/core";
import { Deserializer } from "./utils/serialization/Deserializer";

/** Browser-only handles for boot, tests and MCP. No Node APIs or transport. */
export type WindowBridge = {
  app: App;
  _releaseVersion: string | undefined;
  utils: { colorToInt: typeof colorToInt; FrameUtils: typeof FrameUtils };
  model: { Frame: typeof Frame; Layer: typeof Layer; Piskel: typeof Piskel };
  service: { HistoryService: typeof HistoryService };
  automation: {
    Palette: typeof Palette;
    UserSettings: typeof UserSettings;
    Deserializer: typeof Deserializer;
  };
};

window.pskl = {
  app,
  _releaseVersion: undefined,
  utils: { colorToInt, FrameUtils },
  model: { Frame, Layer, Piskel },
  service: { HistoryService },
  automation: { Palette, UserSettings, Deserializer }
};
