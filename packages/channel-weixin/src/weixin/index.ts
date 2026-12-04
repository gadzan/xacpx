export type { Agent, ChatRequest, ChatResponse } from "xacpx/plugin-api";
export { login, start, logout, isLoggedIn } from "./bot.js";
export type { LoginOptions, StartOptions } from "./bot.js";

// Internal exports needed by xacpx for streaming reply
export { sendMessageWeixin, markdownToPlainText } from "./messaging/send.js";
export {
  getContextToken,
  setContextToken,
  restoreContextTokens,
  clearContextTokensForAccount,
  findAccountIdsByContextToken,
} from "./messaging/inbound.js";
export { resolveWeixinAccount, listWeixinAccountIds, clearAllWeixinAccounts } from "./auth/accounts.js";
