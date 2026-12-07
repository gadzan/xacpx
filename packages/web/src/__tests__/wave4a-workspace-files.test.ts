import { describe, expect, it, vi } from "vitest";
import {
  absoluteWorkspacePath,
  copyNameFor,
  createWorkspaceFiles,
  rpcCode,
  type FilesTreeEntry,
  type FilesTreeResult,
  type WorkspaceTarget,
} from "../lib/workspace-files";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function entry(name: string, overrides: Partial<FilesTreeEntry> = {}): FilesTreeEntry {
  return {
    name,
    relativePath: name,
    isDir: false,
    size: 10,
    mtime: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function tree(root: string, entries: FilesTreeEntry[]): FilesTreeResult {
  return { workspaceId: "ws", root, path: "", depth: 1, entries, skipped: [], truncated: false };
}

function harness(initial: WorkspaceTarget = { instanceId: "i1", workspace: "repo", cwd: "/repo" }) {
  let target: WorkspaceTarget | null = initial;
  let account = 7;
  const rpc = vi.fn();
  const files = createWorkspaceFiles({
    rpc,
    target: () => target,
    accountEpoch: () => account,
  });
  return {
    files,
    rpc,
    setTarget(value: WorkspaceTarget | null) { target = value; },
    setAccount(value: number) { account = value; },
    get account() { return account; },
  };
}

describe("workspace files controller", () => {
  it("joins workspace-relative paths with the host separator", () => {
    expect(absoluteWorkspacePath("/repo", "src/a.ts")).toBe("/repo/src/a.ts");
    expect(absoluteWorkspacePath("C:\\repo\\", "src/a.ts")).toBe("C:\\repo\\src\\a.ts");
  });

  it("drops a tree response for a workspace that is no longer active", async () => {
    const h = harness();
    const first = deferred<FilesTreeResult>();
    h.rpc.mockReturnValueOnce(first.promise);
    const oldLoad = h.files.loadTree();
    h.setTarget({ instanceId: "i1", workspace: "next", cwd: "/next" });
    h.rpc.mockResolvedValueOnce(tree("/next", [entry("new.ts")]));
    await h.files.loadTree();
    first.resolve(tree("/old", [entry("old.ts")]));
    await oldLoad;

    expect(h.files.state.root).toBe("/next");
    expect(h.files.state.tree[""]?.map((item) => item.name)).toEqual(["new.ts"]);
  });

  it("drops a tree response after the account changes", async () => {
    const h = harness();
    const first = deferred<FilesTreeResult>();
    h.rpc.mockReturnValueOnce(first.promise);
    const pending = h.files.loadTree();
    h.setAccount(8);
    first.resolve(tree("/secret", [entry("secret.ts")]));
    await pending;

    expect(h.files.state.root).toBe("");
    expect(h.files.state.tree[""]).toBeUndefined();
  });

  it("loads a directory once, toggles it, and refreshes expected layers", async () => {
    const h = harness();
    h.rpc
      .mockResolvedValueOnce(tree("/repo", [entry("src", { isDir: true, relativePath: "src", size: 0 })]))
      .mockResolvedValueOnce(tree("/repo", [entry("a.ts", { relativePath: "src/a.ts" })]))
      .mockResolvedValueOnce(tree("/repo", [entry("src", { isDir: true, relativePath: "src", size: 0 })]))
      .mockResolvedValueOnce(tree("/repo", [entry("b.ts", { relativePath: "src/b.ts" })]));

    await h.files.loadTree();
    await h.files.toggleDirectory("src");
    expect(h.files.state.expanded.has("src")).toBe(true);
    expect(h.files.state.tree.src?.map((item) => item.name)).toEqual(["a.ts"]);
    await h.files.toggleDirectory("src");
    expect(h.files.state.expanded.has("src")).toBe(false);

    h.files.state.expanded = new Set(["src"]);
    await h.files.refresh();
    expect(h.files.state.tree.src?.map((item) => item.name)).toEqual(["b.ts"]);
  });

  it("ignores an older search that settles after a newer one", async () => {
    const h = harness();
    const first = deferred<unknown>();
    h.rpc.mockReturnValueOnce(first.promise);
    const pending = h.files.search("old");
    h.rpc.mockResolvedValueOnce({ workspaceId: "ws", query: "new", mode: "filename", matches: ["new.ts"], hits: [], truncated: false });
    await h.files.search("new");
    first.resolve({ workspaceId: "ws", query: "old", mode: "filename", matches: ["old.ts"], hits: [], truncated: false });
    await pending;

    expect(h.files.state.matches).toEqual(["new.ts"]);
    expect(h.files.state.searching).toBe(false);
  });

  it("clears search results locally without an RPC", async () => {
    const h = harness();
    await h.files.search("");
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.files.state.matches).toEqual([]);
  });

  it("clears the query and folder scope when the workspace changes", async () => {
    const h = harness();
    h.files.state.query = "needle";
    h.files.state.searchRoot = "src";
    h.files.reset();
    expect(h.files.state.query).toBe("");
    expect(h.files.state.searchRoot).toBe("");
  });

  it("renames through the plugin and refreshes the parent layer", async () => {
    const h = harness();
    h.rpc
      .mockResolvedValueOnce(tree("/repo", [entry("a.ts", { relativePath: "src/a.ts" })]))
      .mockResolvedValueOnce({ path: "src/b.ts" })
      .mockResolvedValueOnce(tree("/repo", [entry("b.ts", { relativePath: "src/b.ts" })]));
    await h.files.loadTree("src");
    const result = await h.files.rename("src/a.ts", "b.ts");

    expect(result).toBe("src/b.ts");
    expect(h.rpc).toHaveBeenNthCalledWith(2, "plugin.files.rename", {
      instanceId: "i1",
      workspaceId: "repo",
      path: "src/a.ts",
      newName: "b.ts",
    });
    expect(h.rpc).toHaveBeenNthCalledWith(3, "plugin.files.tree", expect.objectContaining({ path: "src" }));
  });

  it("exposes the operation error code instead of swallowing it", async () => {
    const h = harness();
    h.rpc.mockRejectedValueOnce({ code: "symlink-not-allowed", message: "no links" });
    const removed = await h.files.remove("src/link");

    expect(removed).toBe(false);
    expect(h.files.state.operationErrorCode).toBe("symlink-not-allowed");
    expect(rpcCode({ code: "symlink-not-allowed" })).toBe("symlink-not-allowed");
  });

  it("names copies next to the original without colliding", () => {
    const siblings = [entry("a.ts"), entry("a copy.ts")];
    expect(copyNameFor("a.ts", siblings)).toBe("a copy 2.ts");
    expect(copyNameFor("README", [])).toBe("README copy");
  });

  it("creates a file through the exclusive plugin RPC, never through a blind write", async () => {
    const h = harness();
    h.rpc
      .mockResolvedValueOnce(tree("/repo", []))
      .mockResolvedValueOnce({ path: "src/a.ts" })
      .mockResolvedValueOnce(tree("/repo", [entry("a.ts", { relativePath: "src/a.ts" })]));
    await h.files.loadTree();

    expect(await h.files.createFile("src", "a.ts")).toBe("src/a.ts");
    expect(h.rpc).toHaveBeenNthCalledWith(2, "plugin.files.create", {
      instanceId: "i1",
      workspaceId: "repo",
      path: "src/a.ts",
      content: "",
    });
    expect(h.rpc.mock.calls.some(([name]) => name === "files.write")).toBe(false);
  });

  it("surfaces an already-exists conflict instead of overwriting the existing file", async () => {
    const h = harness();
    h.rpc
      .mockResolvedValueOnce(tree("/repo", []))
      .mockRejectedValueOnce({ code: "already-exists", message: "file already exists" });
    await h.files.loadTree();

    expect(await h.files.createFile("src", "a.ts")).toBeUndefined();
    expect(h.files.state.operationErrorCode).toBe("already-exists");
    expect(h.rpc.mock.calls.some(([name]) => name === "files.write")).toBe(false);
  });

  it("keeps create usable on an older files plugin only after proving the path is absent", async () => {
    const h = harness();
    h.rpc
      .mockResolvedValueOnce(tree("/repo", []))
      .mockRejectedValueOnce({ code: "unknown-rpc", message: "unknown rpc" })
      .mockRejectedValueOnce({ code: "not-found", message: "not-found" })
      .mockResolvedValueOnce({ path: "/repo/src/a.ts", revision: 1 })
      .mockResolvedValueOnce(tree("/repo", [entry("a.ts", { relativePath: "src/a.ts" })]));
    await h.files.loadTree();

    expect(await h.files.createFile("src", "a.ts")).toBe("src/a.ts");
    expect(h.rpc).toHaveBeenNthCalledWith(3, "files.read", { instanceId: "i1", path: "/repo/src/a.ts" });
    expect(h.rpc).toHaveBeenNthCalledWith(4, "files.write", {
      instanceId: "i1",
      path: "/repo/src/a.ts",
      content: "",
    });
  });

  it("does not fall back to a write when the old plugin path already exists", async () => {
    const h = harness();
    h.rpc
      .mockResolvedValueOnce(tree("/repo", [entry("a.ts", { relativePath: "src/a.ts" })]))
      .mockRejectedValueOnce({ code: "METHOD_NOT_FOUND", message: "no method" })
      .mockResolvedValueOnce({ path: "/repo/src/a.ts", content: "keep me", revision: 7 });
    await h.files.loadTree();

    expect(await h.files.createFile("src", "a.ts")).toBeUndefined();
    expect(h.files.state.operationErrorCode).toBe("already-exists");
    expect(h.rpc.mock.calls.some(([name]) => name === "files.write")).toBe(false);
  });
});
