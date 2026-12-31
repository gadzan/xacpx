import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ClaudeModTreeRenderer from "../../experimental/claude-mods/ClaudeModTreeRenderer.vue";
import ClaudeModPanePanel from "../../experimental/claude-mods/ClaudeModPanePanel.vue";
import { parseClaudeModExperimentConfig } from "../../experimental/claude-mods/experiment-config";
import {
  boxStyle,
  imageDataUrl,
  normalizeClaudeModTree,
  progressModel,
  safeHref,
  selectOptions,
  svgDataUrl,
  textStyle,
  themeColor,
} from "../../experimental/claude-mods/tree";
import type { ClaudeModPaneSnapshot } from "../../experimental/claude-mods/types";

afterEach(() => {
  vi.unstubAllGlobals();
});

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const treeFixture = {
  type: "Box",
  props: { flexDirection: "column", gap: 1, padding: 1 },
  children: [
    { type: "Text", props: { weight: "bold" }, children: ["Count: 0"] },
    { type: "Button", props: { key: "pane-inc", label: "Increment", variant: "primary" }, press: { plugin: "pane-test", handle: 101 } },
    { type: "Input", props: { key: "note", label: "Note", value: "hello" }, press: { plugin: "pane-test", handle: 201 } },
    {
      type: "Select",
      props: {
        key: "mode",
        label: "Mode",
        value: "b",
        options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }],
      },
      press: { plugin: "pane-test", handle: 202 },
    },
    { type: "Link", props: { href: "https://example.com/docs", label: "Docs" } },
    { type: "Link", props: { href: "javascript:alert(1)", label: "Unsafe" } },
    { type: "Code", props: { source: "const x = 1;", language: "ts" } },
    { type: "Markdown", props: { text: "**bold** <script>window.__mod001=1</script>" } },
    { type: "Progress", props: { label: "Done", value: 3, max: 10, valueText: "3 of 10" } },
    {
      type: "Svg",
      props: {
        source: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>',
        alt: "Square",
        width: 20,
        height: 20,
      },
    },
    { type: "Image", props: { source: { png: "iVBORw0KGgo=" }, alt: "Pixel" } },
    { type: "Html", props: { content: "<img src=x onerror=alert(1)>" } },
    "plain <b>text</b>",
  ],
};

describe("Claude Mod tree normalization and safety", () => {
  it("keeps only the whitelisted primitives and preserves plain text", () => {
    const normalized = normalizeClaudeModTree(treeFixture);
    expect(normalized).not.toBeNull();
    expect(JSON.stringify(normalized)).not.toContain("Html");
    expect(normalizeClaudeModTree({ type: "Box", props: {}, children: [{ type: "Script", props: {} }, "ok"] })).toEqual({
      type: "Box",
      props: {},
      children: ["ok"],
    });
    expect(normalizeClaudeModTree("text")).toBe("text");
    expect(normalizeClaudeModTree({ type: "Unknown" })).toBeNull();
  });

  it("maps only named theme colors and rejects raw colors", () => {
    expect(themeColor("accent")).toBe("var(--accent)");
    expect(themeColor("muted")).toBe("var(--fg-muted)");
    expect(themeColor("#ff0000")).toBeUndefined();
    expect(themeColor("red")).toBeUndefined();
    expect(textStyle({ color: "#123456", weight: "bold" })).toEqual({ fontWeight: "600" });
    expect(boxStyle({ gap: 1, padding: 2, flexDirection: "row" })).toMatchObject({
      gap: "0.5rem",
      padding: "1rem",
      flexDirection: "row",
    });
  });

  it("validates links, svg, image data, options, and progress", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    const svg = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>');
    expect(svg).toContain("data:image/svg+xml");
    expect(decodeURIComponent(svg ?? "")).not.toContain("<script");
    expect(svgDataUrl("<div>not svg</div>")).toBeNull();
    expect(imageDataUrl({ png: "iVBORw0KGgo=" })).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(imageDataUrl({ png: "not base64 !!!" })).toBeNull();
    expect(selectOptions([{ value: "a", label: "Alpha" }, { value: "a", label: "Duplicate" }, { value: "b" }])).toEqual([
      { value: "a", label: "Alpha" },
      { value: "b", label: "b" },
    ]);
    expect(progressModel({ label: "Done", value: 3, max: 10 })).toEqual({ label: "Done", detail: "30%", percent: 30 });
    expect(progressModel({ label: "Running" })).toEqual({ label: "Running", detail: "Running", percent: null });
  });

  it("parses the explicit experiment query switch", () => {
    expect(parseClaudeModExperimentConfig("")).toBeNull();
    expect(parseClaudeModExperimentConfig("?expClaudeModPane=0")).toBeNull();
    expect(parseClaudeModExperimentConfig("?expClaudeModPane=1")).toEqual({ bridgeUrl: "http://127.0.0.1:43127" });
    expect(parseClaudeModExperimentConfig("?expClaudeModPane=1&claudeModBridge=http://127.0.0.1:5555/")).toEqual({
      bridgeUrl: "http://127.0.0.1:5555",
    });
    expect(parseClaudeModExperimentConfig("?expClaudeModPane=1&claudeModBridge=javascript:alert(1)")).toBeNull();
  });
});

describe("ClaudeModTreeRenderer", () => {
  it("renders all whitelisted primitives without raw HTML or eval and emits actions", async () => {
    const wrapper = mount(ClaudeModTreeRenderer, {
      props: { tree: treeFixture, layout: "dock" },
    });
    expect(wrapper.find('[data-test="claude-mod-tree"]').attributes("data-layout")).toBe("dock");
    expect(wrapper.text()).toContain("Count: 0");

    const button = wrapper.find('button[data-mod-key="pane-inc"]');
    expect(button.exists()).toBe(true);
    expect(button.classes()).toContain("is-primary");
    await button.trigger("click");
    expect(wrapper.emitted("press")?.[0]?.[0]).toEqual({ plugin: "pane-test", handle: 101, key: "pane-inc" });

    const input = wrapper.find('label[data-mod-key="note"] input');
    expect(input.exists()).toBe(true);
    await input.setValue("updated");
    expect(wrapper.emitted("input")?.at(-1)?.[0]).toEqual({
      plugin: "pane-test",
      handle: 201,
      key: "note",
      kind: "change",
      value: "updated",
    });
    await input.trigger("keydown.enter");
    expect(wrapper.emitted("input")?.at(-1)?.[0]).toMatchObject({ kind: "submit", value: "updated" });

    const select = wrapper.find('label[data-mod-key="mode"] select');
    expect(select.exists()).toBe(true);
    await select.setValue("a");
    expect(wrapper.emitted("select")?.at(-1)?.[0]).toEqual({
      plugin: "pane-test",
      handle: 202,
      key: "mode",
      value: "a",
    });

    expect(wrapper.find('a[href="https://example.com/docs"]').text()).toBe("Docs");
    expect(wrapper.find('a[href^="javascript"]').exists()).toBe(false);
    expect(wrapper.find(".mod-link.is-plain").text()).toBe("Unsafe");
    expect(wrapper.find(".mod-code code").text()).toBe("const x = 1;");
    expect(wrapper.find(".mod-markdown strong").text()).toBe("bold");
    expect(wrapper.find(".mod-markdown script").exists()).toBe(false);
    expect((window as unknown as { __mod001?: unknown }).__mod001).toBeUndefined();
    expect(wrapper.find('[role="progressbar"]').attributes("aria-valuenow")).toBe("30");
    expect(wrapper.find('[role="progressbar"]').text()).toContain("3 of 10");
    const svg = wrapper.find("img.mod-svg");
    expect(svg.exists()).toBe(true);
    expect(svg.attributes("alt")).toBe("Square");
    expect(svg.attributes("src")).toContain("data:image/svg+xml");
    expect(decodeURIComponent(svg.attributes("src") ?? "")).not.toContain("<script");
    const image = wrapper.find("img.mod-image");
    expect(image.exists()).toBe(true);
    expect(image.attributes("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(wrapper.find("b").exists()).toBe(false);
    expect(wrapper.text()).toContain("plain <b>text</b>");
  });

  it("renders the desktop-synthesized Progress Box/Text form", () => {
    const syntheticProgress = {
      type: "Box",
      props: { flexDirection: "column", gap: 0 },
      children: [
        { type: "Text", children: ["Fetching"] },
        { type: "Text", props: { dimColor: true }, children: ["3 of 10"] },
        { type: "Box", props: { height: 0.3, width: "100%", backgroundColor: "promptBorder" } },
        { type: "Box", props: { height: 0.3, width: "30%", backgroundColor: "suggestion" } },
      ],
    };
    const wrapper = mount(ClaudeModTreeRenderer, { props: { tree: syntheticProgress, layout: "inline" } });
    expect(wrapper.text()).toContain("Fetching");
    expect(wrapper.text()).toContain("3 of 10");
    const boxes = wrapper.findAll('[data-mod-type="Box"]');
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    expect(wrapper.find(".claude-mod-tree").attributes("data-layout")).toBe("inline");
  });
});

function snapshotWithCount(count: number): ClaudeModPaneSnapshot {
  return {
    experiment: "claude-pane-mods",
    connected: true,
    surface: "desktop",
    clientId: "xacpx-exp-web",
    viewport: { columns: 100, rows: 40, isFullscreen: false },
    panes: [{ id: "pane-probe", title: "Pane Probe", plugin: "pane-test", rows: 12 }],
    shownPaneId: "pane-probe",
    abovePrompt: {
      type: "Box",
      props: { flexDirection: "row", gap: 1 },
      children: [
        { type: "Text", children: [`Pane Mod fixture · count=${count}`] },
        { type: "Button", props: { key: "above-inc", label: "+1" }, press: { plugin: "pane-test", handle: 100 } },
      ],
    },
    pane: {
      type: "Box",
      props: { flexDirection: "column", gap: 1 },
      children: [
        { type: "Text", children: [`Count: ${count}`] },
        { type: "Button", props: { key: "pane-inc", label: "Increment" }, press: { plugin: "pane-test", handle: 101 } },
      ],
    },
    logs: [],
    stderr: [],
    error: null,
  };
}

describe("ClaudeModPanePanel", () => {
  it("renders AbovePrompt and Pane trees and posts press actions to the bridge", async () => {
    const initial = snapshotWithCount(0);
    const updated = snapshotWithCount(1);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/state")) return response({ ok: true, state: initial });
      if (url.endsWith("/action")) {
        const action = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        expect(action).toEqual({ type: "press", plugin: "pane-test", handle: 101, key: "pane-inc" });
        return response({ ok: true, state: updated });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const wrapper = mount(ClaudeModPanePanel, {
      props: {
        bridgeUrl: "http://127.0.0.1:43127",
        locale: "en",
        layout: "dock",
        initialState: initial,
      },
    });
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:43127/state", expect.objectContaining({ headers: { Accept: "application/json" } }));
    expect(wrapper.find('[data-test="claude-mod-pane-panel"]').attributes("data-layout")).toBe("dock");
    expect(wrapper.find('[data-test="claude-mod-above-prompt"]').text()).toContain("Pane Mod fixture · count=0");
    expect(wrapper.find('[data-test="claude-mod-pane"]').text()).toContain("Count: 0");
    expect(wrapper.find('[data-test="claude-mod-connection"]').text()).toBe("connected");

    await wrapper.find('[data-test="claude-mod-pane"] button[data-mod-key="pane-inc"]').trigger("click");
    await flushPromises();
    const actionCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/action"));
    expect(actionCall?.[1]?.method).toBe("POST");
    expect(wrapper.find('[data-test="claude-mod-pane"]').text()).toContain("Count: 1");
    expect(wrapper.find('[data-test="claude-mod-above-prompt"]').text()).toContain("Pane Mod fixture · count=1");
    expect(wrapper.find('[data-test="claude-mod-error"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows a failure state and retries without crashing on invalid bridge payloads", async () => {
    const fetchMock = vi.fn(async () => response({ ok: false, error: "bridge offline" }, 503));
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(ClaudeModPanePanel, {
      props: { bridgeUrl: "http://127.0.0.1:43127", locale: "zh-CN", layout: "inline" },
    });
    await flushPromises();
    await nextTick();
    expect(wrapper.find('[data-test="claude-mod-error"]').text()).toContain("bridge offline");
    expect(wrapper.find('[data-test="claude-mod-pane-panel"]').attributes("data-layout")).toBe("inline");
    await wrapper.find('[data-test="claude-mod-refresh"]').trigger("click");
    await flushPromises();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    wrapper.unmount();
  });
});
