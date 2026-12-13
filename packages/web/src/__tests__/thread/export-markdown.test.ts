import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { buildExportFilename, formatThreadMarkdown } from "../../thread/export-markdown";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import { modalLayers } from "../../lib/mobile-back";
import { createThreadEngine } from "../../thread/store";
import { adapterFor } from "../../thread/kind-adapters";
import { fakeClient, makeEvent, makeMember, makeThread } from "./helpers";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

const wrappers: VueWrapper[] = [];
const HERE = dirname(fileURLToPath(import.meta.url));
const readThread = (name: string) => readFileSync(join(HERE, "../../thread", name), "utf8");
const AT = new Date("2026-12-13T10:00:00.000Z");

function ev(seq: number, payload: Record<string, unknown>, extra: Record<string, unknown> = {}): ThreadEvent {
  return makeEvent("t1", seq, { id: `e${seq}`, payload: payload as never, ...extra }) as unknown as ThreadEvent;
}
const user = (seq: number, text: string, extraPayload: Record<string, unknown> = {}) =>
  ev(seq, { text, role: "user", ...extraPayload });
const agent = (seq: number, text: string, extraPayload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ev(seq, { text, role: "assistant", ...extraPayload }, extra);

// ---------------------------------------------------------------- pure model

describe("formatThreadMarkdown", () => {
  it("renders title, meta and ordered sections for a plain conversation", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "Ship the release",
      events: [
        user(1, "How do I cut a release?"),
        agent(2, "Run `bun run build`:\n\n```sh\nbun run build\n```"),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("# Ship the release");
    expect(markdown).toContain("Exported at 2026-12-13T10:00:00.000Z · 2 messages");
    expect(markdown).toContain("## You\n\nHow do I cut a release?");
    expect(markdown).toContain("## Assistant\n\nRun `bun run build`:");
    // Fenced code survives verbatim.
    expect(markdown).toContain("```sh\nbun run build\n```");
    expect(markdown.indexOf("## You")).toBeLessThan(markdown.indexOf("## Assistant"));
  });

  it("marks scheduler-dispatched user messages in both locales", () => {
    const events = [user(1, "Nightly summary", { metadata: { source: "scheduler" } })];
    expect(formatThreadMarkdown({ title: "T", events, locale: "en", exportedAt: AT }).markdown)
      .toContain("## You (Scheduled)\n\nNightly summary");
    expect(formatThreadMarkdown({ title: "T", events, locale: "zh", exportedAt: AT }).markdown)
      .toContain("## 我（定时任务）\n\nNightly summary");
  });

  it("exports the final revised text for a queued message edited later", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events: [
        ev(1, { text: "original queued prompt", role: "user" }, { turnId: "turn-1" }),
        ev(2, { action: "message.revised", text: "edited final prompt" }, { kind: "lifecycle", turnId: "turn-1" }),
        agent(3, "Done."),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("## You\n\nedited final prompt");
    expect(markdown).not.toContain("original queued prompt");
  });

  it("resolves agent member names by memberId, falling back to Assistant/助手", () => {
    const named = agent(1, "Hello from Ada", { memberId: "m-ada" });
    const unnamed = agent(2, "Hello anon");
    const en = formatThreadMarkdown({ title: "T", events: [named, unnamed], members: [{ id: "m-ada", name: "Ada" }], locale: "en", exportedAt: AT });
    expect(en.markdown).toContain("## Ada\n\nHello from Ada");
    expect(en.markdown).toContain("## Assistant\n\nHello anon");
    const zh = formatThreadMarkdown({ title: "T", events: [unnamed], locale: "zh", exportedAt: AT });
    expect(zh.markdown).toContain("## 助手\n\nHello anon");
    expect(zh.markdown).toContain("## 助手".replace("助手", "助手"));
  });

  it("skips lifecycle, trace and empty messages", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events: [
        ev(1, { action: "turn.started" }, { kind: "lifecycle" }),
        ev(2, { text: "tool noise" }, { kind: "trace" }),
        user(3, "   \n  "),
        ev(4, {}, {}),
        user(5, "Real question"),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(1);
    expect(markdown).toContain("## You\n\nReal question");
    expect(markdown).not.toContain("tool noise");
  });

  it("returns messageCount 0 with just a header for an empty thread", () => {
    const { markdown, messageCount } = formatThreadMarkdown({ title: "Empty", events: [], locale: "en", exportedAt: AT });
    expect(messageCount).toBe(0);
    expect(markdown).toContain("# Empty");
    expect(markdown).not.toContain("## ");
  });

  it("uses Chinese headings and meta in zh", () => {
    const { markdown } = formatThreadMarkdown({
      title: "发布",
      events: [user(1, "问题"), agent(2, "回答")],
      locale: "zh",
      exportedAt: AT,
    });
    expect(markdown).toContain("# 发布");
    expect(markdown).toContain("导出于 2026-12-13T10:00:00.000Z · 共 2 条消息");
    expect(markdown).toContain("## 我\n\n问题");
  });
});

describe("buildExportFilename", () => {
  it("strips illegal characters and collapses whitespace", () => {
    expect(buildExportFilename('a<b>:c"d/e\\f|g?h*i')).toBe("a b c d e f g h i.md");
    expect(buildExportFilename("  spaced   out  ")).toBe("spaced out.md");
    expect(buildExportFilename("trail...   ")).toBe("trail.md");
  });

  it("truncates by code point without splitting emoji", () => {
    const out = buildExportFilename("😀".repeat(100));
    const base = out.slice(0, -3);
    expect(Array.from(base)).toHaveLength(80);
    for (let i = 0; i < base.length; i++) {
      const code = base.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) expect(base.charCodeAt(i + 1)).toBeGreaterThanOrEqual(0xdc00);
      if (code >= 0xdc00 && code <= 0xdfff) expect(base.charCodeAt(i - 1)).toBeGreaterThanOrEqual(0xd800);
    }
  });

  it("falls back to the id, then to conversation", () => {
    expect(buildExportFilename("", "th_123")).toBe("th_123.md");
    expect(buildExportFilename("///")).toBe("conversation.md");
    expect(buildExportFilename("")).toBe("conversation.md");
  });
});

// ------------------------------------------------------------------- wiring

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}
function makeHeader(locale = "en") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return track(mount(ThreadHeader, {
    props: {
      scope: { instanceId: "i1", threadId: "t1" },
      store: createThreadEngine(fakeClient({}).client),
      thread: makeThread({ id: "t1", title: "Ship the release" }),
      adapter: adapterFor("session"),
      locale,
    },
    attachTo: host,
  }));
}

beforeEach(() => {
  setActivePinia(createPinia());
  modalLayers.value = [];
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ThreadHeader export entry", () => {
  it("renders the export item in the more menu and emits export-markdown", async () => {
    const wrapper = makeHeader("en");
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    const item = document.querySelector<HTMLElement>('[data-test="thread-export-markdown"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Export Markdown");
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(wrapper.emitted("export-markdown")).toHaveLength(1);
  });

  it("shows the Chinese label in zh", async () => {
    const wrapper = makeHeader("zh");
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    expect(document.querySelector('[data-test="thread-export-markdown"]')?.textContent).toContain("导出 Markdown");
  });
});

describe("ThreadPane export wiring", () => {
  it("downloads a blob, revokes the URL and toasts honestly about loaded pages", () => {
    const pane = readThread("ThreadPane.vue");
    expect(pane).toContain('@export-markdown="exportMarkdown"');
    expect(pane).toContain('new Blob([markdown], { type: "text/markdown;charset=utf-8" })');
    expect(pane).toContain("URL.revokeObjectURL(url)");
    expect(pane).toContain("anchor.download = filename");
    expect(pane).toContain("current?.hasMore ? \"exportMarkdownLoadedDone\" : \"exportMarkdownDone\"");
    expect(pane).toContain(".replace(\"{count}\", () => String(messageCount))");
    expect(pane).toContain("pluginHost?.toast(t(\"exportMarkdownEmpty\"))");
    expect(pane).toContain('case "export-markdown": exportMarkdown(); return;');
    const sheet = readFileSync(join(HERE, "../../components/MobileSessionDetailsSheet.vue"), "utf8");
    expect(sheet).toContain('"export-markdown"');
    expect(sheet).toContain('testId: "thread-export-markdown"');
    const header = readThread("ThreadHeader.vue");
    expect(header).toContain("@media (pointer: coarse)");
    expect(header).toContain(".thread-more-item { min-height: 2.75rem; }");
  });
});

// Keep makeMember referenced for parity with sibling suites' fixtures.
void makeMember;
