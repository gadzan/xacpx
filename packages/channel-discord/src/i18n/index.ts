import { createChannelMessageCatalog } from "xacpx/plugin-api";
import type { DiscordMessages } from "./messages.js";
import { en } from "./en.js";
import { zh } from "./zh.js";

export type { DiscordMessages } from "./messages.js";

const catalog = createChannelMessageCatalog<DiscordMessages>(en, zh);

export const setChannelLocale = catalog.setChannelLocale;

export function t(): DiscordMessages {
  return catalog.t();
}
