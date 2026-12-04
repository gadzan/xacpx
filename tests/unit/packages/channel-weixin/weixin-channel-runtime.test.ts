import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WeixinChannel } from "../../../../packages/channel-weixin/src/index.js";

test("WeixinChannel exposes the message channel runtime surface", () => {
  const channel = new WeixinChannel();
  expect(channel.id).toBe("weixin");
  expect(typeof channel.isLoggedIn).toBe("function");
  expect(typeof channel.login).toBe("function");
  expect(typeof channel.logout).toBe("function");
  expect(typeof channel.start).toBe("function");
  expect(typeof channel.notifyTaskCompletion).toBe("function");
  expect(typeof channel.notifyTaskProgress).toBe("function");
  expect(typeof channel.sendCoordinatorMessage).toBe("function");
});

test("notifyTaskCompletion throws before start is called", async () => {
  const channel = new WeixinChannel();
  await expect(
    channel.notifyTaskCompletion({
      taskId: "t1",
      sourceHandle: "s1",
      sourceKind: "worker",
      coordinatorSession: "c1",
      workerSession: "w1",
      workspace: "ws",
      targetAgent: "agent",
      task: "do something",
      status: "completed",
      summary: "",
      resultText: "done",
      createdAt: "2026-05-03T00:00:00.000Z",
      updatedAt: "2026-05-03T00:00:00.000Z",
    }),
  ).rejects.toThrow("WeixinChannel.start() must be called before orchestration delivery");
});

test("notifyTaskProgress throws before start is called", async () => {
  const channel = new WeixinChannel();
  await expect(
    channel.notifyTaskProgress(
      {
        taskId: "t1",
        sourceHandle: "s1",
        sourceKind: "worker",
        coordinatorSession: "c1",
        workerSession: "w1",
        workspace: "ws",
        targetAgent: "agent",
        task: "do something",
        status: "running",
        summary: "",
        resultText: "",
        createdAt: "2026-05-03T00:00:00.000Z",
        updatedAt: "2026-05-03T00:00:00.000Z",
      },
      "progress text",
    ),
  ).rejects.toThrow("WeixinChannel.start() must be called before orchestration delivery");
});

test("sendCoordinatorMessage throws before start is called", async () => {
  const channel = new WeixinChannel();
  await expect(
    channel.sendCoordinatorMessage({
      coordinatorSession: "c1",
      chatKey: "wx:user",
      text: "hello",
    }),
  ).rejects.toThrow("WeixinChannel.start() must be called before orchestration delivery");
});

test("stop() is non-destructive: keeps account credentials; logout() still clears them", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "xacpx-weixin-stop-"));
  const prevStateDir = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = stateDir;
  try {
    const { saveWeixinAccount, registerWeixinAccountId, listWeixinAccountIds } = await import(
      "../../../../packages/channel-weixin/src/weixin/auth/accounts.js"
    );
    saveWeixinAccount("acct-1", { token: "tok-1", baseUrl: "https://example.com" });
    registerWeixinAccountId("acct-1");
    expect(listWeixinAccountIds()).toEqual(["acct-1"]);
    const accountFile = path.join(stateDir, "openclaw-weixin", "accounts", "acct-1.json");
    expect(fs.existsSync(accountFile)).toBe(true);

    const channel = new WeixinChannel();
    expect(typeof channel.stop).toBe("function");

    // Graceful shutdown path: must not delete credentials from disk.
    await channel.stop!();
    expect(fs.existsSync(accountFile)).toBe(true);
    expect(listWeixinAccountIds()).toEqual(["acct-1"]);

    // Explicit logout (`xacpx channel logout weixin`) remains the destructive surface.
    channel.logout();
    expect(fs.existsSync(accountFile)).toBe(false);
    expect(listWeixinAccountIds()).toEqual([]);
  } finally {
    if (prevStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = prevStateDir;
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("createConsumerLock returns a lock with acquire and release methods", () => {
  const channel = new WeixinChannel();
  const lock = channel.createConsumerLock!();
  expect(typeof lock.acquire).toBe("function");
  expect(typeof lock.release).toBe("function");
});
