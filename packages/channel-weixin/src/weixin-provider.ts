import type { ChannelCliInput, ChannelCliParseResult, ChannelCliProvider, ChannelCliIo, ChannelCliValidationIssue, ChannelDoctorFinding } from "xacpx/plugin-api";
import type { ChannelRuntimeConfig } from "xacpx/plugin-api";
import { listWeixinAccountIds, loadWeixinAccount } from "./weixin/auth/accounts.js";
import { diagnoseWeixin } from "./weixin-doctor.js";

export const weixinCliProvider: ChannelCliProvider = {
  type: "weixin",
  displayName: "Weixin",
  supportsLogin: true,

  parseAddArgs(args: string[]): ChannelCliParseResult {
    if (args.length > 0) return { ok: false, message: `unknown weixin options: ${args.join(" ")}` };
    return { ok: true, input: {} };
  },

  buildDefaultConfig(_input: ChannelCliInput): ChannelRuntimeConfig {
    return { id: "weixin", type: "weixin", enabled: true };
  },

  validateConfig(config: ChannelRuntimeConfig): ChannelCliValidationIssue[] {
    const issues: ChannelCliValidationIssue[] = [];
    if (config.id !== "weixin") issues.push({ kind: "invalid-config", message: "weixin channel id must be weixin" });
    if (config.type !== "weixin") issues.push({ kind: "invalid-config", message: "weixin channel type must be weixin" });
    return issues;
  },

  isAccountConfigured(): boolean {
    // Weixin has no config-file secret: configured means the indexed account
    // file holds a token — the same fact isLoggedIn() derives. Read-only.
    return listWeixinAccountIds().some((id) => {
      const account = loadWeixinAccount(id);
      return typeof account?.token === "string" && account.token.trim().length > 0;
    });
  },

  renderSummary(config: ChannelRuntimeConfig): string[] {
    return [`type: ${config.type}`, `enabled: ${config.enabled}`];
  },

  async promptForMissingFields(input: ChannelCliInput, _io: ChannelCliIo): Promise<ChannelCliInput> {
    return input;
  },

  diagnose(): ChannelDoctorFinding[] {
    return diagnoseWeixin();
  },
};
