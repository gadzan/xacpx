import { getLocale, type Locale } from "../../i18n/index.js";

/**
 * Per-plugin message catalog with its own locale.
 *
 * The plugin bundle (`plugin-api.js`) and the daemon bundle (`cli.js`) carry
 * INDEPENDENT i18n state, so `getLocale()` inside a plugin can never observe the
 * daemon's `setLocale(config.language)`. The daemon therefore passes the
 * resolved locale BY VALUE through `ChannelStartInput.locale`, and the channel
 * records it here at `start()`. `getLocale()` remains a best-effort fallback.
 */
export interface ChannelMessageCatalog<T> {
  /** Called by the channel at start() with ChannelStartInput.locale. */
  setChannelLocale(locale: Locale): void;
  getChannelLocale(): Locale;
  t(): T;
}

export function createChannelMessageCatalog<T>(en: T, zh: T): ChannelMessageCatalog<T> {
  let active: Locale | null = null;
  return {
    setChannelLocale(locale) {
      active = locale;
    },
    getChannelLocale() {
      return active ?? getLocale();
    },
    t() {
      return (active ?? getLocale()) === "zh" ? zh : en;
    },
  };
}
