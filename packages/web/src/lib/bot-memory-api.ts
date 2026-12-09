import { createXacpxClient, type XacpxClient } from "../sdk/xacpx-client";

export const BOT_MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export type BotMemoryType = (typeof BOT_MEMORY_TYPES)[number];
export const BOT_MEMORY_TITLE_MAX = 100;
export const BOT_MEMORY_BODY_MAX_BYTES = 56 * 1024;
export const BOT_MEMORY_ABOUT_ME_MAX_BYTES = 8 * 1024;
export const BOT_MEMORY_CHANGED = "bot-memory-changed";

export interface BotMemorySummary {
  filename: string;
  type: BotMemoryType;
  title: string;
  preview: string;
  updatedAt: string;
}

export interface BotMemoryDetail {
  filename: string;
  type: BotMemoryType;
  title: string;
  body: string;
  updatedAt: string;
}

export interface BotMemoryList {
  threadId: string;
  enabled: boolean;
  aboutMe: string;
  entries: BotMemorySummary[];
}

export interface BotMemoryConfig {
  enabled: boolean;
  aboutMe: string;
}

export interface BotMemoryApi {
  list(query?: string): Promise<BotMemoryList>;
  read(filename: string): Promise<BotMemoryDetail>;
  create(input: { type: BotMemoryType; title: string; body: string }): Promise<BotMemoryDetail>;
  update(input: { filename: string; title: string; body: string; expectedUpdatedAt: string }): Promise<BotMemoryDetail>;
  delete(input: { filename: string; expectedUpdatedAt: string }): Promise<{ deleted: boolean }>;
  setConfig(input: { enabled?: boolean; aboutMe?: string }): Promise<BotMemoryConfig>;
}

type RpcClient = Pick<XacpxClient, "rpc">;

let sharedClient: RpcClient | undefined;

function client(): RpcClient {
  sharedClient ??= createXacpxClient();
  return sharedClient;
}

export function createBotMemoryApi(threadId: string, rpcClient: RpcClient = client(), instanceId?: string): BotMemoryApi {
  const rpc = <T>(name: string, input: unknown) => rpcClient.rpc<T>(name, input, instanceId ? { instanceId } : undefined);
  return {
    list: (query) => rpc<BotMemoryList>("plugin.memory.list", { threadId, ...(query ? { query } : {}) }),
    read: (filename) => rpc<BotMemoryDetail>("plugin.memory.read", { threadId, filename }),
    create: (input) => rpc<BotMemoryDetail>("plugin.memory.create", { threadId, ...input }),
    update: (input) => rpc<BotMemoryDetail>("plugin.memory.update", { threadId, ...input }),
    delete: (input) => rpc<{ deleted: boolean }>("plugin.memory.delete", { threadId, ...input }),
    setConfig: (input) => rpc<BotMemoryConfig>("plugin.memory.set_config", { threadId, ...input }),
  };
}

export function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

export function isBotMemoryConflict(error: unknown): boolean {
  return errorCode(error) === "precondition-failed"
    && (error instanceof Error ? error.message : String(error)).includes(BOT_MEMORY_CHANGED);
}

export function isBotMemoryMissing(error: unknown): boolean {
  return errorCode(error) === "not-found";
}

export function normalizeBotMemoryTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function botMemoryBodyBytes(value: string): number {
  return new TextEncoder().encode(value).length;
}
