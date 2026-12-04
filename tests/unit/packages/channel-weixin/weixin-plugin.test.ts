import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import plugin, { WeixinChannel, weixinCliProvider } from "../../../../packages/channel-weixin/src/index";
import { validateWeacpxPlugin } from "../../../../src/plugins/validate-plugin";

test("@ganglion/xacpx-channel-weixin exports a valid plugin definition", () => {
  const validated = validateWeacpxPlugin(plugin, "@ganglion/xacpx-channel-weixin", { currentXacpxVersion: "0.24.11-beta.0" });

  expect(validated.name).toBe("@ganglion/xacpx-channel-weixin");
  expect(validated.channels?.map((channel) => channel.type)).toEqual(["weixin"]);
  expect(validated.channels?.[0]?.cliProvider?.type).toBe("weixin");
  expect(validated.channels?.[0]?.cliProvider?.supportsLogin).toBe(true);
});

test("@ganglion/xacpx-channel-weixin declares compatibility metadata", () => {
  expect(plugin.apiVersion).toBe(1);
  expect(plugin.minXacpxVersion).toBe("0.24.11-beta.0");
  const pkg = JSON.parse(readFileSync("packages/channel-weixin/package.json", "utf8")) as {
    peerDependencies: { xacpx: string };
    dependencies: { "qrcode-terminal": string };
  };
  expect(pkg.peerDependencies.xacpx).toBe(">=0.24.11-beta.0");
  expect(pkg.dependencies["qrcode-terminal"]).toBe("^0.12.0");
  expect(() => validateWeacpxPlugin(plugin, "@ganglion/xacpx-channel-weixin", { currentXacpxVersion: "0.23.0" })).toThrow();
});

test("weixin plugin factory creates the WeixinChannel runtime", () => {
  const channel = plugin.channels?.[0]?.factory({});

  expect(channel).toBeInstanceOf(WeixinChannel);
  expect(channel?.id).toBe("weixin");
  expect(weixinCliProvider.type).toBe("weixin");
});
