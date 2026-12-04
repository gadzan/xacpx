import { createChannelMessageCatalog } from "xacpx/plugin-api";
import type { YuanbaoMessages } from "./messages.js";
import { en } from "./en.js";
import { zh } from "./zh.js";

export type { YuanbaoMessages } from "./messages.js";

const catalog = createChannelMessageCatalog<YuanbaoMessages>(en, zh);

export const setChannelLocale = catalog.setChannelLocale;

export function t(): YuanbaoMessages {
  return catalog.t();
}
