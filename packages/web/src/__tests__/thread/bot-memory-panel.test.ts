import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import BotMemoryPanel from "../../components/BotMemoryPanel.vue";
import { settleConfirm } from "../../lib/use-confirm";
import type { BotMemoryApi, BotMemoryDetail } from "../../lib/bot-memory-api";

const original: BotMemoryDetail = { filename: "user_alpha.md", type: "user", title: "Alpha", body: "First body", updatedAt: "2026-01-01T00:00:00.000Z" };
const revised: BotMemoryDetail = { ...original, title: "Latest", body: "Latest body", updatedAt: "2026-01-02T00:00:00.000Z" };
function makeApi() {
  return {
    list: vi.fn(async () => ({ threadId: "bot-1", enabled: true, aboutMe: "", entries: [
      { filename: original.filename, type: original.type, title: original.title, preview: original.body, updatedAt: original.updatedAt },
      ...(["feedback", "project", "reference"] as const).map((type) => ({ filename: `${type}_example.md`, type, title: type, preview: type, updatedAt: original.updatedAt })),
    ] })),
    read: vi.fn(async () => original),
    create: vi.fn(async (input) => ({ ...original, ...input })),
    update: vi.fn(async (input) => ({ ...original, ...input, updatedAt: "2026-01-03T00:00:00.000Z" })),
    delete: vi.fn(async () => ({ deleted: true })),
    setConfig: vi.fn(async (input) => ({ enabled: input.enabled ?? true, aboutMe: input.aboutMe ?? "" })),
  } satisfies BotMemoryApi;
}
function render(api = makeApi()) {
  return mount(BotMemoryPanel, { props: { threadId: "bot-1", api, locale: "zh-CN" }, global: { stubs: { StreamMarkdown: true } } });
}
afterEach(() => { settleConfirm(false); vi.useRealTimers(); });

describe("BotMemoryPanel", () => {
  it("switches memory, searches after 200 ms, groups entries and opens new memory", async () => {
    vi.useFakeTimers();
    const api = makeApi();
    const wrapper = render(api);
    await flushPromises();
    expect(wrapper.find('[data-test="memory-group-user"]').exists()).toBe(true);
    for (const type of ["feedback", "project", "reference"]) expect(wrapper.find(`[data-test="memory-group-${type}"]`).exists()).toBe(true);
    await wrapper.get('[data-test="memory-enabled"]').setValue(false);
    expect(api.setConfig).toHaveBeenCalledWith({ enabled: false });
    await wrapper.get('[data-test="memory-search"]').setValue("alpha");
    expect(api.list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(api.list).toHaveBeenLastCalledWith("alpha");
    await wrapper.get('[data-test="memory-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-memory-editor"]').exists()).toBe(true);
    expect((wrapper.vm as unknown as { view: { kind: string } }).view.kind).toBe("edit");
  });

  it("does not save uncommitted IME text; saves after composition and flushes on blur", async () => {
    vi.useFakeTimers();
    const api = makeApi();
    const wrapper = render(api);
    await flushPromises();
    const field = wrapper.get('[data-test="memory-about"]');
    await field.trigger("compositionstart");
    await field.setValue("中文");
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.setConfig).not.toHaveBeenCalled();
    await field.trigger("compositionend");
    await vi.advanceTimersByTimeAsync(800);
    expect(api.setConfig).toHaveBeenCalledWith({ aboutMe: "中文" });
    await field.setValue("中文资料");
    await field.trigger("blur");
    await flushPromises();
    expect(api.setConfig).toHaveBeenCalledWith({ aboutMe: "中文资料" });
    expect(await (wrapper.vm as unknown as { flush: () => Promise<boolean> }).flush()).toBe(true);
  });

  it("shows Markdown detail and confirms delete", async () => {
    const api = makeApi();
    const wrapper = render(api);
    await flushPromises();
    await wrapper.get('[data-test="memory-card"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('stream-markdown-stub').attributes('text')).toBe("First body");
    const pending = wrapper.get('[data-test="memory-delete"]').trigger("click");
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    settleConfirm(true);
    await pending;
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith({ filename: original.filename, expectedUpdatedAt: original.updatedAt });
    expect(wrapper.find('[data-test="bot-memory-list"]').exists()).toBe(true);
  });

  it("autosaves a new entry after 800 ms and navigates back through exposed methods", async () => {
    vi.useFakeTimers();
    const api = makeApi();
    const wrapper = render(api);
    await flushPromises();
    expect(await (wrapper.vm as unknown as { handleBack: () => Promise<boolean> }).handleBack()).toBe(false);
    await wrapper.get('[data-test="memory-create"]').trigger("click");
    await wrapper.get('[data-test="memory-title"]').setValue("New");
    await wrapper.get('[data-test="memory-body"]').setValue("New body");
    await vi.advanceTimersByTimeAsync(800);
    expect(api.create).toHaveBeenCalledWith({ type: "user", title: "New", body: "New body" });
    expect(await (wrapper.vm as unknown as { handleBack: () => Promise<boolean> }).handleBack()).toBe(true);
    await flushPromises();
    expect(wrapper.find('[data-test="bot-memory-detail"]').exists()).toBe(true);
  });

  it.each(["latest", "mine"] as const)("resolves an edit conflict by choosing %s", async (choice) => {
    vi.useFakeTimers();
    const api = makeApi();
    api.read.mockResolvedValueOnce(original).mockResolvedValue(revised);
    if (choice === "mine") {
      api.update.mockRejectedValueOnce(Object.assign(new Error("bot-memory-changed"), { code: "precondition-failed" })).mockResolvedValue({ ...revised, title: "Mine", updatedAt: "2026-01-03T00:00:00.000Z" });
    } else api.update.mockRejectedValueOnce(Object.assign(new Error("bot-memory-changed"), { code: "precondition-failed" }));
    const wrapper = render(api);
    await flushPromises();
    await wrapper.get('[data-test="memory-card"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="memory-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="memory-title"]').setValue("Mine");
    await vi.advanceTimersByTimeAsync(800);
    await flushPromises();
    expect(wrapper.find('[data-test="memory-conflict"]').exists()).toBe(true);
    await wrapper.get(choice === "mine" ? '[data-test="memory-keep-mine"]' : '[data-test="memory-use-latest"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="memory-conflict"]').exists()).toBe(false);
    if (choice === "mine") expect(api.update).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Mine", expectedUpdatedAt: revised.updatedAt }));
    else expect((wrapper.get('[data-test="memory-title"]').element as HTMLInputElement).value).toBe("Latest");
  });

  it("keeps the editor open when an in-flight save is followed by invalid text", async () => {
    vi.useFakeTimers();
    const api = makeApi();
    let finishUpdate!: (entry: BotMemoryDetail) => void;
    api.update.mockImplementationOnce(() => new Promise((resolve) => { finishUpdate = resolve; }));
    const wrapper = render(api);
    await flushPromises();
    await wrapper.get('[data-test="memory-card"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="memory-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="memory-title"]').setValue("Changed");
    await vi.advanceTimersByTimeAsync(800);
    await wrapper.get('[data-test="memory-title"]').setValue("");
    const back = (wrapper.vm as unknown as { handleBack: () => Promise<boolean> }).handleBack();
    finishUpdate({ ...original, title: "Changed", updatedAt: revised.updatedAt });
    await back;
    await flushPromises();
    expect(wrapper.find('[data-test="bot-memory-editor"]').exists()).toBe(true);
    expect(wrapper.get('[role="status"]').text()).toContain("请填写");
  });
});
