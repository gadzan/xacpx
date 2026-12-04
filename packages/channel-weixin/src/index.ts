import type { XacpxPlugin } from "xacpx/plugin-api";

import { WeixinChannel } from "./channel.js";
import { weixinCliProvider } from "./weixin-provider.js";

export { WeixinChannel } from "./channel.js";
export { weixinCliProvider } from "./weixin-provider.js";

const plugin: XacpxPlugin = {
  apiVersion: 1,
  name: "@ganglion/xacpx-channel-weixin",
  minXacpxVersion: "0.24.11-beta.0",
  channels: [
    {
      type: "weixin",
      factory: (_options, deps) => new WeixinChannel(deps?.mediaStore, deps?.allowedMediaRoots),
      cliProvider: weixinCliProvider,
    },
  ],
};

export default plugin;
