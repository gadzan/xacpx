import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { AppLogger } from "../logging/app-logger";
export interface ConfigWatcherOptions {
  configPath: string;
  onChange: () => void;
  debounceMs?: number;
  logger?: AppLogger;
  watchFactory?: typeof watch;
}
export interface ConfigWatcher {
  close: () => void;
}
export function startConfigWatcher(options: ConfigWatcherOptions): ConfigWatcher {
  const { configPath, onChange, debounceMs = 100, logger } = options;
  const watchFactory = options.watchFactory ?? watch;
  const dir = dirname(configPath);
  const target = basename(configPath);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;
  const fire = (): void => {
    timer = undefined;
    try {
      onChange();
    } catch (error) {
      void logger?.error("config.watch.callback_failed", "config watch callback threw", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  try {
    watcher = watchFactory(dir, { persistent: false }, (_event, filename) => {
      if (filename !== null && basename(filename.toString()) !== target) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(fire, debounceMs);
    });
    watcher.on("error", (error) => {
      void logger?.error("config.watch.error", "config watcher errored", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } catch (error) {
    void logger?.error("config.watch.start_failed", "could not start config watcher", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return {
    close: () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      watcher?.close();
      watcher = undefined;
    },
  };
}
