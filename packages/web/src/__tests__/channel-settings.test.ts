import { describe, expect, it } from "vitest";
import type { ChannelStatusRow } from "@ganglion/xacpx-relay-protocol";
import {
  channelRowView,
  groupChannelRows,
  OFFICIAL_CHANNEL_PACKAGES,
  officialChannelInstalled,
  officialChannelSpec,
} from "../settings/channel-status-view";

function row(overrides: Partial<ChannelStatusRow> = {}): ChannelStatusRow {
  return {
    type: "feishu",
    accountId: null,
    installed: "installed",
    enabled: true,
    configured: true,
    verification: { state: "unverified" },
    connection: { state: "unknown" },
    ...overrides,
  };
}

describe("IM-013 v1.2 first-hit priorities", () => {
  it("P1 not_installed outranks every other fact", () => {
    const view = channelRowView(row({ installed: "not_installed", enabled: false, configured: false, connection: { state: "connected" } }));
    expect(view.priority).toBe("not_installed");
    expect(view.headlineKey).toBe("notInstalled");
  });

  it("P2 load_failed outranks disabled", () => {
    const view = channelRowView(row({ installed: "load_failed", enabled: false }));
    expect(view.priority).toBe("load_failed");
    expect(view.tone).toBe("danger");
  });

  it("P3 disabled keeps the 已停用 headline whatever configured says", () => {
    for (const configured of [true, false, null] as const) {
      const view = channelRowView(row({ enabled: false, configured }));
      expect(view.priority).toBe("disabled");
      expect(view.headlineKey).toBe("disabled");
    }
  });

  it("P4 configured=null is unknown, never not-configured", () => {
    const view = channelRowView(row({ configured: null }));
    expect(view.priority).toBe("config_unknown");
    expect(view.headlineKey).toBe("configUnknown");
  });

  it("P5 not configured", () => {
    const view = channelRowView(row({ configured: false }));
    expect(view.priority).toBe("not_configured");
  });

  it("P6 observed connected lights alone, unverified stays secondary", () => {
    const view = channelRowView(row({ connection: { state: "connected" } }));
    expect(view.priority).toBe("connected");
    expect(view.headlineKey).toBe("connected");
    expect(view.tone).toBe("success");
  });

  it("P6 also wins over a verification failure", () => {
    const view = channelRowView(row({
      connection: { state: "connected" },
      verification: { state: "failed", verifiedAt: 100, errorCode: "auth_rejected" },
    }));
    expect(view.priority).toBe("connected");
  });

  it("P7 verification failure carries the desensitized code", () => {
    const view = channelRowView(row({ verification: { state: "failed", verifiedAt: 100, errorCode: "auth_rejected" } }));
    expect(view.priority).toBe("verify_failed");
    expect(view.code).toBe("auth_rejected");
    expect(view.tone).toBe("danger");
  });

  it("P8 abnormal connection states map to their own headlines", () => {
    expect(channelRowView(row({ connection: { state: "reconnecting", errorCode: "network_unreachable" } })).headlineKey).toBe("reconnecting");
    expect(channelRowView(row({ connection: { state: "disconnected" } })).headlineKey).toBe("disconnected");
    const conflict = channelRowView(row({ connection: { state: "conflict", errorCode: "conflict_duplicate" } }));
    expect(conflict.priority).toBe("connection_abnormal");
    expect(conflict.headlineKey).toBe("conflict");
    expect(conflict.code).toBe("conflict_duplicate");
  });

  it("P9 verified+unknown never falls back to 未验证", () => {
    const view = channelRowView(row({ verification: { state: "verified", verifiedAt: 42 } }));
    expect(view.priority).toBe("verified");
    expect(view.headlineKey).toBe("verified");
    expect(view.verifiedAt).toBe(42);
  });

  it("P10 configured but unobserved stays neutral 未验证", () => {
    const view = channelRowView(row());
    expect(view.priority).toBe("configured_unobserved");
    expect(view.headlineKey).toBe("unverified");
    expect(view.tone).toBe("neutral");
  });

  it("no row invents connected from enabled+configured", () => {
    const view = channelRowView(row({ enabled: true, configured: true }));
    expect(view.headlineKey).not.toBe("connected");
  });
});

describe("grouping and boundaries", () => {
  it("groups per channel keeping account rows independent", () => {
    const groups = groupChannelRows({
      generatedAt: 1,
      channelErrors: {},
      channels: [
        row({ type: "discord", accountId: "acct-a", connection: { state: "connected" } }),
        row({ type: "discord", accountId: "acct-b", enabled: false }),
        row({ type: "feishu" }),
      ],
    });
    expect(groups.map((g) => g.type)).toEqual(["discord", "feishu"]);
    expect(groups[0].rows.map((r) => r.view?.priority)).toEqual(["connected", "disabled"]);
  });

  it("relay and web are boundary rows with no IM view", () => {
    const groups = groupChannelRows({
      generatedAt: 1,
      channelErrors: {},
      channels: [row({ type: "relay" }), row({ type: "web" })],
    });
    expect(groups.every((g) => g.boundary && g.rows.every((r) => r.view === null))).toBe(true);
  });
});

describe("official channel install specs come only from the catalog", () => {
  const catalog = [
    { id: "channel-discord", name: "@ganglion/xacpx-channel-discord", spec: "@ganglion/xacpx-channel-discord@latest", installed: false },
    { id: "channel-feishu", name: "@ganglion/xacpx-channel-feishu", spec: "@ganglion/xacpx-channel-feishu@1.2.3", installed: true },
    { id: "other-tool", name: "some-other-package", spec: "some-other-package@latest", installed: false },
  ];

  it("returns the catalog's actual spec for the channel package", () => {
    expect(officialChannelSpec(catalog, "discord")).toBe("@ganglion/xacpx-channel-discord@latest");
    expect(officialChannelSpec(catalog, "feishu")).toBe("@ganglion/xacpx-channel-feishu@1.2.3");
  });

  it("returns null when the catalog has no such package (no invented spec)", () => {
    expect(officialChannelSpec(catalog, "weixin")).toBeNull();
    expect(officialChannelSpec(catalog, "unknown-type")).toBeNull();
    expect(officialChannelSpec([], "discord")).toBeNull();
  });

  it("installed recognition follows the catalog entry, scoped by package name", () => {
    expect(officialChannelInstalled(catalog, "feishu")).toBe(true);
    expect(officialChannelInstalled(catalog, "discord")).toBe(false);
    expect(officialChannelInstalled(catalog, "weixin")).toBe(false);
  });

  it("every official package name is a scoped ganglion channel package", () => {
    Object.values(OFFICIAL_CHANNEL_PACKAGES).forEach((pkg) => {
      expect(pkg.startsWith("@ganglion/xacpx-channel-")).toBe(true);
    });
  });
});
