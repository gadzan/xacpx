import { createChannelMessageCatalog } from "xacpx/plugin-api";
import type { FeishuMessages } from "./messages.js";
import { en } from "./en.js";
import { zh } from "./zh.js";

export type { FeishuMessages } from "./messages.js";

const catalog = createChannelMessageCatalog<FeishuMessages>(en, zh);

export const setChannelLocale = catalog.setChannelLocale;

export function t(): FeishuMessages {
  return catalog.t();
}
