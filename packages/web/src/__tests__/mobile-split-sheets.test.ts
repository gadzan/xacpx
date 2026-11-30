import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { primaryKeyFor, useSplitLayoutStore, type SplitPaneTarget } from "../stores/split-layout";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useInstancesStore } from "../stores/instances";
import MobileSplitSheets from "../components/MobileSplitSheets.vue";

vi.mock("../lib/agent-icons", () => ({ agentIconSvg: () => null }));

const sessionTarget = (alias: string): SplitPaneTarget => ({ kind: "session", instanceId: "i1", sessionAlias: alias });

function seedInstance(sessions: string[] = ["a1", "a2", "a3"]): void {
  const instances = useInstancesStore();
  instances.instances = [
    {
      id: "i1",
      name: "pc",
      online: true,
      lastSeenAt: null,
      sessions: sessions.map((alias) => ({ alias, agent: "codex", workspace: "w" })),
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "w", cwd: "/w" }],
      agentCatalog: [],
    } as never,
  ];
  const directBots = useDirectBotsStore();
  directBots.botsByInstance["i1"] = [
    { id: "b1", name: "Bee", agent: "codex", workspace: "w", enabled: true, updatedAt: "now" },
  ];
  directBots.botsLoaded["i1"] = true;
}

/** The sheets read the store's single open-sheet slot; nothing is shown until a
 *  top bar opens one. Teleport is stubbed so rows are assertable in place. */
function mountSheets() {
  return mount(MobileSplitSheets, { global: { stubs: { Teleport: true } } });
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ instances: [] }), { status: 200 })));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MobileSplitSheets.vue", () => {
  it("renders nothing until a top bar opens a sheet", async () => {
    seedInstance();
    const wrapper = mountSheets();
    await flushPromises();
    expect(wrapper.find('[data-test="mobile-split-pages-sheet"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="mobile-split-add-sheet"]').exists()).toBe(false);
  });

  it("lists every page, marks the focused one and switches pages", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.addColumn(primary, sessionTarget("a3"), "manual");
    store.focusColumn(primary, store.layoutFor(primary).columns[0]!.id);
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();

    const rows = wrapper.findAll('[data-test="split-page-row"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.text()).toContain("a1");
    expect(rows[0]!.classes()).toContain("bg-accent-soft");
    expect(rows[1]!.classes()).not.toContain("bg-accent-soft");
    // First row cannot move up, last cannot move down, and the first is home already.
    expect(rows[0]!.find('[data-test="split-page-up"]').exists()).toBe(false);
    expect(rows[0]!.find('[data-test="split-page-promote"]').exists()).toBe(false);
    expect(rows[2]!.find('[data-test="split-page-down"]').exists()).toBe(false);

    await rows[2]!.find('[data-test="split-page-focus"]').trigger("click");
    await flushPromises();
    expect(store.layoutFor(primary).focusedColumnId).toBe(store.layoutFor(primary).columns[2]!.id);
    expect(store.splitSheet).toBeNull();
  });

  it("reordering re-keys the layout and tells the parent to follow the new home page", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.addColumn(primary, sessionTarget("a3"), "manual");
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();

    await wrapper.findAll('[data-test="split-page-up"]')[0]!.trigger("click");
    await flushPromises();
    const movedKey = primaryKeyFor(sessionTarget("a2"));
    expect(store.layoutsByPrimary[primary]).toBeUndefined();
    expect(store.layoutsByPrimary[movedKey]?.columns.map((c) => c.target.kind === "session" && c.target.sessionAlias))
      .toEqual(["a2", "a1", "a3"]);
    expect(wrapper.emitted("promote")?.[0]?.[0]).toEqual(sessionTarget("a2"));
    // The sheet followed the migrated layout instead of blanking on the old key.
    expect(wrapper.findAll('[data-test="split-page-row"]')).toHaveLength(3);

    // The sheet keeps working on the migrated layout.
    await wrapper.findAll('[data-test="split-page-down"]')[0]!.trigger("click");
    await flushPromises();
    expect(store.layoutsByPrimary[primary]?.columns.map((c) => c.target.kind === "session" && c.target.sessionAlias))
      .toEqual(["a1", "a2", "a3"]);
    expect(wrapper.emitted("promote")?.[1]?.[0]).toEqual(sessionTarget("a1"));
    expect(wrapper.findAll('[data-test="split-page-row"]')).toHaveLength(3);
  });

  it("promoting a page keeps the sheet on the migrated layout", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();

    await wrapper.findAll('[data-test="split-page-promote"]')[0]!.trigger("click");
    await flushPromises();
    expect(store.layoutsByPrimary[primary]).toBeUndefined();
    expect(store.layoutsByPrimary[primaryKeyFor(sessionTarget("a2"))]?.columns[0]!.target).toEqual(sessionTarget("a2"));
    expect(wrapper.emitted("promote")?.[0]?.[0]).toEqual(sessionTarget("a2"));
    // Promoting is not closing: the sheet stays open with the same pages.
    expect(wrapper.findAll('[data-test="split-page-row"]')).toHaveLength(2);
  });

  it("closing the home page migrates the layout to the next page", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.addColumn(primary, sessionTarget("a3"), "manual");
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();

    await wrapper.findAll('[data-test="split-page-close"]')[0]!.trigger("click");
    await flushPromises();
    expect(store.layoutsByPrimary[primary]).toBeUndefined();
    expect(store.layoutsByPrimary[primaryKeyFor(sessionTarget("a2"))]?.columns
      .map((c) => c.target.kind === "session" && c.target.sessionAlias)).toEqual(["a2", "a3"]);
    expect(wrapper.emitted("promote")?.[0]?.[0]).toEqual(sessionTarget("a2"));
    // The sheet lists the remaining pages, not an empty layout.
    expect(wrapper.findAll('[data-test="split-page-row"]')).toHaveLength(2);
  });

  it("closing down to one page closes the sheet: the pager is gone", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();

    await wrapper.findAll('[data-test="split-page-close"]')[0]!.trigger("click");
    await flushPromises();
    expect(store.splitSheet).toBeNull();
    expect(wrapper.find('[data-test="mobile-split-pages-sheet"]').exists()).toBe(false);
  });

  it("offers no close on the last page", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-page-row"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="split-page-close"]').exists()).toBe(false);
  });

  it("searches the add list, skips open pages and appends the pick", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.openSplitSheet("add", primary);
    const wrapper = mountSheets();
    await flushPromises();

    // a1 + a2 are open; a3 and the enabled Bot remain.
    expect(wrapper.findAll('[data-test="mobile-split-add-pick"]')).toHaveLength(2);
    await wrapper.find('[data-test="mobile-split-add-search"]').setValue("a3");
    await flushPromises();
    const filtered = wrapper.findAll('[data-test="mobile-split-add-pick"]');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.text()).toContain("a3");

    await filtered[0]!.trigger("click");
    await flushPromises();
    expect(store.layoutFor(primary).columns.map((c) => c.target.kind === "session" && c.target.sessionAlias))
      .toEqual(["a1", "a2", "a3"]);
    expect(store.splitSheet).toBeNull();
  });

  it("adds a Bot page and explains an empty search", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.openSplitSheet("add", primary);
    const wrapper = mountSheets();
    await flushPromises();

    await wrapper.find('[data-test="mobile-split-add-search"]').setValue("zzz");
    await flushPromises();
    expect(wrapper.find('[data-test="mobile-split-add-empty"]').exists()).toBe(true);

    await wrapper.find('[data-test="mobile-split-add-search"]').setValue("bee");
    await flushPromises();
    await wrapper.find('[data-test="mobile-split-add-pick"]').trigger("click");
    await flushPromises();
    const columns = store.layoutFor(primary).columns;
    expect(columns).toHaveLength(2);
    expect(columns[1]!.target).toEqual({ kind: "bot", instanceId: "i1", botId: "b1" });
  });

  it("the pages sheet leads to the add picker for the same layout", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.openSplitSheet("pages", primary);
    const wrapper = mountSheets();
    await flushPromises();

    await wrapper.find('[data-test="sheet-split-add"]').trigger("click");
    await flushPromises();
    expect(store.splitSheet).toEqual({ kind: "add", primary });
    expect(wrapper.find('[data-test="mobile-split-add-sheet"]').exists()).toBe(true);
  });

  it("opening the add picker lazily fetches Bots and clears the last search", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const directBots = useDirectBotsStore();
    // No Bot list yet: the sheet opens straight from the store, as the session ⋯
    // sheet and a Bot's ⋯ sheet do, with no component of its own in between.
    directBots.botsLoaded["i1"] = false;
    const loadBots = vi.spyOn(directBots, "loadBots").mockResolvedValue(undefined as never);

    store.openSplitSheet("add", primary);
    const wrapper = mountSheets();
    await flushPromises();
    expect(loadBots).toHaveBeenCalledWith("i1");

    // A previous search never survives into the next open.
    await wrapper.find('[data-test="mobile-split-add-search"]').setValue("a3");
    await flushPromises();
    expect(wrapper.findAll('[data-test="mobile-split-add-pick"]')).toHaveLength(1);
    store.openSplitSheet("pages", primary);
    await flushPromises();
    store.openSplitSheet("add", primary);
    await flushPromises();
    expect((wrapper.find('[data-test="mobile-split-add-search"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.findAll('[data-test="mobile-split-add-pick"]').length).toBe(2);
  });
});
