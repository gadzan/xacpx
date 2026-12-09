import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import MobileSessionBar from "../../components/MobileSessionBar.vue";
import MobilePanePager from "../../components/MobilePanePager.vue";
import MobileSplitSheets from "../../components/MobileSplitSheets.vue";
import { createThreadEngine, scopeKey } from "../../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (file: string) => readFileSync(join(HERE, "../../components", file), "utf8");
const select = (id: string) => `[data-test="${id}"]`;

describe("MobileSessionBar", () => {
  it("centers a truncating title and keeps the full title available", () => {
    const longTitle = "Investigate the flaky release pipeline across every remote workspace";
    const wrapper = mount(MobileSessionBar, {
      props: {
        title: longTitle,
        subtitle: "LEGION · codex",
        locale: "zh",
        kind: "direct",
        activity: "running",
        pageIndex: 0,
        pageCount: 2,
      },
    });

    const title = wrapper.get(select("mobile-session-title"));
    expect(title.find("strong").text()).toBe(longTitle);
    expect(title.find("strong").attributes("title")).toBe(longTitle);
    expect(title.find("small").attributes("title")).toBe("LEGION · codex");
    expect(title.classes()).toContain("glass-control");
    expect(title.find(select("mobile-session-activity")).attributes("aria-label")).toBe("正在运行");
    expect(title.find(select("mobile-session-page")).text()).toBe("1 / 2");
    expect(wrapper.get(select("mobile-session-bar")).classes()).toEqual(expect.arrayContaining(["is-running", "is-bot"]));
  });

  it("keeps the title capsule and all touch targets usable on narrow phones", () => {
    const sheet = source("MobileSessionBar.vue");
    expect(sheet).toContain("min-height: 2.75rem");
    expect(sheet).toContain("grid-template-columns: 2.75rem minmax(0, 1fr) 2.75rem");
    expect(sheet).toContain("env(safe-area-inset-top, 0px)");
    expect(sheet).toContain("max-width: 100vw");
    expect(sheet).toContain("text-align: center");
    expect(sheet).toContain("text-overflow: ellipsis");
    expect(sheet).toMatch(/@media \(max-width: 390px\)/);
    expect(sheet).toMatch(/prefers-reduced-motion: reduce[\s\S]*mobile-session-activity-dot \{ animation: none;/);
  });

  it("preserves conversation and home actions", async () => {
    const conversation = mount(MobileSessionBar, { props: { title: "Ship", subtitle: "LEGION", locale: "en" } });
    await conversation.get(select("mobile-back")).trigger("click");
    await conversation.get(select("mobile-session-title")).trigger("click");
    await conversation.get(select("mobile-more")).trigger("click");
    expect(conversation.emitted("back")).toHaveLength(1);
    expect(conversation.emitted("quick-switch")).toHaveLength(1);
    expect(conversation.emitted("more")).toHaveLength(1);

    const home = mount(MobileSessionBar, { props: { title: "Home", subtitle: "", locale: "en", home: true, inboxCount: 3 } });
    expect(home.get(select("workbench-inbox-count")).text()).toBe("3");
    await home.get(select("workbench-command-open")).trigger("click");
    await home.get(select("workbench-inbox-open")).trigger("click");
    await home.get(select("mobile-more")).trigger("click");
    expect(home.emitted("search")).toHaveLength(1);
    expect(home.emitted("inbox")).toHaveLength(1);
    expect(home.emitted("more")).toHaveLength(1);
  });
});

describe("MobilePanePager", () => {
  const Host = defineComponent({
    components: { MobilePanePager },
    setup() {
      const pageIndex = ref(0);
      return { pageIndex };
    },
    template: `<MobilePanePager
      :page-index="pageIndex"
      :page-count="3"
      locale="en"
      :statuses="['idle', 'running', 'pending']"
      @previous="pageIndex = Math.max(0, pageIndex - 1)"
      @next="pageIndex = Math.min(2, pageIndex + 1)"
      @pages="pageIndex = 2"
    />`,
  });

  it("renders direct pane dots with activity labels and current state", () => {
    const wrapper = mount(Host);
    const dots = wrapper.findAll(select("mobile-pane-dot"));
    expect(dots).toHaveLength(3);
    expect(dots[0]!.attributes("aria-current")).toBe("page");
    expect(dots[1]!.attributes("aria-label")).toBe("Page 2 of 3, Running");
    expect(dots[2]!.attributes("aria-label")).toBe("Page 3 of 3, Needs confirmation");
    expect(dots[1]!.attributes("data-state")).toBe("running");
    expect(dots[2]!.attributes("data-state")).toBe("pending");
  });

  it("switches to a tapped pane through the preserved one-step emits", async () => {
    const wrapper = mount(Host);
    await wrapper.findAll(select("mobile-pane-dot"))[2]!.trigger("click");
    await flushPromises();
    await expect.poll(() => wrapper.findAll(select("mobile-pane-dot"))[2]!.attributes("aria-current")).toBe("page");
    expect(wrapper.findAll(select("mobile-pane-dot"))[0]!.attributes("aria-current")).toBeUndefined();
  });

  it("keeps previous, next and manage actions working", async () => {
    const wrapper = mount(Host);
    const pager = wrapper.findComponent(MobilePanePager);
    await wrapper.get(select("mobile-pane-next")).trigger("click");
    await flushPromises();
    await wrapper.get(select("mobile-pane-previous")).trigger("click");
    await flushPromises();
    await wrapper.get(select("mobile-pane-pages")).trigger("click");
    await flushPromises();
    expect(wrapper.findAll(select("mobile-pane-dot"))[2]!.attributes("aria-current")).toBe("page");
    expect(pager.emitted("next")!.length).toBeGreaterThan(0);
    expect(pager.emitted("previous")).toHaveLength(1);
    expect(pager.emitted("pages")).toHaveLength(1);
  });

  it("uses 44px controls, bounded width and reduced-motion fallbacks", () => {
    const pager = source("MobilePanePager.vue");
    expect(pager).toContain("min-width: 2.75rem");
    expect(pager).toContain("min-height: 2.75rem");
    expect(pager).toContain("max-width: calc(100vw - 1rem)");
    expect(pager).toContain("max-width: min(36vw, 10rem)");
    expect(pager).toMatch(/@media \(max-width: 390px\)/);
    expect(pager).toMatch(/prefers-reduced-motion: reduce[\s\S]*transition: none;/);
  });
});

interface SplitFixture {
  stores: ReturnType<typeof createThreadEngine>;
  panes: Array<{ instanceId: string; threadId: string }>;
}

async function splitFixture(): Promise<SplitFixture> {
  const first = makeThread({ id: "t1", title: "A very long conversation title that should never overflow the page list" });
  const second = makeThread({ id: "t2", title: "Second pane" });
  const third = makeThread({ id: "t3", title: "Available conversation" });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "LEGION" })] }),
    "threads.list": () => ({ items: [first, second, third] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace()] }),
  });
  const store = createThreadEngine(fake.client);
  await store.loadRemoteInstances(true);
  await store.loadThreads({ instanceId: "i1", limit: 200 });
  const panes = [
    { instanceId: "i1", threadId: "t1" },
    { instanceId: "i1", threadId: "t2" },
  ];
  store.ensurePane(panes[0]!).thread = first;
  store.ensurePane(panes[1]!).thread = second;
  store.data.activeTurns[scopeKey(panes[1]!)] = { scope: panes[1], turnId: "turn-2", state: "running" };
  store.data.interactionsByInstance.i1 = [{ instanceId: "i1", threadId: "t1", status: "open" } as never];
  return { stores: store, panes };
}

const MobileSheetStub = {
  props: ["title", "testId", "locale"],
  template: "<section :data-test=\"testId\"><slot /></section>",
};

describe("MobileSplitSheets", () => {
  it("shows pane names, activity, current state and full-title tooltips", async () => {
    const { stores, panes } = await splitFixture();
    const wrapper = mount(MobileSplitSheets, {
      props: { open: true, store: stores, panes, focused: 1, locale: "en" },
      global: { stubs: { MobileSheet: MobileSheetStub } },
    });
    const rows = wrapper.findAll(select("split-page-row"));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.classes()).toContain("is-pending");
    expect(rows[1]!.classes()).toContain("is-running");
    expect(rows[0]!.text()).toContain("Needs confirmation");
    expect(rows[1]!.text()).toContain("Running");
    expect(rows[1]!.text()).toContain("Current");
    const focus = rows[1]!.get(select("split-page-focus"));
    expect(focus.attributes("aria-current")).toBe("page");
    expect(focus.find("strong").attributes("title")).toBe("Second pane");
    expect(rows[0]!.get(select("split-page-focus")).attributes("aria-label")).toContain("Needs confirmation");
  });

  it("focuses and closes panes without conflating the two actions", async () => {
    const { stores, panes } = await splitFixture();
    const wrapper = mount(MobileSplitSheets, {
      props: { open: true, store: stores, panes, focused: 1, locale: "en" },
      global: { stubs: { MobileSheet: MobileSheetStub } },
    });
    await wrapper.findAll(select("split-page-focus"))[0]!.trigger("click");
    expect(wrapper.emitted("focus")).toEqual([[0]]);
    expect(wrapper.emitted("close")).toHaveLength(1);
    await wrapper.findAll(select("split-page-close"))[0]!.trigger("click");
    expect(wrapper.emitted("close-pane")).toEqual([[0]]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("adds an available conversation and distinguishes empty search results", async () => {
    const { stores, panes } = await splitFixture();
    const wrapper = mount(MobileSplitSheets, {
      props: { open: true, store: stores, panes, focused: 0, locale: "zh" },
      global: { stubs: { MobileSheet: MobileSheetStub } },
    });
    const pick = wrapper.findAll(select("mobile-split-add-pick"));
    expect(pick).toHaveLength(1);
    await pick[0]!.trigger("click");
    expect(wrapper.emitted("open-scope")![0]![0]).toEqual({ instanceId: "i1", threadId: "t3" });
    expect(wrapper.emitted("close")).toHaveLength(1);

    await wrapper.get(select("mobile-split-add-search")).setValue("no-such-thread");
    expect(wrapper.get(select("mobile-split-add-empty")).text()).toBe("没有匹配的会话");
  });

  it("has an explicit open-pages empty state and 44px split controls", async () => {
    const { stores } = await splitFixture();
    const wrapper = mount(MobileSplitSheets, {
      props: { open: true, store: stores, panes: [], focused: 0, locale: "en" },
      global: { stubs: { MobileSheet: MobileSheetStub } },
    });
    expect(wrapper.get(select("mobile-split-pages-empty")).text()).toBe("No pages are open");
    const sheet = source("MobileSplitSheets.vue");
    expect(sheet).toContain("min-height: 2.75rem");
    expect(sheet).toContain("width: 2.75rem");
    expect(sheet).toContain("height: 2.75rem");
    expect(sheet).toContain("text-overflow: ellipsis");
    expect(sheet).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none;/);
  });
});
