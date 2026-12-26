import { describe, expect, test } from "bun:test";

import {
  PERMISSION_TRUNCATION_MARKER,
  PERMISSION_UNSERIALIZABLE_PLACEHOLDER,
  summarizePermissionRequest,
} from "../../../src/permissions/permission-summary.js";
import {
  autoReviewImAskText,
  autoReviewImFallbackText,
  autoReviewImReceiptText,
} from "../../../src/bridge/engine/runtime/auto-review-notice.js";
import { buildPermissionContent } from "../../../packages/channel-discord/src/permission-ui.js";
import type { ChannelPermissionRequest } from "../../../src/channels/types.js";

/**
 * AUTO-017 §6 / AUTO-002 I-1..I-5 pins:
 * - I-1 ask line + <=800 preview + `…（已截断）` marker + `<无法序列化>`
 * - I-2 Weixin: three elements present, no steering copy
 * - I-3 Feishu/Discord/Yuanbao: Full-access + higher-risk, no 默认权限
 * - I-4 quota vs no-model texts distinct with §6 semantics
 * - I-5 block shape + ✅/❌/⌛ receipts (mapping pin; Discord card pin below)
 */
describe("AUTO-017 IM copy I-1..I-5", () => {
  test("I-1 ask line carries reason prefix verbatim (zh/en)", () => {
    expect(autoReviewImAskText("命令需要额外权限", "zh")).toBe("自动审批需要你决定：命令需要额外权限");
    expect(autoReviewImAskText("needs sudo", "en")).toBe("Auto-review needs your decision: needs sudo");
    expect(autoReviewImAskText(undefined, "zh")).toBe("自动审批需要你决定");
  });

  test("I-1 preview bounded at 800 with pinned truncation marker", () => {
    const huge = "x".repeat(5000);
    const summary = summarizePermissionRequest({ title: "Run", kind: "execute", rawInput: { command: huge } });
    expect(summary.summary).toBeDefined();
    expect(summary.summary!.length).toBeLessThanOrEqual(800);
    expect(summary.summary).toEndWith(PERMISSION_TRUNCATION_MARKER);
    expect(PERMISSION_TRUNCATION_MARKER).toBe("…（已截断）");
  });

  test("I-1 unserializable payload shows pinned placeholder", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const summary = summarizePermissionRequest({ title: "Run", kind: "execute", rawInput: { nested: cyclic } });
    // A present-but-unsummarizable object payload must surface the marker
    // (title/kind alone would mislead the approver).
    expect(summary.summary).toBe(PERMISSION_UNSERIALIZABLE_PLACEHOLDER);
    expect(PERMISSION_UNSERIALIZABLE_PLACEHOLDER).toBe("<无法序列化>");
  });

  test("I-2 weixin unavailable: three elements, no steering, no Full-access promise", () => {
    for (const reason of ["quota_exhausted", "no_available_model", "timeout", "configuration_unavailable"] as const) {
      const text = autoReviewImFallbackText(reason, "weixin", "zh");
      expect(text).toContain("不一定支持「完全访问」");
      expect(text).toContain("直接确认");
      expect(text).toContain("如有待处理的请求");
      expect(text).not.toContain("想少被打断");
      expect(text).not.toContain("可把任务切到");
    }
  });

  test("I-3 feishu/discord/yuanbao unavailable: Full access + higher risk, never 默认权限", () => {
    for (const channel of ["feishu", "discord", "yuanbao"] as const) {
      const text = autoReviewImFallbackText("timeout", channel, "zh");
      expect(text).toContain("完全访问");
      expect(text).toContain("风险更高");
      expect(text).not.toContain("默认权限");
    }
  });

  test("I-4 quota vs no-model texts are distinct with §6 semantics", () => {
    const quota = autoReviewImFallbackText("quota_exhausted", "feishu", "zh");
    const noModel = autoReviewImFallbackText("no_available_model", "feishu", "zh");
    expect(quota).not.toBe(noModel);
    expect(quota).toContain("检查用量或计费");
    expect(noModel).toContain("启用可用模型");
    expect(quota).not.toContain("启用可用模型");
    expect(noModel).not.toContain("检查用量或计费");
  });

  test("I-5 receipts map to ✅/❌/⌛ pinned vocabulary", () => {
    expect(autoReviewImReceiptText("allow_once", "zh")).toBe("✅ 已允许（仅本次）");
    expect(autoReviewImReceiptText("reject_once", "zh")).toBe("❌ 已拒绝");
    expect(autoReviewImReceiptText("expired", "zh")).toBe("⌛ 本次确认已失效");
    expect(autoReviewImReceiptText("allow_once", "en")).toContain("✅");
    expect(autoReviewImReceiptText("reject_once", "en")).toContain("❌");
    expect(autoReviewImReceiptText("expired", "en")).toContain("⌛");
  });

  test("Discord card carries ask line + unavailable group copy with escaping (I-1/I-3)", () => {
    const base: ChannelPermissionRequest = {
      requestId: "r1",
      chatKey: "discord:default:g:c1",
      requester: { senderId: "u1" },
      toolCallId: "t1",
      title: "Run shell command",
      kind: "execute",
      summary: "command: npm run test",
      availableOutcomes: ["allow_once", "reject_once"],
      expiresAt: Date.now() + 60_000,
      signal: new AbortController().signal,
    };
    // Discord renders in the daemon/channel locale (en in this harness);
    // the ask prefix + escaping must hold in whichever locale is active.
    const ask = buildPermissionContent({ ...base, autoReviewReason: "命令 `rm` 需要确认" });
    expect(ask).toContain("needs your decision");
    expect(ask).toContain("命令");
    expect(ask).toContain("\\`rm\\`");
    const unavailable = buildPermissionContent({
      ...base,
      autoReviewUnavailable: true,
      autoReviewUnavailableReason: "quota_exhausted",
    });
    expect(unavailable).toContain("exhausted its quota");
    expect(unavailable).toContain("Full access");
    expect(unavailable).toContain("higher risk");
    expect(unavailable).not.toContain("默认权限");
  });
});
