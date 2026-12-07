import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { MAX_ATTACHMENT_BYTES } from "../../../src/kernel/plugins/attachments-plugin.js";

const INSTANCE = "local-uuid";

test("attachments upload and read bytes inside one thread with traversal and size guards", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-attachments-"));
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const first = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "Attachments A",
    }) as { thread: { id: string } };
    const second = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "Attachments B",
    }) as { thread: { id: string } };
    const threadId = first.thread.id;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lG9W6QAAAABJRU5ErkJggg==", "base64");

    const uploaded = await boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId,
      filename: "photo.png",
      mimeType: "IMAGE/PNG; charset=binary",
      contentBase64: png.toString("base64"),
    }) as { id: string; filePath: string; filename: string; mimeType: string; sizeBytes: number; kind: string };
    expect(uploaded).toMatchObject({
      filename: "photo.png",
      mimeType: "image/png",
      sizeBytes: png.byteLength,
      kind: "image",
    });
    expect(uploaded.filePath.startsWith(join(root, "plugin-data", "plugin-attachments", "threads", threadId))).toBe(true);
    expect(existsSync(uploaded.filePath)).toBe(true);

    const read = await boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId, attachmentId: uploaded.id,
    }) as { contentBase64: string; size: number; filename: string };
    expect(Buffer.from(read.contentBase64, "base64")).toEqual(png);
    expect(read).toMatchObject({ size: png.byteLength, filename: "photo.png" });

    const storageRoot = join(root, "plugin-data", "plugin-attachments");
    const traversalName = await boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId,
      filename: "../../escape.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("escape").toString("base64"),
    }) as { filePath: string; filename: string };
    expect(traversalName.filename).toBe("escape.txt");
    expect(traversalName.filePath.startsWith(join(storageRoot, "threads", threadId))).toBe(true);
    expect(existsSync(join(storageRoot, "escape.txt"))).toBe(false);

    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: "remote-instance",
      threadId,
      filename: "safe.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("x").toString("base64"),
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId: "../../outside",
      filename: "safe.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("x").toString("base64"),
    })).rejects.toMatchObject({ code: "invalid-attachment" });
    await expect(boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId: "../../outside", attachmentId: uploaded.id,
    })).rejects.toMatchObject({ code: "invalid-attachment" });
    await expect(boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId: second.thread.id, attachmentId: uploaded.id,
    })).rejects.toMatchObject({ code: "not-found" });
    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId,
      filename: "large.bin",
      mimeType: "application/octet-stream",
      contentBase64: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64"),
    })).rejects.toMatchObject({ code: "attachment-too-large" });
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
