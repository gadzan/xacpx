import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import CollabTabBody from "../../thread/right-sidebar/tabs/CollabTabBody.vue";
import SplitThreadTabBody from "../../thread/right-sidebar/tabs/SplitThreadTabBody.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine, type ThreadScope } from "../../thread/store";
import { deferred, fakeClient, makeThread } from "./helpers";

const scope: ThreadScope = { instanceId: "i1", threadId: "t-self" };
const wrappers: VueWrapper[] = [];

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

beforeEach(() => setActivePinia(createPinia()));

function collabStore(extra: Record<string, (input: unknown) => unknown> = {}, threads?: Thread[]) {
  const bot = makeThread({ id: "t-bot", kind: "direct", title: "Ada the Bot" });
  const group = makeThread({ id: "t-group", kind: "group", title: "Review Crew" });
  const session = makeThread({ id: "t-session", kind: "session", title: "Ship the release" });
  const self = makeThread({ id: "t-self", kind: "direct", title: "Me" });
  const list = threads ?? [self, bot, group, session];
  const fake = fakeClient({
    "threads.list": (input) => {
      const kind = (input as { kind?: string } | null)?.kind;
      return { items: list.filter((thread) => !kind || thread.kind === kind) };
    },
    "threads.get": (input) => {
      const threadId = (input as { threadId?: string } | null)?.threadId;
      const thread = list.find((entry) => entry.id === threadId);
      if (!thread) throw Object.assign(new Error("thread not found"), { code: "not-found" });
      return { thread };
    },
    "threads.timeline": () => ({ events: [], hasMore: false }),
    "interactions.list": () => ({ interactions: [] }),
    "plugin.collab.list": () => ({ envelopes: [] }),
    ...extra,
  });
  return { fake, store: createThreadEngine(fake.client), bot, group, session, self };
}

function mountBody(
  store: ReturnType<typeof collabStore>["store"],
  props: Record<string, unknown> = {},
  component: typeof CollabTabBody | typeof SplitThreadTabBody = CollabTabBody,
) {
  const wrapper = mount(component as never, {
    attachTo: document.body,
    props: {
      store,
      scope,
      tabId: "collab-1",
      active: true,
      locale: "en",
      state: {},
      ...props,
    } as never,
  });
  wrappers.push(wrapper as VueWrapper);
  return wrapper as VueWrapper;
}

const q = (test: string) => document.querySelector<HTMLElement>(`[data-test="${test}"]`);
const need = (test: string) => {
  const found = q(test);
  if (!found) throw new Error(`missing ${test}`);
  return found;
};
const patches = (wrapper: VueWrapper) => (wrapper.emitted("patchState") ?? []).map((call) => call[0] as Record<string, unknown>);
function lastPatch(wrapper: VueWrapper, key: string): unknown {
  const found = patches(wrapper).filter((patch) => Object.prototype.hasOwnProperty.call(patch, key));
  return found.length ? found[found.length - 1]![key] : undefined;
}

async function setChecked(element: HTMLInputElement): Promise<void> {
  element.checked = true;
  element.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
}

async function setText(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  await flushPromises();
}

describe("CollabTabBody (right-sidebar collaboration)", () => {
  it("dispatches to multiple selected peers and reports the returned receipt", async () => {
    const send = vi.fn(async (_input: unknown) => ({ ok: true }));
    const { store } = collabStore({ "plugin.collab.send": send });
    const wrapper = mountBody(store, { tabId: "collab-multi" });
    await flushPromises();

    expect(need("collab-mode-message").getAttribute("aria-selected")).toBe("true");
    await setChecked(need("collab-target-t-bot") as HTMLInputElement);
    await setChecked(need("collab-target-t-session") as HTMLInputElement);
    await setText(need("collab-hub-text") as HTMLTextAreaElement, "Ship it together");

    const button = need("collab-hub-send") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    button.click();
    await flushPromises();
    await flushPromises();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      instanceId: "i1",
      sourceThreadId: "t-self",
      targetThreadIds: ["t-bot", "t-session"],
      text: "Ship it together",
      mode: "broadcast",
    });
    expect(need("collab-hub-notice").textContent).toContain("Sent");
    expect((need("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    expect(lastPatch(wrapper, "lastReceipt")).toBeNull();
  });

  it("opens the peer conversation from a record without closing anything", async () => {
    const { store } = collabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "env-1",
          mode: "message",
          sourceThreadId: "t-self",
          sourceTitle: "Me",
          targetThreadId: "t-bot",
          targetTitle: "Ada the Bot",
          status: "sent",
          summary: "hello",
          createdAt: "2026-12-04T00:00:00.000Z",
        }],
      }),
    });
    const wrapper = mountBody(store);
    await flushPromises();

    (need("collab-record-peer") as HTMLButtonElement).click();
    expect((wrapper.emitted("openScope") as unknown[][] | undefined)?.at(-1)).toEqual([{ instanceId: "i1", threadId: "t-bot" }]);
    // The body owns no drawer chrome, so nothing may be closed here.
    expect(wrapper.emitted("close")).toBeUndefined();
  });

  it("shows a compact notice when the collaboration plugin is unavailable", async () => {
    const { store } = collabStore({
      "plugin.collab.list": () => {
        throw new Error("unknown-rpc: plugin.collab.list");
      },
    });
    mountBody(store);
    await flushPromises();
    expect(need("collab-hub-unavailable").textContent?.trim().length).toBeGreaterThan(0);
    expect(q("collab-hub-compose")).toBeNull();
  });

  it("scopes the compose draft to its conversation and never leaks it to another", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, { tabId: "collab-draft" });
    await flushPromises();
    await setChecked(need("collab-target-t-bot") as HTMLInputElement);
    await setText(need("collab-hub-text") as HTMLTextAreaElement, "Only for Ada");

    const draft = lastPatch(wrapper, "draft") as { scopeKey: string; text: string; selectedIds: string[] };
    expect(draft.scopeKey).toBe("i1::t-self");
    expect(draft.text).toBe("Only for Ada");
    expect(draft.selectedIds).toEqual(["t-bot"]);

    wrapper.unmount();

    // Same stored draft on the same conversation comes back...
    const same = mountBody(store, { tabId: "collab-draft", state: { draft } });
    await flushPromises();
    expect((need("collab-hub-text") as HTMLTextAreaElement).value).toBe("Only for Ada");
    expect((need("collab-target-t-bot") as HTMLInputElement).checked).toBe(true);
    same.unmount();

    // ...but a different conversation starts clean even with that state.
    const other = mountBody(store, {
      tabId: "collab-draft",
      scope: { instanceId: "i1", threadId: "t-session" },
      state: { draft },
    });
    await flushPromises();
    expect((need("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    expect((need("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
  });

  it("hydrates a stored draft on mount and forwards patchState on every edit", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      state: {
        draft: {
          scopeKey: "i1::t-self",
          mode: "delegate",
          text: "hand this over",
          selectedIds: ["t-bot"],
          autoReturn: false,
          attachCount: 7,
        },
      },
    });
    await flushPromises();

    expect(need("collab-mode-delegate").getAttribute("aria-selected")).toBe("true");
    expect((need("collab-hub-text") as HTMLTextAreaElement).value).toBe("hand this over");
    expect((need("collab-target-t-bot") as HTMLInputElement).checked).toBe(true);
    expect((need("collab-auto-return") as HTMLInputElement).checked).toBe(false);

    await setText(need("collab-hub-text") as HTMLTextAreaElement, "hand this over now");
    const draft = lastPatch(wrapper, "draft") as { text: string; mode: string };
    expect(draft.text).toBe("hand this over now");
    expect(draft.mode).toBe("delegate");
  });
});

describe("SplitThreadTabBody (right-sidebar split conversation)", () => {
  it("offers a compact search picker, then binds the chosen conversation", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, { tabId: "split-1" }, SplitThreadTabBody);
    await flushPromises();

    expect(need("split-thread-picker")).toBeTruthy();
    expect(q("split-thread-group-bots")).toBeTruthy();
    expect(q("split-thread-group-sessions")).toBeTruthy();
    expect(q("split-thread-option-t-self")).toBeNull();

    (need("split-thread-search") as HTMLInputElement).value = "ada";
    need("split-thread-search").dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    expect(q("split-thread-group-sessions")).toBeNull();

    (need("split-thread-option-t-bot") as HTMLButtonElement).click();
    await flushPromises();
    expect(patches(wrapper).some((patch) => patch.instanceId === "i1" && patch.threadId === "t-bot")).toBe(true);
    expect((wrapper.emitted("titleChange") as unknown[][] | undefined)?.at(-1)).toEqual(["Ada the Bot"]);
  });

  it("renders the bound conversation pane with a compact header and opens it in the main pane", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-bound",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();

    expect(q("split-thread-picker")).toBeNull();
    expect(need("split-thread-header")).toBeTruthy();
    expect(need("split-thread-title").textContent).toContain("Ship the release");
    expect(wrapper.findComponent(ThreadPane).exists()).toBe(true);
    expect(wrapper.findComponent(ThreadPane).props("autoLoad")).toBe(true);
    expect((wrapper.emitted("titleChange") as unknown[][] | undefined)?.at(-1)).toEqual(["Ship the release"]);

    (need("split-thread-open-main") as HTMLButtonElement).click();
    expect((wrapper.emitted("openScope") as unknown[][] | undefined)?.at(-1)).toEqual([{ instanceId: "i1", threadId: "t-session" }]);
  });

  it("lets a restored, already-bound tab switch to another conversation", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-restored",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();

    // The catalog is fetched for an active tab even when it opens bound, so the
    // header switch is not stuck on the conversation it already shows.
    const values = [...document.querySelectorAll<HTMLOptionElement>('[data-test="split-thread-switch"] option')]
      .map((option) => option.value);
    expect(values[0]).toBe("t-session");
    expect(values).toContain("t-bot");
    expect(values).toContain("t-group");
    expect(values.length).toBeGreaterThan(1);

    const select = need("split-thread-switch") as HTMLSelectElement;
    select.value = "t-bot";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flushPromises();
    expect(patches(wrapper).some((patch) => patch.threadId === "t-bot")).toBe(true);
  });

  it("never offers the host conversation in the header switch", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-host-excluded",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();

    const values = [...document.querySelectorAll<HTMLOptionElement>('[data-test="split-thread-switch"] option')]
      .map((option) => option.value);
    expect(values).not.toContain("t-self");
    // The bound conversation stays selectable as the current value.
    expect(values).toContain("t-session");
  });

  it("claims conversation shortcuts only while the split holds focus", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-focus",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();

    const pane = () => wrapper.findComponent(ThreadPane);
    expect(pane().props("shortcutActive")).toBe(false);

    const root = need("split-thread-tab-body");
    root.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await flushPromises();
    expect(pane().props("shortcutActive")).toBe(true);

    // Focus moving between children of the split keeps the claim.
    root.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: root }));
    await flushPromises();
    expect(pane().props("shortcutActive")).toBe(true);

    // Focus leaving the split hands shortcuts back to the main pane.
    root.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
    await flushPromises();
    expect(pane().props("shortcutActive")).toBe(false);
  });

  it("does not auto-load a bound pane while the tab is inactive", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-idle",
      active: false,
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    expect(wrapper.findComponent(ThreadPane).props("autoLoad")).toBe(false);
  });

  it("falls back to the picker when the bound conversation is archived or gone", async () => {
    const archived = makeThread({ id: "t-old", kind: "session", title: "Old thread", status: "archived" });
    const { store } = collabStore({
      "threads.get": (input) => {
        const threadId = (input as { threadId?: string } | null)?.threadId;
        if (threadId === "t-old") return { thread: archived };
        const error = new Error("thread not found") as Error & { code?: string };
        error.code = "not-found";
        throw error;
      },
      "threads.timeline": () => ({ events: [], hasMore: false }),
    }, [archived, makeThread({ id: "t-self", kind: "direct", title: "Me" })]);

    const archivedView = mountBody(store, {
      tabId: "split-archived",
      state: { instanceId: "i1", threadId: "t-old" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();
    expect(need("split-thread-picker")).toBeTruthy();
    expect(need("split-thread-unavailable").textContent).toContain("archived");
    archivedView.unmount();

    const missingView = mountBody(store, {
      tabId: "split-missing",
      state: { instanceId: "i1", threadId: "t-missing" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();
    expect(need("split-thread-picker")).toBeTruthy();
    expect(need("split-thread-unavailable").textContent).toContain("no longer available");
    expect(missingView.findComponent(ThreadPane).exists()).toBe(false);
  });

  it("clears the binding back to the picker without emitting openScope", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-clear",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();

    (need("split-thread-clear") as HTMLButtonElement).click();
    await flushPromises();
    expect(patches(wrapper).some((patch) => patch.threadId === "")).toBe(true);
    // A real host stores the patch and feeds it back as state.
    await wrapper.setProps({ state: { instanceId: "", threadId: "" } });
    await flushPromises();
    expect(need("split-thread-picker")).toBeTruthy();
    expect(wrapper.emitted("openScope")).toBeUndefined();
  });

  it("relays the embedded pane's real emits: open, split and scheduled tasks", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-wiring",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();

    const pane = wrapper.findComponent(ThreadPane);
    expect(pane.exists()).toBe(true);
    pane.vm.$emit("open", { instanceId: "i1", threadId: "t-bot" });
    pane.vm.$emit("split", { instanceId: "i1", threadId: "t-bot" });
    pane.vm.$emit("open-scheduled");
    await flushPromises();

    expect((wrapper.emitted("openScope") as unknown[][] | undefined)?.at(-1)).toEqual([{ instanceId: "i1", threadId: "t-bot" }]);
    expect((wrapper.emitted("split") as unknown[][] | undefined)?.at(-1)).toEqual([{ instanceId: "i1", threadId: "t-bot" }]);
    expect(wrapper.emitted("open-scheduled")).toHaveLength(1);
  });

  it("unbinds itself when its bound conversation is deleted, and ignores other scopes", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-deleted",
      state: { instanceId: "i1", threadId: "t-session" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();
    const pane = wrapper.findComponent(ThreadPane);

    // Another conversation being deleted is none of this tab's business.
    pane.vm.$emit("deleted", { instanceId: "i1", threadId: "t-other" });
    await flushPromises();
    expect(patches(wrapper).some((patch) => patch.threadId === "")).toBe(false);
    expect(wrapper.findComponent(ThreadPane).exists()).toBe(true);

    pane.vm.$emit("deleted", { instanceId: "i1", threadId: "t-session" });
    await flushPromises();
    expect(patches(wrapper).at(-1)).toMatchObject({ instanceId: "", threadId: "" });
    expect((wrapper.emitted("titleChange") as unknown[][] | undefined)?.at(-1)).toEqual([""]);

    await wrapper.setProps({ state: { instanceId: "", threadId: "" } });
    await flushPromises();
    expect(need("split-thread-picker")).toBeTruthy();
    expect(wrapper.findComponent(ThreadPane).exists()).toBe(false);
  });

  it("unbinds itself when its bound bot is removed", async () => {
    const { store } = collabStore();
    const wrapper = mountBody(store, {
      tabId: "split-removed",
      state: { instanceId: "i1", threadId: "t-bot" },
    }, SplitThreadTabBody);
    await flushPromises();
    await flushPromises();
    const pane = wrapper.findComponent(ThreadPane);
    pane.vm.$emit("removed", { instanceId: "i1", threadId: "t-bot" });
    await flushPromises();
    expect(patches(wrapper).at(-1)).toMatchObject({ instanceId: "", threadId: "" });
    expect((wrapper.emitted("titleChange") as unknown[][] | undefined)?.at(-1)).toEqual([""]);
  });
});
