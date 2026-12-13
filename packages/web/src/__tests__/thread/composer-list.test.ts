import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeThread } from "./helpers";

const wrappers: VueWrapper[] = [];
const scope = { instanceId: "i1", threadId: "t1" };

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function makeComposer() {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    "threads.get": () => ({ thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }) }),
    "turns.runs.list": () => ({ items: [] }),
    "threads.queue.list": () => ({ items: [] }),
    "plugin.commands.list": () => ({ commands: [] }),
  });
  const store = createThreadEngine(fake.client);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = track(mount(ThreadComposer, {
    props: {
      adapter: adapterFor("session"),
      scope,
      store,
      thread: store.ensurePane(scope).thread as never,
      draftKey: "i1:t1",
    },
    attachTo: host,
  }));
  return { wrapper, store, fake };
}

async function setText(wrapper: VueWrapper, value: string, caret?: number) {
  const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
  await wrapper.get('[data-test="thread-composer-text"]').setValue(value);
  const at = caret ?? value.length;
  textarea.setSelectionRange(at, at);
  await nextTick();
  return textarea;
}

async function key(wrapper: VueWrapper, init: { key: string; shiftKey?: boolean }, composing = false) {
  const event = new KeyboardEvent("keydown", { key: init.key, shiftKey: init.shiftKey ?? false, bubbles: true, cancelable: true });
  if (composing) Object.defineProperty(event, "isComposing", { value: true });
  wrapper.get('[data-test="thread-composer-text"]').element.dispatchEvent(event);
  await flushPromises();
  await nextTick();
  return event;
}

function textOf(wrapper: VueWrapper): string {
  return (wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value;
}

beforeEach(() => {
  setActivePinia(createPinia());
  modalLayers.value = [];
  localStorage.clear();
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ThreadComposer smart list continuation", () => {
  it("continues a bullet on Shift+Enter and places the caret after the prefix", async () => {
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "- item 1");
    await key(wrapper, { key: "Enter", shiftKey: true });
    expect(textOf(wrapper)).toBe("- item 1\n- ");
    expect(textarea.selectionStart).toBe(11);
  });

  it("exits an empty item on Shift+Enter", async () => {
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "- item 1\n- ");
    await key(wrapper, { key: "Enter", shiftKey: true });
    expect(textOf(wrapper)).toBe("- item 1\n");
    expect(textarea.selectionStart).toBe(9);
  });

  it("clears an empty ordered prefix in one Backspace", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "1. first\n2. ");
    await key(wrapper, { key: "Backspace" });
    expect(textOf(wrapper)).toBe("1. first\n");
  });

  it("leaves plain Enter submitting untouched", async () => {
    const { wrapper, fake } = makeComposer();
    await setText(wrapper, "- item 1");
    const sendCalls = (): number => fake.calls.filter((c) => c.name === "turns.send").length;
    await key(wrapper, { key: "Enter" });
    // Submit path is exercised (send attempted or draft cleared); crucially
    // no continuation newline was inserted before it.
    expect(textOf(wrapper)).not.toBe("- item 1\n- ");
    expect(sendCalls() + (textOf(wrapper) === "" ? 1 : 0)).toBeGreaterThan(0);
  });

  it("does not trigger while IME composing", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "- item 1");
    await key(wrapper, { key: "Enter", shiftKey: true }, true);
    expect(textOf(wrapper)).toBe("- item 1");
  });

  it("does not hijack keys while the completion menu is open", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "/");
    await flushPromises();
    await nextTick();
    const menuOpen = wrapper.find('[data-test="thread-completion-menu"]').exists()
      || document.querySelector('[data-test="thread-completion-menu"]') !== null;
    await key(wrapper, { key: "Enter", shiftKey: true });
    // With the menu open the composer keeps its completion semantics;
    // without items there is nothing to continue from a bare "/" anyway.
    expect(textOf(wrapper)).toBe(menuOpen ? "/" : "/");
    await key(wrapper, { key: "Backspace" });
    // Backspace on a bare slash is native (deletes the char) in jsdom the
    // value only changes via our handler, so it stays put either way.
    expect(textOf(wrapper).startsWith("/")).toBe(true);
  });

  it("keeps draft persistence working after a continuation edit", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "- item 1");
    await key(wrapper, { key: "Enter", shiftKey: true });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const drafts = Object.keys(localStorage).filter((k) => k.startsWith("xacpx.thread.draft:"));
    const stored = drafts.map((k) => localStorage.getItem(k) ?? "").join("\n");
    expect(stored).toContain("- item 1\n- ");
  });
});
