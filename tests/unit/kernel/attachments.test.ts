import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
      filename: "../../escape.png",
      mimeType: "image/png",
      contentBase64: png.toString("base64"),
    }) as { filePath: string; filename: string };
    expect(traversalName.filename).toBe("escape.png");
    expect(traversalName.filePath.startsWith(join(storageRoot, "threads", threadId))).toBe(true);
    expect(existsSync(join(storageRoot, "escape.png"))).toBe(false);
    const longName = await boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId,
      filename: `${"é".repeat(200)}.png`,
      mimeType: "image/png",
      contentBase64: png.toString("base64"),
    }) as { filename: string; filePath: string };
    expect(Buffer.byteLength(longName.filename, "utf8")).toBeLessThanOrEqual(190);
    expect(longName.filename.endsWith(".png")).toBe(true);
    expect(existsSync(longName.filePath)).toBe(true);
    expect(readdirSync(join(storageRoot, "threads", threadId)).some((name) => name.startsWith("."))).toBe(false);

    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: "remote-instance",
      threadId,
      filename: "safe.png",
      mimeType: "image/png",
      contentBase64: png.toString("base64"),
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId: "../../outside",
      filename: "safe.png",
      mimeType: "image/png",
      contentBase64: png.toString("base64"),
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
      filename: "document.pdf",
      mimeType: "application/pdf",
      contentBase64: Buffer.from("%PDF").toString("base64"),
    })).rejects.toMatchObject({ code: "unsupported-attachment" });
    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE,
      threadId,
      filename: "large.png",
      mimeType: "image/png",
      contentBase64: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64"),
    })).rejects.toMatchObject({ code: "attachment-too-large" });
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("turns.send accepts only the current thread's managed images or workspace files", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-attachments-send-"));
  const outside = mkdtempSync(join(tmpdir(), "xacpx-attachments-outside-"));
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    scheduler: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const first = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "Send A",
    }) as { thread: { id: string } };
    const second = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "Send B",
    }) as { thread: { id: string } };
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lG9W6QAAAABJRU5ErkJggg==", "base64");
    const uploaded = await boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE, threadId: first.thread.id, filename: "photo.png", mimeType: "image/png", contentBase64: png.toString("base64"),
    }) as { id: string; filePath: string; filename: string; mimeType: string; size: number; kind: string };
    const attachment = {
      id: uploaded.id,
      filename: uploaded.filename,
      mimeType: uploaded.mimeType,
      size: uploaded.size,
      kind: uploaded.kind,
      filePath: uploaded.filePath,
    };
    await expect(boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: second.thread.id, text: "steal", requestId: "cross-thread-attachment", attachments: [attachment],
    })).rejects.toMatchObject({ code: "attachment-cross-thread" });

    const outsideFile = join(outside, "outside.png");
    writeFileSync(outsideFile, png);
    await expect(boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: first.thread.id, text: "outside", requestId: "outside-attachment",
      attachments: [{ ...attachment, id: "att_outside", filePath: outsideFile }],
    })).rejects.toMatchObject({ code: "attachment-outside-workspace" });

    await expect(boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: first.thread.id, text: "pdf", requestId: "unsupported-attachment",
      attachments: [{ ...attachment, id: "att_pdf", mimeType: "application/pdf", kind: "file" }],
    })).rejects.toMatchObject({ code: "unsupported-attachment" });

    const workspaceFile = join(root, "inside.png");
    writeFileSync(workspaceFile, png);
    await expect(boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: first.thread.id, text: "inside", requestId: "inside-attachment",
      attachments: [{ ...attachment, id: "att_inside", filePath: workspaceFile }],
    })).resolves.toBeDefined();
  } finally {
    await boot.stop();
    for (const dir of [root, outside]) {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try { rmSync(dir, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
      }
    }
  }
});
