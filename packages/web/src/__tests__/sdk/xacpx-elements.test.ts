import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn((_options?: unknown): any => null),
  createTerminalAdapter: vi.fn((_host?: unknown, _options?: unknown): any => null),
  connectDesktopRfb: vi.fn((_options?: unknown): any => null),
  renderMarkdown: vi.fn((_content?: string, _options?: unknown) => "<p><strong>hello</strong></p>"),
  hydrateMermaidBlocks: vi.fn(async () => {}),
  resetMermaidBlocks: vi.fn(),
}));

vi.mock("../../sdk/xacpx-client", () => ({
  createXacpxClient: mocks.createClient,
  XacpxRpcError: class extends Error {},
}));
vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: mocks.createTerminalAdapter,
}));
vi.mock("../../lib/desktop-client", () => ({
  connectDesktopRfb: mocks.connectDesktopRfb,
}));
vi.mock("../../lib/render-markdown", () => ({
  renderMarkdown: mocks.renderMarkdown,
}));
vi.mock("../../lib/render-mermaid", () => ({
  hydrateMermaidBlocks: mocks.hydrateMermaidBlocks,
  resetMermaidBlocks: mocks.resetMermaidBlocks,
}));

const { registerXacpxElements, XacpxMarkdownElement } = await import("../../sdk/xacpx-elements");

beforeEach(() => {
  mocks.createClient.mockReset();
  mocks.createTerminalAdapter.mockReset();
  mocks.connectDesktopRfb.mockReset();
  mocks.renderMarkdown.mockClear();
  mocks.hydrateMermaidBlocks.mockClear();
  mocks.resetMermaidBlocks.mockClear();
  document.body.replaceChildren();
});

function terminalRig() {
  const off = vi.fn();
  const adapter = {
    ready: vi.fn(async () => {}),
    focus: vi.fn(),
    fit: vi.fn(() => ({ cols: 100, rows: 30 })),
    resize: vi.fn(),
    setTheme: vi.fn(),
    write: vi.fn(async (_bytes: Uint8Array) => {}),
    resetAndReplay: vi.fn(async (_bytes: Uint8Array, _cols: number, _rows: number) => {}),
    dispose: vi.fn(),
  };
  const client = {
    on: vi.fn((_name: string, _listener: (event: unknown) => void) => off),
    rpc: vi.fn(async (name: string) => name === "terminal.open" ? { terminalId: "term-1", generation: "g1" } : {}),
    dispose: vi.fn(),
  };
  mocks.createTerminalAdapter.mockReturnValue(adapter);
  mocks.createClient.mockReturnValue(client);
  return { adapter, client, off };
}

describe("xacpx custom elements", () => {
  it("registers each element once and re-exports the SDK factory", async () => {
    expect(customElements.get("xacpx-markdown")).toBe(XacpxMarkdownElement);
    expect(customElements.get("xacpx-terminal")).toBeTruthy();
    expect(customElements.get("xacpx-desktop")).toBeTruthy();
    expect(() => registerXacpxElements()).not.toThrow();
    const sdk = await import("../../sdk/xacpx-client");
    expect(sdk.createXacpxClient).toBe(mocks.createClient);
  });

  it("renders markdown inside a shadow root after a batched frame", async () => {
    const el = document.createElement("xacpx-markdown") as InstanceType<typeof XacpxMarkdownElement>;
    el.content = "**hello**";
    document.body.append(el);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.renderMarkdown).toHaveBeenCalledWith("**hello**", { streaming: false });
    expect(el.shadowRoot?.querySelector(".markdown")?.innerHTML).toContain("<strong>hello</strong>");
    expect(el.dataset.theme).toBe("light");

    el.streaming = true;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.renderMarkdown).toHaveBeenLastCalledWith("**hello**", { streaming: true });

    el.remove();
    expect(el.isConnected).toBe(false);
  });

  it("opens a terminal stream, writes sequenced output, and tears it down", async () => {
    const { adapter, client, off } = terminalRig();
    const el = document.createElement("xacpx-terminal") as HTMLElement & {
      instanceId: string;
      threadId: string;
    };
    el.instanceId = "i1";
    el.threadId = "t1";
    el.setAttribute("cols", "100");
    el.setAttribute("rows", "30");
    document.body.append(el);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mocks.createClient).toHaveBeenCalledWith({ instanceId: "i1" });
    expect(mocks.createTerminalAdapter).toHaveBeenCalledWith(
      el.shadowRoot?.querySelector(".terminal-host"),
      expect.objectContaining({ cols: 100, rows: 30, theme: { foreground: "#dce5d6", background: "#111410" } }),
    );
    expect(client.rpc).toHaveBeenCalledWith("terminal.open", {
      instanceId: "i1",
      threadId: "t1",
      cols: 100,
      rows: 30,
    });
    expect(adapter.focus).toHaveBeenCalled();
    expect(el.dataset.state).toBe("connected");

    const listener = client.on.mock.calls[0]?.[1] as (event: unknown) => void;
    listener({
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term-1",
      generation: "g1",
      sequence: 0,
      dataBase64: btoa("hi"),
    });
    listener({
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term-1",
      generation: "g1",
      sequence: 0,
      dataBase64: btoa("hi"),
    });
    expect(adapter.write).toHaveBeenCalledTimes(1);
    expect(Array.from(adapter.write.mock.calls[0]?.[0] as Uint8Array)).toEqual([104, 105]);

    listener({
      type: "terminal.output",
      instanceId: "other",
      terminalId: "term-1",
      generation: "g1",
      sequence: 1,
      dataBase64: btoa("x"),
    });
    expect(adapter.write).toHaveBeenCalledTimes(1);
    listener({
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term-1",
      generation: "g2",
      sequence: 2,
      dataBase64: btoa("z"),
    });
    expect(adapter.resetAndReplay).toHaveBeenCalled();

    el.setAttribute("theme", "light");
    expect(adapter.setTheme).toHaveBeenCalledWith({ foreground: "#283024", background: "#f7f8f4" });

    el.remove();
    await flushPromises();
    expect(off).toHaveBeenCalled();
    expect(adapter.dispose).toHaveBeenCalled();
    expect(client.rpc).toHaveBeenCalledWith("terminal.close", { instanceId: "i1", terminalId: "term-1" });
    expect(client.dispose).toHaveBeenCalled();
  });

  it("explains missing terminal identity instead of opening a stream", async () => {
    const { client } = terminalRig();
    const el = document.createElement("xacpx-terminal");
    el.setAttribute("instance-id", "i1");
    document.body.append(el);
    await flushPromises();
    expect(el.dataset.state).toBe("instance-id-and-thread-id-are-required");
    expect(client.rpc).not.toHaveBeenCalled();
    el.remove();
  });

  it("opens a desktop RFB stream and closes it on disconnect", async () => {
    const connection = { dispose: vi.fn(), sendCredentials: vi.fn() };
    mocks.connectDesktopRfb.mockReturnValue(connection);
    const client = {
      on: vi.fn(),
      rpc: vi.fn(async (name: string) =>
        name === "desktop.open" ? { streamId: "s1", wsPath: "/ws/desktop", security: "password" } : {}),
      dispose: vi.fn(),
    };
    mocks.createClient.mockReturnValue(client);

    const el = document.createElement("xacpx-desktop");
    el.setAttribute("instance-id", "i1");
    el.setAttribute("view-only", "");
    document.body.append(el);
    await flushPromises();

    expect(client.rpc).toHaveBeenCalledWith("desktop.open", { instanceId: "i1" });
    expect(mocks.connectDesktopRfb).toHaveBeenCalledWith(expect.objectContaining({
      url: "ws://localhost:3000/ws/desktop",
      security: "vnc-auth",
      fit: true,
    }));
    expect(el.dataset.state).toBe("connecting");

    const hooks = (mocks.connectDesktopRfb.mock.calls[0]?.[0] as { hooks: {
      onConnect: () => void;
      onCredentialsRequired: () => void;
    } }).hooks;
    hooks.onConnect();
    expect(el.dataset.state).toBe("connected");
    hooks.onCredentialsRequired();
    expect(el.dataset.state).toBe("password-required");
    expect((el.shadowRoot?.querySelector("form") as HTMLFormElement).hidden).toBe(false);

    el.remove();
    await flushPromises();
    expect(connection.dispose).toHaveBeenCalled();
    expect(client.rpc).toHaveBeenCalledWith("desktop.close", { instanceId: "i1", streamId: "s1" });
    expect(client.dispose).toHaveBeenCalled();
  });
});
