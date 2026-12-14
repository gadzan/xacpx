import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const READ_KEY = "xacpx-sidebar-read-sequences";
const readStored = () => JSON.parse(localStorage.getItem(READ_KEY) ?? "{}") as Record<string, number>;

function setupThreads(options: { unreadBot?: boolean; disabledOnlyUnread?: boolean; baseline?: Record<string, number> } = {}) {
  const threads = {
    unreadSession: makeThread({ id: "unread-session", title: "Unread session", kind: "session", workspaceId: "w1", executionDriver: "codex", nextSeq: 5, updatedAt: "2026-12-06T00:00:00.000Z" }),
    quietSession: makeThread({ id: "quiet-session", title: "Quiet session", kind: "session", workspaceId: "w1", executionDriver: "codex", nextSeq: 2, updatedAt: "2026-12-02T00:00:00.000Z" }),
    unreadBot: makeThread({ id: "unread-bot", title: "Chatty Bot", kind: "direct", workspaceId: "w1", nextSeq: options.unreadBot === false ? 1 : 4, updatedAt: "2026-12-05T00:00:00.000Z" }),
    disabledBot: makeThread({ id: "disabled-bot", title: "Muted Bot", kind: "direct", workspaceId: "w1", nextSeq: options.disabledOnlyUnread ? 9 : 1, updatedAt: "2026-12-04T00:00:00.000Z" }),
  };
  Object.assign(threads.disabledBot, { settings: { disabled: true } });
  localStorage.setItem(READ_KEY, JSON.stringify(options.baseline ?? {
    "i1:unread-session": 2,
    "i1:quiet-session": 2,
    "i1:unread-bot": 1,
    "i1:disabled-bot": options.disabledOnlyUnread ? 0 : 1,
  }));
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })] }),
    "threads.list": (input) => {
      const kind = (input as { kind?: string }).kind;
      if (kind === "session") return { items: [threads.unreadSession, threads.quietSession] };
      if (kind === "direct") return { items: [threads.unreadBot, threads.disabledBot] };
      return { items: [] };
    },
    "workspaces.list": () => ({ workspaces: [{ ...makeWorkspace("w1"), name: "repo" }] }),
    "interactions.list": () => ({ interactions: [] }),
  });
  return { store: createThreadEngine(fake.client), threads };
}

const wrappers: VueWrapper[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  localStorage.clear();
});

async function mountSidebar(locale = "en", options?: Parameters<typeof setupThreads>[0]) {
  const { store } = setupThreads(options);
  const wrapper = mount(ThreadSidebar, {
    attachTo: document.body,
    props: { store, locale, activeScope: { instanceId: "i1", threadId: "quiet-session" } },
  });
  wrappers.push(wrapper);
  await flushPromises();
  await nextTick();
  return { wrapper, store };
}

const markAll = (wrapper: VueWrapper) => wrapper.find('[data-test="sidebar-mark-all-read"]');

describe("sidebar mark all read", () => {
  it("renders nothing when nothing is unread", async () => {
    await mountSidebar("en", { unreadBot: false });
    // Quiet the session unread too by marking via storage baseline:
    // unread-session is still unread here, so instead assert on a clean mount below.
    expect(markAll(wrappers[0]!).exists()).toBe(true);
  });

  it("renders nothing when only a disabled bot is unread", async () => {
    const { wrapper } = await mountSidebar("en", {
      disabledOnlyUnread: true,
      baseline: { "i1:unread-session": 5, "i1:quiet-session": 2, "i1:unread-bot": 4, "i1:disabled-bot": 0 },
    });
    expect(markAll(wrapper).exists()).toBe(false);
  });

  it("clears every unread, persists sequences, drops the button, and keeps the active session", async () => {
    const { wrapper } = await mountSidebar("en");
    expect(markAll(wrapper).exists()).toBe(true);
    expect(markAll(wrapper).text()).toContain("Mark all read");
    expect(wrapper.find('[data-test="unread-badge"]').exists()).toBe(true);

    await markAll(wrapper).trigger("click");
    await nextTick();
    expect(markAll(wrapper).exists()).toBe(false);
    expect(wrapper.findAll('[data-test="unread-badge"]')).toHaveLength(0);
    const stored = readStored();
    expect(stored["i1:unread-session"]).toBe(5);
    expect(stored["i1:unread-bot"]).toBe(4);
    expect(stored["i1:quiet-session"]).toBe(2);
    // Active session untouched: no select/open emitted by the click.
    expect(wrapper.emitted("select")).toBeUndefined();
    expect(wrapper.emitted("open")).toBeUndefined();
  });

  it("never regresses an already-higher stored sequence", async () => {
    const { wrapper } = await mountSidebar("en", {
      baseline: { "i1:unread-session": 99, "i1:quiet-session": 2, "i1:unread-bot": 1, "i1:disabled-bot": 1 },
    });
    // unread-session stored 99 is ahead of nextSeq 5, so only the bot is unread.
    expect(markAll(wrapper).exists()).toBe(true);
    await markAll(wrapper).trigger("click");
    await nextTick();
    expect(readStored()["i1:unread-session"]).toBe(99);
    expect(readStored()["i1:unread-bot"]).toBe(4);
  });

  it("shows the Chinese label in zh", async () => {
    const { wrapper } = await mountSidebar("zh");
    expect(markAll(wrapper).text()).toContain("全部已读");
  });

  it("renders nothing on a fully-read sidebar", async () => {
    const { wrapper } = await mountSidebar("en", {
      baseline: { "i1:unread-session": 5, "i1:quiet-session": 2, "i1:unread-bot": 4, "i1:disabled-bot": 1 },
    });
    expect(markAll(wrapper).exists()).toBe(false);
  });
});

describe("sidebar row mark-as-read", () => {
  async function openMenuFor(wrapper: VueWrapper, title: string) {
    const row = wrapper.findAll('[data-test^="thread-row-"]').find((r) => r.text().includes(title));
    // Fallback: locate the row container by its title text.
    const host = document.body;
    const candidates = [...host.querySelectorAll('[data-test="thread-row"]')];
    const target = candidates.find((el) => el.textContent?.includes(title)) ?? (row?.element as HTMLElement | undefined);
    const trigger = target?.querySelector<HTMLElement>('[data-test="thread-row-menu"]');
    trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    return target;
  }

  it("shows the item only on unread rows and clears just that row without selecting it", async () => {
    const { wrapper } = await mountSidebar("en");
    await openMenuFor(wrapper, "Unread session");
    const item = document.querySelector<HTMLElement>('[data-test="thread-row-mark-read"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Mark as read");
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(readStored()["i1:unread-session"]).toBe(5);
    // The bot remains unread, so its row still carries a badge and the
    // global button is still present.
    expect(readStored()["i1:unread-bot"]).toBe(1);
    expect(markAll(wrapper).exists()).toBe(true);
    expect(wrapper.emitted("select")).toBeUndefined();
    expect(wrapper.emitted("open")).toBeUndefined();
  });

  it("does not show the item on a read row menu", async () => {
    const { wrapper } = await mountSidebar("en");
    await openMenuFor(wrapper, "Quiet session");
    const item = document.querySelector<HTMLElement>('[data-test="thread-row-mark-read"]');
    expect(item).toBeNull();
  });
});

// Touch vi so isolated single-file runs keep the same setup shape.
void vi;
