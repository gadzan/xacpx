import type { ChannelDoctorFinding } from "xacpx/plugin-api";

import { listWeixinAccountIds, resolveWeixinAccount } from "./weixin/index.js";

export function diagnoseWeixin(): ChannelDoctorFinding[] {
  const accounts = listWeixinAccountIds().map((accountId) => {
    try {
      return { accountId, account: resolveWeixinAccount(accountId) };
    } catch (error) {
      return { accountId, error: error instanceof Error ? error.message : String(error) };
    }
  });
  const loggedIn = accounts.some((entry) => "account" in entry && entry.account?.configured === true);
  return [{
    level: loggedIn ? "ok" : "warn",
    code: loggedIn ? "wechat.logged_in" : "wechat.not_logged_in",
    message: loggedIn ? "WeChat is logged in." : "WeChat is not logged in.",
    ...(loggedIn ? {} : { suggestion: "xacpx channel login weixin" }),
    details: {
      loggedIn,
      accountIds: accounts.map((entry) => entry.accountId).join(",") || "(none)",
    },
  }];
}
