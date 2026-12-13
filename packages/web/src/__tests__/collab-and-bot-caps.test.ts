import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createThreadEngine } from "../thread/store";
import { adapterFor } from "../thread/kind-adapters";
import CollabHubDrawer from "../components/CollabHubDrawer.vue";
import ThreadPane from "../thread/ThreadPane.vue";
import BotCapabilitiesSection from "../components/BotCapabilitiesSection.vue";
import BotEditPanel from "../components/BotEditPanel.vue";
import ThreadHeader from "../thread/ThreadHeader.vue";
import { fakeClient, makeThread, deferred } from "./thread/helpers";
import { settleConfirm, useConfirmState } from "../lib/use-confirm";
import { i18n } from "../i18n";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

const scope = { instanceId: "i1", threadId: "t-self" };

function threadList(threads: Thread[]) {
  return (input: unknown) => {
    const kind = (input as { kind?: string } | null)?.kind;
    return { items: threads.filter((thread) => !kind || thread.kind === kind) };
  };
}

function makeCollabStore(extraHandlers: Record<string, (input: unknown) => unknown> = {}) {
  const botThread = makeThread({ id: "t-bot", kind: "direct", title: "Ada the Bot" });
  const sessionThread = makeThread({ id: "t-session", kind: "session", title: "Ship the release" });
  const selfThread = makeThread({ id: "t-self", kind: "direct", title: "Me" });
  const fake = fakeClient({
    "threads.list": threadList([selfThread, botThread, sessionThread]),
    "plugin.collab.list": () => ({ envelopes: [] }),
    ...extraHandlers,
  });
  const store = createThreadEngine(fake.client);
  return { fake, store, botThread, sessionThread, selfThread };
}

function mountDrawer(store: ReturnType<typeof makeCollabStore>["store"], locale = "en", extraProps: Record<string, unknown> = {}) {
  return mount(CollabHubDrawer, {
    props: { scope, store, thread: makeThread({ id: "t-self", kind: "direct", title: "Me" }), locale, ...extraProps },
    attachTo: document.body,
  });
}

/** CollabHubDrawer renders through a body Teleport, so its DOM lives outside the wrapper tree. */
function byTest(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-test="${id}"]`);
  if (!found) throw new Error(`no element with data-test="${id}"`);
  return found;
}
function allByTest(id: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-test="${id}"]`)];
}
async function click(element: HTMLElement): Promise<void> {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await flushPromises();
}
async function setText(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
}
async function setChecked(element: HTMLInputElement, checked: boolean): Promise<void> {
  element.checked = checked;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
}

const confirmState = useConfirmState();

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  if (confirmState.value) settleConfirm(false);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("CollabHubDrawer collaboration modes", () => {
  it("sends a plain message through plugin.collab.send with the chosen peer", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.send": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Hello Ada");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.send");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({
      instanceId: "i1",
      sourceThreadId: "t-self",
      targetThreadIds: ["t-bot"],
      text: "Hello Ada",
      mode: "message",
    });
    expect(call!.input).not.toHaveProperty("threadId");
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
  });

  // Draft ownership: the reader may keep typing the NEXT message while a
  // send is still in flight (the textarea stays editable). When that
  // earlier send succeeds it must clear only the text it actually sent —
  // never the newer draft that replaced it in the meantime. Unchanged
  // text still clears on success, as before.
  it("keeps a newer draft typed while a message send is in flight", async () => {
    const gate = deferred<{ ok: true }>();
    const { fake, store } = makeCollabStore({
      "plugin.collab.send": () => gate.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first message");
    await click(byTest("collab-hub-send"));
    // Still in flight: the reader starts the next message.
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "second draft");
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.send");
    expect(call!.input).toMatchObject({ text: "first message" });
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("second draft");
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    void wrapper;
  });

  it("keeps a newer draft when a delegate fan-out fully succeeds", async () => {
    const gate = deferred<{ ok: true }>();
    const { store } = makeCollabStore({
      "plugin.collab.delegate": () => gate.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "next task draft");
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("next task draft");
    void wrapper;
  });

  // Whitespace-only edits are still edits: appending a newline/space in
  // flight means the reader has started the next line, so ownership must
  // compare the raw textarea value captured at click time — while the
  // payload itself stays trimmed exactly as before.
  it("keeps a whitespace-only edit typed while a message send is in flight", async () => {
    const gate = deferred<{ ok: true }>();
    const { fake, store } = makeCollabStore({
      "plugin.collab.send": () => gate.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first message");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first message\n  ");
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.send");
    expect(call!.input).toMatchObject({ text: "first message" });
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("first message\n  ");
    void wrapper;
  });

  it("keeps a whitespace-only edit when a delegate fan-out fully succeeds", async () => {
    const gate = deferred<{ ok: true }>();
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": () => gate.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task\n");
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.delegate");
    expect(call!.input).toMatchObject({ task: "first task" });
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("first task\n");
    void wrapper;
  });

  it("sends the trimmed payload and clears when surrounding whitespace is untouched", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.send": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "  hello Ada  \n");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.send");
    expect(call!.input).toMatchObject({ text: "hello Ada" });
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    void wrapper;
  });

  // Mixed fan-out keeps its proven/unconfirmed split and the text for
  // retry; a newer draft typed meanwhile is never cleared by it either,
  // and confirmed peers are not resent when the reader retries proven ids.
  it("preserves the draft through a mixed fan-out failure without resending confirmed peers", async () => {
    const gate = deferred<{ ok: true }>();
    const sent: string[] = [];
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId ?? "";
        sent.push(target);
        if (target === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); });
        return { ok: true };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "ship both");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "edited while sending");
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect(sent.sort()).toEqual(["t-bot", "t-session"]);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("edited while sending");
    expect(byTest("collab-hub-partial").textContent).toContain("Ship the release");
    expect(byTest("collab-hub-partial").textContent).not.toContain("Ada the Bot");
    void fake;
    void wrapper;
  });

  // Target/draft ownership for a late partial result: the reader may
  // edit the NEXT message while a fan-out is still in flight. The late
  // merge always reports the old round honestly, but only auto-narrows
  // to proven-undelivered peers while the reader is still on that
  // round — same effective (trimmed) payload and same recipients. A
  // real text change or an explicit recipient change starts the next
  // message: keep the current text/selection and show the next-message
  // hint instead of “press Send to retry those”. A whitespace-only
  // edit keeps the raw text verbatim yet is still the same round, so
  // the next Send carries the same trimmed payload to proven peers only.
  it("retries only the proven peer when nothing was edited in flight (S1)", async () => {
    const gate = deferred<{ ok: true }>();
    const retry: string[] = [];
    let failSession = true;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId ?? "";
        if (failSession && target === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); });
        retry.push(target);
        return { ok: true };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "ship both");
    await click(byTest("collab-hub-send"));
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("ship both");
    expect(document.querySelector('[data-test="collab-hub-sent-hint"]')).toBeNull();
    failSession = false;
    retry.length = 0;
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(retry).toEqual(["t-session"]);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    void fake;
    void wrapper;
  });

  it("keeps the newer text and selection when it was edited in flight (S2)", async () => {
    const gate = deferred<{ ok: true }>();
    const secondPress: string[] = [];
    let firstRound = true;
    const { store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId ?? "";
        if (!firstRound) secondPress.push(target);
        if (firstRound && target === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); });
        return { ok: true };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "second message for someone else");
    firstRound = false;
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    // The user's in-flight edits survive: both original recipients stay
    // checked, the new text stays, and the hint says this is NOT a retry.
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("second message for someone else");
    expect(byTest("collab-hub-partial").textContent).toContain("Ship the release");
    expect(byTest("collab-hub-sent-hint").textContent).toContain("next message");
    expect(byTest("collab-hub-partial").textContent).not.toContain("press Send again to retry just those");
    // The next press goes to the reader's current selection with the
    // current text — never silently narrowed to the old proven peer.
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(secondPress.sort()).toEqual(["t-bot", "t-session"]);
    void wrapper;
  });

  it("keeps the newer selection when recipients were changed in flight (S3)", async () => {
    const gate = deferred<{ ok: true }>();
    const { store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId ?? "";
        if (target === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); });
        return { ok: true };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    // Next message should go only to Ada: uncheck the session while in flight.
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, false);
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("first task");
    expect(byTest("collab-hub-sent-hint").textContent).toContain("next message");
    void wrapper;
  });

  it("does not clear the selection for an unconfirmed round edited in flight (S2b)", async () => {
    const gate = deferred<{ ok: true }>();
    const { store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId ?? "";
        if (target === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("dispatch failed"), { code: "collab-dispatch-failed" }); });
        return { ok: true };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "next draft");
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    // Unconfirmed peers still never auto-select on their own, but the
    // reader's explicit in-flight selection is not wiped either.
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("next draft");
    expect(byTest("collab-hub-sent-hint").textContent).toContain("next message");
    void wrapper;
  });

  it("keeps a whitespace-only edit on the same round: only the proven peer receives the same payload again", async () => {
    const gate = deferred<{ ok: true }>();
    const secondPress: Array<{ target: string; task: string }> = [];
    let firstRound = true;
    const { store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const { targetThreadId, task } = input as { targetThreadId?: string; task?: string };
        if (!firstRound) secondPress.push({ target: targetThreadId ?? "", task: task ?? "" });
        if (firstRound && targetThreadId === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); });
        return { ok: true };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    // Whitespace-only in-flight edit, recipients untouched: the raw
    // text survives verbatim, but this is still the same round.
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task\n  ");
    firstRound = false;
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    // Narrowed to the proven peer (the confirmed bot is not retried),
    // raw input preserved, and the retry hint — not the next-message hint.
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("first task\n  ");
    expect(document.querySelector('[data-test="collab-hub-sent-hint"]')).toBeNull();
    expect(byTest("collab-hub-partial").textContent).toContain("Ship the release");
    expect(byTest("collab-hub-partial").textContent).toContain("press Send again to retry just those");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    // Second Send: the same trimmed payload goes only to the proven peer;
    // its success then clears the (second round's) unchanged raw text.
    expect(secondPress).toEqual([{ target: "t-session", task: "first task" }]);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    void wrapper;
  });

  it("keeps a whitespace-only edit off the unconfirmed peer too: only the proven peer is retried", async () => {
    const gate = deferred<{ ok: true }>();
    const secondPress: string[] = [];
    let firstRound = true;
    const { store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId ?? "";
        if (!firstRound) secondPress.push(target);
        if (!firstRound) return { ok: true };
        if (target === "t-session") return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); });
        return gate.promise.then(() => { throw Object.assign(new Error("dispatch failed"), { code: "collab-dispatch-failed" }); });
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task");
    await click(byTest("collab-hub-send"));
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "first task\n");
    firstRound = false;
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    // t-bot stayed unconfirmed (never auto-selected), t-session is the
    // proven retry; the whitespace edit did not revive either old peer
    // beyond that, and the raw text is untouched.
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("first task\n");
    expect(byTest("collab-hub-partial").textContent).toContain("Ada the Bot");
    expect(document.querySelector('[data-test="collab-hub-sent-hint"]')).toBeNull();
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(secondPress).toEqual(["t-session"]);
    void wrapper;
  });

  it("clears the text on success when it was not touched while sending", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.send": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "untouched");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    void wrapper;
  });

  it("delegates with autoReturn defaulted on", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Please ship the fix");
    expect((byTest("collab-auto-return") as HTMLInputElement).checked).toBe(true);
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.delegate");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ sourceThreadId: "t-self", targetThreadId: "t-session", task: "Please ship the fix", autoReturn: true });
    expect(call!.input).not.toHaveProperty("text");
    void wrapper;
  });

  it("fans a delegate out to every selected peer", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship it together");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const peerIds = fake.calls.filter((entry) => entry.name === "plugin.collab.delegate")
      .map((entry) => (entry.input as { targetThreadId?: string }).targetThreadId).sort();
    expect(peerIds).toEqual(["t-bot", "t-session"]);
    void wrapper;
  });

  it("refreshes successful peers and reports how many fan-out targets failed", async () => {
    let listCalls = 0;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        if ((input as { targetThreadId?: string }).targetThreadId === "t-session") throw new Error("peer offline");
        return { ok: true };
      },
      "plugin.collab.list": () => {
        listCalls += 1;
        return listCalls === 1 ? { envelopes: [] } : {
          envelopes: [{
            id: "r-ok", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "running", summary: "Delivered",
            correlationId: "c-ok", depth: 0, autoReturn: true, createdAt: "2026-12-04T00:04:00.000Z", updatedAt: "2026-12-04T00:04:00.000Z",
          }],
        };
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate")).toHaveLength(2);
    expect(listCalls).toBeGreaterThanOrEqual(2);
    expect(byTest("collab-record-r-ok").textContent).toContain("Delivered");
    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("1 of 2");
    expect(partial.textContent).toContain("Ship the release");
    expect(document.querySelector('[data-test="collab-hub-notice"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-hub-error"]')).toBeNull();
    void wrapper;
  });

  // A failed Activity row whose envelope never recorded a target turn is
  // the dispatch-catch shape (collab-bus-plugin settles failed before
  // setTargetTurn can write one, including when the turn already started
  // but the bookkeeping write failed): delivery is unproven, so after a
  // reopen the row must say the send result is not confirmed and to check
  // the conversation before resending, not a plain Failed. A failed row
  // WITH a recorded target turn ran and failed downstream, so it keeps
  // the existing Failed status and gets no such hint.
  it("marks a failed record without a target turn as unconfirmed, and keeps Failed when one is recorded", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [
          {
            id: "r-unconfirmed", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-session", targetTitle: "Ship the release", status: "failed",
            summary: "Ship to both", replyText: "setTargetTurn failed",
            correlationId: "c-unc", depth: 0, autoReturn: true,
            createdAt: "2026-12-04T00:04:00.000Z", updatedAt: "2026-12-04T00:04:00.000Z",
          },
          {
            id: "r-handled", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "failed",
            summary: "Ship to both", replyText: "turn exploded",
            targetTurnId: "turn-1",
            correlationId: "c-handled", depth: 0, autoReturn: true,
            createdAt: "2026-12-04T00:03:00.000Z", updatedAt: "2026-12-04T00:03:00.000Z",
          },
        ],
      }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    const unconfirmed = byTest("collab-record-r-unconfirmed");
    expect(unconfirmed.querySelector('[data-test="collab-record-status"]')?.textContent).toContain("not confirmed");
    expect(unconfirmed.querySelector('[data-test="collab-record-unconfirmed-hint"]')?.textContent).toContain("may already have arrived");
    const handled = byTest("collab-record-r-handled");
    expect(handled.querySelector('[data-test="collab-record-status"]')?.textContent).toContain("Failed");
    expect(handled.querySelector('[data-test="collab-record-unconfirmed-hint"]')).toBeNull();

    // Display only: reopening Activity selects nobody and sends nothing.
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" || entry.name === "plugin.collab.send")).toHaveLength(0);
    void wrapper;
  });

  // direction:'all' also renders inbound rows: on those the reader is the
  // recipient and the peer button leads back to the sender, so a resend
  // hint would point the wrong way. The unconfirmed status still shows
  // (it is provable from the envelope), but no hint, and its pill does not
  // borrow the red is-failed class reserved for actual execution failure.
  it("keeps an inbound failed record without a target turn unconfirmed but hint-free and unreddened", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "r-inbound", mode: "delegate", sourceThreadId: "t-session", sourceTitle: "Ship the release",
          targetThreadId: "t-self", targetTitle: "Me", status: "failed",
          summary: "Please ship it", replyText: "setTargetTurn failed",
          correlationId: "c-in", depth: 0, autoReturn: true,
          createdAt: "2026-12-04T00:04:00.000Z", updatedAt: "2026-12-04T00:04:00.000Z",
        }],
      }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    const row = byTest("collab-record-r-inbound");
    const pill = row.querySelector('[data-test="collab-record-status"]');
    expect(pill?.textContent).toContain("not confirmed");
    expect(pill?.classList.contains("is-failed")).toBe(false);
    expect(row.querySelector('[data-test="collab-record-unconfirmed-hint"]')).toBeNull();
    void wrapper;
  });

  it("shows the Chinese unconfirmed wording on a reopened failed record", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "r-unconfirmed", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
          targetThreadId: "t-session", targetTitle: "Ship the release", status: "failed",
          summary: "Ship to both",
          correlationId: "c-unc", depth: 0, autoReturn: true,
          createdAt: "2026-12-04T00:04:00.000Z", updatedAt: "2026-12-04T00:04:00.000Z",
        }],
      }),
    });
    // The drawer reads the global i18n locale; the locale prop only formats times.
    const previousLocale = i18n.global.locale.value;
    i18n.global.locale.value = "zh-CN";
    try {
      const wrapper = mountDrawer(store, "zh-CN");
      await flushPromises();
      await flushPromises();

      const row = byTest("collab-record-r-unconfirmed");
      expect(row.querySelector('[data-test="collab-record-status"]')?.textContent).toContain("发送结果未确认");
      expect(row.querySelector('[data-test="collab-record-unconfirmed-hint"]')?.textContent).toContain("重发前");
      void wrapper;
    } finally {
      i18n.global.locale.value = previousLocale;
    }
  });

  it("names the failed peer, keeps the task text for a retry, and resends only to that peer", async () => {
    let sessionAttempts = 0;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        if ((input as { targetThreadId?: string }).targetThreadId === "t-session") {
          sessionAttempts += 1;
          // A pre-dispatch validation code (not-found: no such thread) proves
          // nothing was delivered, so this peer is safe to auto-retry.
          if (sessionAttempts === 1) throw Object.assign(new Error("thread not found: t-session"), { code: "not-found" });
        }
        return { ok: true };
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    // The failure names the peer that did not receive it, the task text is
    // still there to retry with, and only the failed peer stays selected.
    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("Ship the release");
    expect(partial.textContent).toContain("1 of 2");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Ship to both");
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);

    const botCallsBefore = fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" && (entry.input as { targetThreadId?: string }).targetThreadId === "t-bot").length;
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" && (entry.input as { targetThreadId?: string }).targetThreadId === "t-bot")).toHaveLength(botCallsBefore);
    expect(sessionAttempts).toBe(2);
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    expect(document.querySelector('[data-test="collab-hub-partial"]')).toBeNull();
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    void wrapper;
  });

  it("treats collab-dispatch-failed as unconfirmed: names the peer but never auto-selects it", async () => {
    // createEnvelope wraps ANY error in its try — including setTargetTurn
    // failing after turns.send already delivered — in this one code. The
    // target may already hold the task, so an automatic resend could
    // duplicate the delegation. It must land in the unconfirmed bucket.
    let sessionAttempts = 0;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        if ((input as { targetThreadId?: string }).targetThreadId === "t-session") {
          sessionAttempts += 1;
          if (sessionAttempts === 1) throw Object.assign(new Error("setTargetTurn failed"), { code: "collab-dispatch-failed" });
        }
        return { ok: true };
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("1 of 2");
    expect(partial.textContent).toContain("Couldn't confirm:");
    expect(partial.textContent).toContain("Ship the release");
    expect(partial.textContent).not.toContain("Not delivered:");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Ship to both");
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);

    // The failed bot send is never resent either; the user re-checks the
    // session peer (possibly already delivered) before any resend.
    const botCallsBefore = fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" && (entry.input as { targetThreadId?: string }).targetThreadId === "t-bot").length;
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" && (entry.input as { targetThreadId?: string }).targetThreadId === "t-bot")).toHaveLength(botCallsBefore);
    expect(sessionAttempts).toBe(2);
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    void wrapper;
  });

  it("all-unconfirmed round names both peers, selects nobody, and Send stays disabled until manual re-check", async () => {
    // Both results are ambiguous (one collab-dispatch-failed, one codeless):
    // neither target may stay auto-selected, because pressing Send again
    // would re-delegate to peers that may already hold the task. The round
    // is named, the text kept, and Send is unavailable (canSubmit requires
    // a selection) until the user re-checks a peer by hand.
    let sessionAttempts = 0;
    let botAttempts = 0;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId;
        if (target === "t-session") {
          sessionAttempts += 1;
          if (sessionAttempts === 1) throw new Error("Failed to fetch");
        }
        if (target === "t-bot") {
          botAttempts += 1;
          if (botAttempts === 1) throw Object.assign(new Error("setTargetTurn failed"), { code: "collab-dispatch-failed" });
        }
        return { ok: true };
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate")).toHaveLength(2);
    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("None of the 2 conversations could be confirmed.");
    expect(partial.textContent).toContain("Couldn't confirm:");
    expect(partial.textContent).toContain("Ada the Bot");
    expect(partial.textContent).toContain("Ship the release");
    expect(partial.textContent).not.toContain("Not delivered:");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Ship to both");
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);
    // Send must be unusable while nothing is selected (no auto-resend).
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-test="collab-hub-error"]')).toBeNull();

    // After the user's own re-check of ONE peer, only that peer is resent.
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(false);
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(sessionAttempts).toBe(2);
    expect(botAttempts).toBe(1);
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    void wrapper;
  });

  it("all-failed mixed round pre-selects only the proven-undelivered peer", async () => {
    // Every target failed, but only t-session is proven undelivered
    // (not-found: pre-dispatch). It alone stays selected for retry; the
    // ambiguous bot is named as unconfirmed and left unselected.
    let sessionAttempts = 0;
    let botAttempts = 0;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        const target = (input as { targetThreadId?: string }).targetThreadId;
        if (target === "t-session") {
          sessionAttempts += 1;
          if (sessionAttempts === 1) throw Object.assign(new Error("thread not found: t-session"), { code: "not-found" });
        }
        if (target === "t-bot") {
          botAttempts += 1;
          if (botAttempts === 1) throw Object.assign(new Error("setTargetTurn failed"), { code: "collab-dispatch-failed" });
        }
        return { ok: true };
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate")).toHaveLength(2);
    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("None of the 2 conversations could be confirmed.");
    expect(partial.textContent).toContain("Not delivered:");
    expect(partial.textContent).toContain("Ship the release");
    expect(partial.textContent).toContain("Couldn't confirm:");
    expect(partial.textContent).toContain("Ada the Bot");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Ship to both");
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelector('[data-test="collab-hub-error"]')).toBeNull();

    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(sessionAttempts).toBe(2);
    expect(botAttempts).toBe(1);
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    void wrapper;
  });

  it("names a codeless failure as unconfirmed and does not auto-select it for a resend", async () => {
    let sessionAttempts = 0;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input) => {
        if ((input as { targetThreadId?: string }).targetThreadId === "t-session") {
          sessionAttempts += 1;
          // No server code: the reply was lost, so delivery is unproven and
          // the drawer must not promise a safe automatic retry.
          if (sessionAttempts === 1) throw new Error("Failed to fetch");
        }
        return { ok: true };
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("1 of 2");
    expect(partial.textContent).toContain("Couldn't confirm:");
    expect(partial.textContent).toContain("Ship the release");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Ship to both");
    // Neither peer stays selected: the confirmed bot must not be resent,
    // and the unconfirmed session needs the user's explicit re-check.
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);

    const botCallsBefore = fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" && (entry.input as { targetThreadId?: string }).targetThreadId === "t-bot").length;
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.delegate" && (entry.input as { targetThreadId?: string }).targetThreadId === "t-bot")).toHaveLength(botCallsBefore);
    expect(sessionAttempts).toBe(2);
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    void wrapper;
  });

  it("switches modes with ArrowLeft, ArrowRight, Home and End", async () => {
    const { store } = makeCollabStore();
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    const keydown = (id: string, key: string) => byTest(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const active = () => document.querySelector('[role="tab"][tabindex="0"]')?.getAttribute("data-test");

    expect(active()).toBe("collab-mode-message");
    keydown("collab-mode-message", "ArrowRight");
    await flushPromises();
    expect(active()).toBe("collab-mode-delegate");
    expect(document.activeElement).toBe(byTest("collab-mode-delegate"));
    keydown("collab-mode-delegate", "ArrowLeft");
    await flushPromises();
    expect(active()).toBe("collab-mode-message");
    keydown("collab-mode-message", "End");
    await flushPromises();
    expect(active()).toBe("collab-mode-review");
    keydown("collab-mode-review", "ArrowRight");
    await flushPromises();
    expect(active()).toBe("collab-mode-message");
    keydown("collab-mode-message", "Home");
    await flushPromises();
    expect(active()).toBe("collab-mode-message");
    void wrapper;
  });

  it("hands off with the recent-message count attached", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.handoff": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-handoff"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Continue from here");
    await setText(byTest("collab-attach-count") as HTMLInputElement, "3");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.handoff");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ sourceThreadId: "t-self", targetThreadId: "t-bot", summary: "Continue from here", includeRecentMessages: 3 });
    expect(call!.input).not.toHaveProperty("attachLastMessages");
    void wrapper;
  });

  it("runs the review loop through plugin.collab.reviewLoop", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.reviewLoop": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-review"));
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Review the diff");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.reviewLoop");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ sourceThreadId: "t-self", targetThreadId: "t-session", prompt: "Review the diff" });
    expect(call!.input).not.toHaveProperty("text");
    void wrapper;
  });

  // Symmetric to the double-cancel case below: sending twice must work.
  it("sends two messages in a row, keeping the peer selected and the button enabled", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.send": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "First note");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.send")).toHaveLength(1);
    // The selection survives a successful send; only the text is cleared.
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(true);
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");

    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Second note");
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(false);
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const sends = fake.calls.filter((entry) => entry.name === "plugin.collab.send");
    expect(sends).toHaveLength(2);
    expect(sends[1]!.input).toMatchObject({
      sourceThreadId: "t-self",
      targetThreadIds: ["t-bot"],
      text: "Second note",
    });
    void wrapper;
  });
});

describe("CollabHubDrawer send while the record list refreshes", () => {
  /** The header refresh is the only way the reader pulls new activity while a
   *  send is in flight. A list that finishes first must not swallow the send's
   *  own outcome: no receipt, no unconfirmed-send prompt, no stuck Send. */
  it("keeps the receipt when the refresh finishes before the send response", async () => {
    const refresh = deferred<{ envelopes: unknown[] }>();
    const send = deferred<{ ok: true }>();
    let listCalls = 0;
    const { store } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        return listCalls === 1 ? { envelopes: [] } : refresh.promise;
      },
      "plugin.collab.send": () => send.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Hello Ada");
    await click(byTest("collab-hub-send"));
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(true);

    await click(byTest("collab-hub-refresh"));
    refresh.resolve({ envelopes: [] });
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-notice"]')).toBeNull();

    send.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    // Busy must be over: the button shows its send label again, not "Saving".
    expect(byTest("collab-hub-send").textContent).not.toContain("Saving");
    void wrapper;
  });

  it("keeps the unconfirmed-send prompt when the refresh finishes before the fan-out settles", async () => {
    const refresh = deferred<{ envelopes: unknown[] }>();
    const send = deferred<{ ok: true }>();
    let listCalls = 0;
    const { store } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        return listCalls === 1 ? { envelopes: [] } : refresh.promise;
      },
      "plugin.collab.delegate": () => send.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(true);

    await click(byTest("collab-hub-refresh"));
    refresh.resolve({ envelopes: [] });
    await flushPromises();

    send.reject(Object.assign(new Error("setTargetTurn failed"), { code: "collab-dispatch-failed" }));
    await flushPromises();
    await flushPromises();

    const partial = byTest("collab-hub-partial");
    expect(partial.textContent).toContain("Couldn't confirm:");
    expect(partial.textContent).toContain("Ada the Bot");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Ship to both");
    void wrapper;
  });

  it("keeps the second send busy while the first send's list refresh is still pending", async () => {
    // The regression: "this send is over" and "the list it asked for is back"
    // are two different moments. Clearing busy only when the refresh returns
    // lets the second send's own busy be wiped by the first one's cleanup.
    const refresh = deferred<{ envelopes: unknown[] }>();
    const sends = [deferred<{ ok: true }>(), deferred<{ ok: true }>()];
    let listCalls = 0;
    let sendCalls = 0;
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        return listCalls === 1 ? { envelopes: [] } : refresh.promise;
      },
      "plugin.collab.send": () => sends[sendCalls++]!.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    const text = byTest("collab-hub-text") as HTMLTextAreaElement;
    const sendButton = byTest("collab-hub-send") as HTMLButtonElement;
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(text, "First note");
    await click(sendButton);
    sends[0]!.resolve({ ok: true });
    await flushPromises();
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
    expect(sendButton.textContent).not.toContain("Saving");
    // The list refresh this send asked for is still hanging.
    expect((byTest("collab-hub-refresh") as HTMLButtonElement).disabled).toBe(true);

    await setText(text, "Second note");
    await click(sendButton);
    expect(sendButton.textContent).toContain("Saving");
    expect(sendButton.disabled).toBe(true);

    refresh.resolve({ envelopes: [] });
    await flushPromises();
    await flushPromises();

    // The first send's late list belongs to no send; the second one is still
    // waiting and its button must not invite a third message.
    expect(sendButton.textContent).toContain("Saving");
    expect(sendButton.disabled).toBe(true);
    await click(sendButton);
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.send")).toHaveLength(2);

    sends[1]!.resolve({ ok: true });
    await flushPromises();
    await flushPromises();
    expect(sendButton.textContent).not.toContain("Saving");
    void wrapper;
  });

  it("drops the old outcome when the drawer moves to another conversation mid-send", async () => {
    const send = deferred<{ ok: true }>();
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({ envelopes: [] }),
      "plugin.collab.send": () => send.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Hello Ada");
    await click(byTest("collab-hub-send"));
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(true);

    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t-session" } });
    await flushPromises();
    send.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    // The previous conversation's receipt must never appear on the new one.
    expect(document.querySelector('[data-test="collab-hub-notice"]')).toBeNull();
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Next message");
    expect(byTest("collab-hub-send").textContent).not.toContain("Saving");
    expect((byTest("collab-hub-send") as HTMLButtonElement).disabled).toBe(false);
  });
  it("keeps the verdict receipt and the approve button usable when the refresh finishes first", async () => {
    const refresh = deferred<{ envelopes: unknown[] }>();
    const verdict = deferred<{ ok: true }>();
    let listCalls = 0;
    const { store } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        if (listCalls === 1) return { envelopes: [reviewRequest()] };
        return listCalls === 2 ? refresh.promise : { envelopes: [reviewRequest()] };
      },
      "plugin.collab.reviewLoop": () => verdict.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-approve-rv-1"));
    expect((byTest("collab-record-approve-rv-1") as HTMLButtonElement).disabled).toBe(true);

    await click(byTest("collab-hub-refresh"));
    refresh.resolve({ envelopes: [reviewRequest()] });
    await flushPromises();
    verdict.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect(byTest("collab-hub-notice").textContent).toContain("Verdict sent");
    expect((byTest("collab-record-approve-rv-1") as HTMLButtonElement).disabled).toBe(false);
    void wrapper;
  });

  it("frees the cancel button when the refresh finishes before the cancel lands", async () => {
    const refresh = deferred<{ envelopes: unknown[] }>();
    const cancelCall = deferred<{ ok: true }>();
    let listCalls = 0;
    const { store } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        if (listCalls === 1) return { envelopes: [runningDelegation()] };
        return listCalls === 2 ? refresh.promise : { envelopes: [runningDelegation()] };
      },
      "plugin.collab.cancel": () => cancelCall.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-cancel"));
    expect((byTest("collab-record-cancel") as HTMLButtonElement).disabled).toBe(true);

    await click(byTest("collab-hub-refresh"));
    refresh.resolve({ envelopes: [runningDelegation()] });
    await flushPromises();
    cancelCall.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect((byTest("collab-record-cancel") as HTMLButtonElement).disabled).toBe(false);
    void wrapper;
  });
  it("moves on from an in-flight verdict when the drawer switches conversation", async () => {
    const verdict = deferred<{ ok: true }>();
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => ({ envelopes: [reviewRequest()] }),
      "plugin.collab.reviewLoop": () => verdict.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-approve-rv-1"));
    const callsBefore = fake.calls.filter((entry) => entry.name === "plugin.collab.reviewLoop").length;
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t-session" } });
    await flushPromises();
    verdict.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    // The previous conversation's verdict can no longer report here, and the
    // new conversation's review must not inherit its busy marker.
    expect(document.querySelector('[data-test="collab-hub-notice"]')).toBeNull();
    await click(byTest("collab-record-approve-rv-1"));
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.reviewLoop").length).toBe(callsBefore + 1);
  });

  it("moves on from an in-flight cancel when the drawer switches conversation", async () => {
    const cancelCall = deferred<{ ok: true }>();
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => ({ envelopes: [runningDelegation()] }),
      "plugin.collab.cancel": () => cancelCall.promise,
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-cancel"));
    const callsBefore = fake.calls.filter((entry) => entry.name === "plugin.collab.cancel").length;
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t-session" } });
    await flushPromises();
    cancelCall.resolve({ ok: true });
    await flushPromises();
    await flushPromises();

    expect((byTest("collab-record-cancel") as HTMLButtonElement).disabled).toBe(false);
    await click(byTest("collab-record-cancel"));
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.cancel").length).toBe(callsBefore + 1);
  });
  it("keeps the send error, the rows, and the button when the follow-up list also fails", async () => {
    let listCalls = 0;
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        if (listCalls > 1) throw new Error("list failed: boom");
        return { envelopes: [runningDelegation()] };
      },
      "plugin.collab.send": () => {
        throw new Error("send failed: boom");
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Hello Ada");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    // The failure the reader acted on stays the one on screen, the activity
    // rows are untouched, and no list read is attempted behind their back.
    expect(byTest("collab-hub-error").textContent).toContain("send failed: boom");
    expect(byTest("collab-hub-error").textContent).not.toContain("list failed");
    expect(document.querySelector('[data-test="collab-record-dg-1"]')).not.toBeNull();
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.list")).toHaveLength(1);
    expect(byTest("collab-hub-send").textContent).not.toContain("Saving");
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("Hello Ada");
    void wrapper;
  });

  it("does not probe the list once the send proves the plugin unavailable", async () => {
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => ({ envelopes: [runningDelegation()] }),
      "plugin.collab.send": () => {
        throw new Error("RPC plugin.collab.send is not registered (unknown-rpc)");
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Hello Ada");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(byTest("collab-hub-unavailable")).toBeTruthy();
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.list")).toHaveLength(1);
    void wrapper;
  });

  it("keeps the verdict error and frees the approve button without a list read", async () => {
    let listCalls = 0;
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        if (listCalls > 1) throw new Error("list failed: boom");
        return { envelopes: [reviewRequest()] };
      },
      "plugin.collab.reviewLoop": () => {
        throw new Error("verdict failed: boom");
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-approve-rv-1"));
    await flushPromises();
    await flushPromises();

    expect(byTest("collab-hub-error").textContent).toContain("verdict failed: boom");
    expect(document.querySelector('[data-test="collab-record-rv-1"]')).not.toBeNull();
    expect((byTest("collab-record-approve-rv-1") as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.list")).toHaveLength(1);
    void wrapper;
  });

  it("keeps the cancel error and frees the cancel button without a list read", async () => {
    let listCalls = 0;
    const { store, fake } = makeCollabStore({
      "plugin.collab.list": () => {
        listCalls += 1;
        if (listCalls > 1) throw new Error("list failed: boom");
        return { envelopes: [runningDelegation()] };
      },
      "plugin.collab.cancel": () => {
        throw new Error("cancel failed: boom");
      },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-cancel"));
    await flushPromises();
    await flushPromises();

    expect(byTest("collab-hub-error").textContent).toContain("cancel failed: boom");
    expect(document.querySelector('[data-test="collab-record-dg-1"]')).not.toBeNull();
    expect((byTest("collab-record-cancel") as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((entry) => entry.name === "plugin.collab.list")).toHaveLength(1);
    void wrapper;
  });
});

function reviewRequest() {
  return {
    id: "rv-1",
    mode: "review_request",
    sourceThreadId: "t-bot",
    sourceTitle: "Ada the Bot",
    targetThreadId: "t-self",
    targetTitle: "Me",
    status: "completed",
    summary: "Please review the diff",
    round: 1,
    maxRounds: 3,
    correlationId: "c-rv",
    createdAt: "2026-12-12T00:00:00.000Z",
  };
}

function runningDelegation() {
  return {
    id: "dg-1",
    mode: "delegate",
    sourceThreadId: "t-self",
    sourceTitle: "Me",
    targetThreadId: "t-bot",
    targetTitle: "Ada the Bot",
    status: "running",
    summary: "Ship the fix",
    createdAt: "2026-12-12T00:00:00.000Z",
  };
}

describe("CollabHubDrawer activity stream", () => {
  it("renders direction, mode, status and opens the peer thread", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [
          {
            id: "r1", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "completed",
            summary: "Fix the login bug", replyText: "Done — see PR #42",
            correlationId: "c1", depth: 0, autoReturn: true, createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z",
          },
          {
            id: "r2", mode: "message", sourceThreadId: "t-session", sourceTitle: "Ship the release",
            targetThreadId: "t-self", targetTitle: "Me", status: "running", summary: "Still working",
            correlationId: "c2", depth: 0, autoReturn: false, createdAt: "2026-12-04T00:01:00.000Z", updatedAt: "2026-12-04T00:01:00.000Z",
          },
        ],
      }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    const recordEls = document.querySelectorAll(".collab-record");
    expect(recordEls).toHaveLength(2);
    expect(recordEls[0]!.textContent).toContain("Sent");
    expect(recordEls[0]!.textContent).toContain("Delegate");
    expect(recordEls[0]!.textContent).toContain("Completed");
    expect(allByTest("collab-record-status")[1]!.textContent).toBe("Running");

    await click(allByTest("collab-record-peer")[0]!);
    await flushPromises();
    expect(wrapper.emitted("open")).toEqual([[{ instanceId: "i1", threadId: "t-bot" }]]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("sends a review verdict back to the requesting peer", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "rv-1", mode: "review_request", sourceThreadId: "t-bot", sourceTitle: "Ada the Bot",
          targetThreadId: "t-self", targetTitle: "Me", status: "running", summary: "Please review the release",
          correlationId: "corr-1", depth: 0, autoReturn: false, round: 1, maxRounds: 3,
          createdAt: "2026-12-04T00:05:00.000Z", updatedAt: "2026-12-04T00:05:00.000Z",
        }],
      }),
      "plugin.collab.reviewLoop": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    // One-click approve uses the default approval text and advances the round.
    await click(byTest("collab-record-approve-rv-1"));
    await flushPromises();
    await flushPromises();
    let call = fake.calls.filter((entry) => entry.name === "plugin.collab.reviewLoop").at(-1)!;
    expect(call.input).toEqual({
      instanceId: "i1",
      sourceThreadId: "t-self",
      targetThreadId: "t-bot",
      prompt: "Approved — please proceed.",
      round: 2,
      maxRounds: 3,
      verdict: "approve",
      correlationId: "corr-1",
      parentEnvelopeId: "rv-1",
    });

    // A short note replaces the default text for a change request.
    await setText(byTest("collab-record-note-rv-1") as HTMLInputElement, "Please tighten the rollout note");
    await click(byTest("collab-record-request-changes-rv-1"));
    await flushPromises();
    await flushPromises();
    call = fake.calls.filter((entry) => entry.name === "plugin.collab.reviewLoop").at(-1)!;
    expect(call.input).toMatchObject({
      prompt: "Please tighten the rollout note",
      verdict: "request_changes",
      round: 2,
      parentEnvelopeId: "rv-1",
    });
    void wrapper;
  });

  it("marks a review request at its final round as a closing verdict and submits it at the capped round", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "rv-final", mode: "review_request", sourceThreadId: "t-bot", sourceTitle: "Ada the Bot",
          targetThreadId: "t-self", targetTitle: "Me", status: "completed", summary: "Final check",
          correlationId: "corr-final", depth: 0, autoReturn: false, round: 3, maxRounds: 3,
          createdAt: "2026-12-04T00:06:00.000Z", updatedAt: "2026-12-04T00:06:00.000Z",
        }],
      }),
      "plugin.collab.reviewLoop": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    expect(byTest("collab-review-final").textContent).toContain("Final round");
    await click(byTest("collab-record-approve-rv-final"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.reviewLoop");
    expect(call!.input).toMatchObject({ round: 3, maxRounds: 3, verdict: "approve", parentEnvelopeId: "rv-final" });
    void wrapper;
  });

  it("does not offer verdict buttons on outbound review records", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "rv-out", mode: "review_request", sourceThreadId: "t-self", sourceTitle: "Me",
          targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "running", summary: "Reviewing you",
          correlationId: "corr-out", depth: 0, autoReturn: false, round: 1, maxRounds: 3,
          createdAt: "2026-12-04T00:07:00.000Z", updatedAt: "2026-12-04T00:07:00.000Z",
        }],
      }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    expect(document.querySelector('[data-test="collab-record-approve-rv-out"]')).toBeNull();
    void wrapper;
  });

  it("does not offer verdict buttons on cancelled or already-decided review requests", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [
          {
            id: "rv-cancelled", mode: "review_request", sourceThreadId: "t-bot", sourceTitle: "Ada the Bot",
            targetThreadId: "t-self", targetTitle: "Me", status: "cancelled", summary: "Withdrawn",
            correlationId: "corr-cancelled", depth: 0, autoReturn: false, round: 1, maxRounds: 3,
            createdAt: "2026-12-04T00:08:00.000Z", updatedAt: "2026-12-04T00:08:00.000Z",
          },
          {
            id: "rv-decided", mode: "review_request", sourceThreadId: "t-bot", sourceTitle: "Ada the Bot",
            targetThreadId: "t-self", targetTitle: "Me", status: "completed", summary: "Already reviewed",
            correlationId: "corr-decided", depth: 0, autoReturn: false, round: 1, maxRounds: 3,
            createdAt: "2026-12-04T00:09:00.000Z", updatedAt: "2026-12-04T00:09:00.000Z",
          },
          {
            id: "rv-verdict", mode: "review_verdict", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "completed", summary: "Approved",
            correlationId: "corr-decided", parentEnvelopeId: "rv-decided", depth: 1, autoReturn: false, round: 2, maxRounds: 3, verdict: "approve",
            createdAt: "2026-12-04T00:10:00.000Z", updatedAt: "2026-12-04T00:10:00.000Z",
          },
          {
            id: "rv-open", mode: "review_request", sourceThreadId: "t-bot", sourceTitle: "Ada the Bot",
            targetThreadId: "t-self", targetTitle: "Me", status: "completed", summary: "Still needs a verdict",
            correlationId: "corr-open", depth: 0, autoReturn: false, round: 1, maxRounds: 3,
            createdAt: "2026-12-04T00:11:00.000Z", updatedAt: "2026-12-04T00:11:00.000Z",
          },
        ],
      }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    expect(document.querySelector('[data-test="collab-record-approve-rv-cancelled"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-record-approve-rv-decided"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-record-approve-rv-open"]')).not.toBeNull();
    void wrapper;
  });

  it("cancels a running collaboration", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [{
          id: "r9", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
          targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "running", summary: "Long task",
          correlationId: "c9", depth: 0, autoReturn: true, createdAt: "2026-12-04T00:02:00.000Z", updatedAt: "2026-12-04T00:02:00.000Z",
        }],
      }),
      "plugin.collab.cancel": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-cancel"));
    await flushPromises();
    await flushPromises();

    void wrapper;
    const call = fake.calls.find((entry) => entry.name === "plugin.collab.cancel");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ instanceId: "i1", envelopeId: "r9" });
    expect(call!.input).not.toHaveProperty("threadId");
  });

  it("cancels two running collaborations in a row", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.list": () => ({
        envelopes: [
          {
            id: "r9", mode: "delegate", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-bot", targetTitle: "Ada the Bot", status: "running", summary: "Long task",
            correlationId: "c9", depth: 0, autoReturn: true, createdAt: "2026-12-04T00:02:00.000Z", updatedAt: "2026-12-04T00:02:00.000Z",
          },
          {
            id: "r10", mode: "review_request", sourceThreadId: "t-self", sourceTitle: "Me",
            targetThreadId: "t-session", targetTitle: "Ship the release", status: "running", summary: "Review loop",
            correlationId: "c10", depth: 0, autoReturn: false, createdAt: "2026-12-04T00:03:00.000Z", updatedAt: "2026-12-04T00:03:00.000Z",
          },
        ],
      }),
      "plugin.collab.cancel": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    expect(allByTest("collab-record-cancel")).toHaveLength(2);
    await click(allByTest("collab-record-cancel")[0]!);
    await flushPromises();
    await flushPromises();
    await click(allByTest("collab-record-cancel")[1]!);
    await flushPromises();
    await flushPromises();

    void wrapper;
    const cancels = fake.calls.filter((entry) => entry.name === "plugin.collab.cancel");
    expect(cancels).toHaveLength(2);
    expect(cancels.map((entry) => (entry.input as { envelopeId?: string }).envelopeId)).toEqual(["r9", "r10"]);
  });
});

describe("CollabHubDrawer degradation", () => {
  it("hides the compose form and explains itself when the plugin is missing", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => { throw new Error("unknown rpc plugin.collab.list"); },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    expect(document.querySelector('[data-test="collab-hub-unavailable"]')?.textContent).toContain("not enabled");
    expect(document.querySelector('[data-test="collab-hub-compose"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-hub-error"]')).toBeNull();
    void wrapper;
  });

  it("shows an inline error instead of throwing on a failed send", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.send": () => { throw new Error("peer offline"); },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ping");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(document.querySelector('[data-test="collab-hub-error"]')).not.toBeNull();
    expect(document.querySelector('[data-test="collab-hub-error"]')?.textContent).toContain("peer offline");
    expect(document.querySelector('[data-test="collab-hub-compose"]')).not.toBeNull();
    void wrapper;
  });

  it("closes on Escape without unhandled errors", async () => {
    const { store } = makeCollabStore();
    const wrapper = mountDrawer(store);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});

describe("BotCapabilitiesSection", () => {
  interface FakePack { id: string; name: string; description: string; instructions: string; allowedModes: string[]; mcpToolHints: string[]; builtin: boolean }

  /** Real 17B contract: overview.packs carries bound packs only; the full catalog is plugin.bot_caps.packs. */
  function makeCapsStore(extraHandlers: Record<string, (input: unknown) => unknown> = {}, catalog?: FakePack[]) {
    const allPacks: FakePack[] = catalog ?? [
      { id: "pack-builtin", name: "Research", description: "Deep web research", instructions: "Search thoroughly", allowedModes: [], mcpToolHints: [], builtin: true },
      { id: "pack-custom", name: "Release checker", description: "", instructions: "Check the release", allowedModes: [], mcpToolHints: [], builtin: false },
    ];
    const fake = fakeClient({
      "plugin.bot_caps.packs": () => ({ packs: allPacks }),
      "plugin.bot_caps.overview": () => ({
        packs: allPacks.filter((pack) => pack.id === "pack-builtin"),
        boundPackIds: ["pack-builtin"],
        todos: [
          { id: "todo-1", threadId: "t-self", title: "Write the changelog", status: "open", createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" },
          { id: "todo-2", threadId: "t-self", title: "Publish the release", status: "in_progress", createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" },
        ],
        routines: [{ id: "routine-1", threadId: "t-self", name: "Daily digest", prompt: "Summarise overnight CI", trigger: { type: "cron", expression: "0 9 * * *" }, enabled: true, createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" }],
        schedulerAvailable: true,
        memoryCount: 0,
      }),
      ...extraHandlers,
    });
    const store = createThreadEngine(fake.client);
    return { fake, store, allPacks };
  }

  function mountCaps(store: ReturnType<typeof makeCapsStore>["store"]) {
    return mount(BotCapabilitiesSection, {
      props: { store, scope, locale: "en" },
      attachTo: document.body,
    });
  }

  it("renders packs with their bound state", async () => {
    const { store } = makeCapsStore();
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    const packs = wrapper.findAll('[data-test="bot-capability-pack"]');
    expect(packs).toHaveLength(2);
    expect(packs[0]!.text()).toContain("Research");
    expect(packs[0]!.text()).toContain("Built-in");
    expect(wrapper.get('[data-test="bot-capability-pack-pack-builtin"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="bot-capability-pack-pack-custom"]').attributes("aria-checked")).toBe("false");
  });

  it("binds and unbinds a pack with one toggle each", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.bindPack": () => ({ ok: true }),
      "plugin.bot_caps.unbindPack": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capability-pack-pack-custom"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.bindPack"
      && (call.input as { packId?: string }).packId === "pack-custom")).toBe(true);

    await wrapper.get('[data-test="bot-capability-pack-pack-builtin"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.unbindPack"
      && (call.input as { packId?: string }).packId === "pack-builtin")).toBe(true);
  });

  it("creates a custom pack from the inline form", async () => {
    const catalog: FakePack[] = [
      { id: "pack-builtin", name: "Research", description: "Deep web research", instructions: "Search thoroughly", allowedModes: [], mcpToolHints: [], builtin: true },
    ];
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.createPack": (input: unknown) => {
        const body = input as { name: string; description?: string; instructions: string };
        catalog.push({ id: "pack-new", name: body.name, description: body.description ?? "", instructions: body.instructions, allowedModes: [], mcpToolHints: [], builtin: false });
        return { ok: true };
      },
    }, catalog);
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capabilities-new-pack"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-pack-name"]').setValue("Docs writer");
    await wrapper.get('[data-test="bot-capabilities-pack-description"]').setValue("Keeps docs tidy");
    expect(wrapper.get('[data-test="bot-capabilities-pack-create"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="bot-capabilities-pack-instructions"]').setValue("Always cite sources");
    await wrapper.get('[data-test="bot-capabilities-pack-create"]').trigger("click");
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.bot_caps.createPack");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ name: "Docs writer", description: "Keeps docs tidy", instructions: "Always cite sources" });
    expect(call!.input).not.toHaveProperty("threadId");
    // The new pack comes back through the catalog reload and shows up immediately.
    expect(wrapper.find('[data-test="bot-capability-pack-pack-new"]').exists()).toBe(true);
    expect(wrapper.html()).toContain("Docs writer");
  });

  it("shows unbound catalog packs the overview omits and binds one", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.bindPack": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    // overview.packs only carried pack-builtin; the catalog adds pack-custom.
    expect(wrapper.findAll('[data-test="bot-capability-pack"]')).toHaveLength(2);
    expect(wrapper.get('[data-test="bot-capability-pack-pack-custom"]').attributes("aria-checked")).toBe("false");

    await wrapper.get('[data-test="bot-capability-pack-pack-custom"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.bindPack"
      && (call.input as { packId?: string }).packId === "pack-custom")).toBe(true);
  });

  it("adds a todo and changes its status", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.todos.upsert": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="bot-capability-todo"]').length).toBeGreaterThan(0);

    // Add
    await wrapper.get('[data-test="bot-capabilities-new-todo"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-todo-title"]').setValue("Chase the flaky test");
    await wrapper.get('[data-test="bot-capabilities-todo-add"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.todos.upsert"
      && (call.input as { title?: string }).title === "Chase the flaky test")).toBe(true);

    // Change status via the select
    const select = wrapper.get('[data-test="bot-capability-todo-status-todo-1"]');
    await select.setValue("done");
    await flushPromises();
    await flushPromises();
    const statusCall = [...fake.calls].reverse().find((call) => call.name === "plugin.bot_caps.todos.upsert");
    expect(statusCall!.input).toMatchObject({ id: "todo-1", status: "done" });
  });

  it("deletes a todo after confirmation", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.todos.remove": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="bot-capability-todo"]').length).toBeGreaterThan(0);
    const del = wrapper.findAll('[data-test="bot-capability-todo-delete"]')[0]!;
    await del.trigger("click");
    await flushPromises();
    expect(useConfirmState().value?.title).toBeTruthy();
    settleConfirm(true);
    await flushPromises();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.todos.remove"
      && (call.input as { id?: string }).id === "todo-1")).toBe(true);
  });


  it("shows routines with scheduler state and toggles them", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.routines.upsert": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="bot-capabilities-scheduler-off"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="bot-capability-routine"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="bot-capability-routine-routine-1"]').attributes("aria-checked")).toBe("true");

    await wrapper.get('[data-test="bot-capability-routine-routine-1"]').trigger("click");
    await flushPromises();
    const call = [...fake.calls].reverse().find((entry) => entry.name === "plugin.bot_caps.routines.upsert");
    expect(call!.input).toMatchObject({
      id: "routine-1",
      name: "Daily digest",
      prompt: "Summarise overnight CI",
      trigger: { type: "cron", expression: "0 9 * * *" },
      enabled: false,
    });
    expect(call!.input).not.toHaveProperty("text");
  });

  it("creates a routine with a cron trigger", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.routines.upsert": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capabilities-new-routine"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-routine-name"]').setValue("Nightly audit");
    await wrapper.get('[data-test="bot-capabilities-routine-text"]').setValue("Audit today's changes");
    await wrapper.get('[data-test="bot-capabilities-routine-cron"]').setValue("0 3 * * *");
    await wrapper.get('[data-test="bot-capabilities-routine-create"]').trigger("click");
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.bot_caps.routines.upsert");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({
      name: "Nightly audit",
      prompt: "Audit today's changes",
      trigger: { type: "cron", expression: "0 3 * * *" },
      enabled: true,
    });
    expect(call!.input).not.toHaveProperty("text");
  });

  it("waits for a slow capability write when the Bot settings panel leaves Automations", async () => {
    const write = deferred<{ ok: true }>();
    let resolveWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => { resolveWrite = resolve; });
    const { store } = makeCapsStore({
      "plugin.scheduler.list": () => ({ jobs: [] }),
      "plugin.bot_caps.todos.upsert": () => { resolveWrite(); return write.promise; },
    });
    const bot = makeThread({ id: "t-self", kind: "direct", title: "Ada the Bot", profileId: "pf-1", workspaceId: "w1", settings: {} });
    store.ensurePane(scope);
    store.pane(scope)!.thread = bot;
    const panel = mount(BotEditPanel, {
      props: { scope, store, thread: bot },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();

    await panel.get('[data-test="bot-settings-nav-automations"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(panel.find('[data-test="bot-capabilities"]').exists()).toBe(true);

    const status = panel.get('[data-test="bot-capability-todo-status-todo-1"]');
    void status.setValue("done");
    await writeStarted;
    await flushPromises();

    const leaving = panel.get('[data-test="bot-settings-back"]').trigger("click");
    await Promise.resolve();
    // Still on Automations: canLeave is waiting for the in-flight todo write.
    expect(panel.find('[data-test="bot-settings-nav-automations"]').exists()).toBe(false);
    write.resolve({ ok: true });
    await leaving;
    await flushPromises();
    await flushPromises();
    expect(panel.find('[data-test="bot-settings-nav-automations"]').exists()).toBe(true);
    panel.unmount();
  });

  it("degrades quietly when the bot_caps plugin is missing", async () => {
    const gone = () => { throw new Error("unknown rpc plugin.bot_caps.overview"); };
    const { store } = makeCapsStore({
      "plugin.bot_caps.overview": gone,
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="bot-capabilities-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-capabilities-unavailable"]').text()).toContain("not enabled");
    expect(wrapper.find('[data-test="bot-capabilities-error"]').exists()).toBe(false);
  });
});

describe("ThreadHeader collaboration entry", () => {
  it("offers the collaboration hub in the more menu and emits on open", async () => {
    const { store } = (() => {
      const fake = fakeClient({ "threads.list": () => ({ items: [] }) });
      return { store: createThreadEngine(fake.client) };
    })();
    const thread = makeThread({ id: "t-self", kind: "direct", title: "Me" });
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread,
        adapter: adapterFor("direct"),
        locale: "en",
      },
      attachTo: document.body,
    });
    await flushPromises();

    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();

    const item = document.querySelector<HTMLElement>('[data-test="thread-collab-open"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Collaboration hub");
    await click(item!);
    await flushPromises();
    expect(wrapper.emitted("collab")).toHaveLength(1);
  });

  it("hides the collaboration entry when there is no active thread", async () => {
    const fake = fakeClient({ "threads.list": () => ({ items: [] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: null,
        adapter: adapterFor("direct"),
        locale: "en",
      },
      attachTo: document.body,
    });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-collab-open"]').exists()).toBe(false);
  });
});

// The returned round's receipt must survive closing and reopening the
// drawer within the same mounted pane — read-only, without restoring the
// draft text, the target selection, or any retry affordance. The pane
// holds the snapshot (it outlives the drawer's v-if); the drawer only
// emits the already-classified result and renders the snapshot back.
describe("CollabHubDrawer returned-round receipt across close/reopen", () => {
  function mixedHandlers() {
    return {
      "plugin.collab.delegate": (input: unknown) => {
        const target = (input as { targetThreadId?: string }).targetThreadId;
        if (target === "t-session") throw Object.assign(new Error("thread not found: t-session"), { code: "not-found" });
        if (target === "t-bot") throw Object.assign(new Error("setTargetTurn failed"), { code: "collab-dispatch-failed" });
        return { ok: true };
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    };
  }

  it("emits only the classified ids and total once the round returns", async () => {
    const { store } = makeCollabStore(mixedHandlers());
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();
    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const emitted = wrapper.emitted("receipt") ?? [];
    const last = emitted[emitted.length - 1]?.[0] as Record<string, unknown>;
    expect(last).toEqual({ provenIds: ["t-session"], unconfirmedIds: ["t-bot"], total: 2 });
    expect(Object.keys(last).sort()).toEqual(["provenIds", "total", "unconfirmedIds"]);
    void wrapper;
  });

  it("renders a reopened last receipt read-only: counts and names, no retry hint, no draft or selection", async () => {
    const { fake, store } = makeCollabStore(mixedHandlers());
    const wrapper = mountDrawer(store, "en", {
      lastReceipt: { provenIds: ["t-session"], unconfirmedIds: ["t-bot"], total: 2 },
    });
    await flushPromises();
    await flushPromises();

    const row = byTest("collab-hub-last-receipt");
    expect(row.textContent).toContain("None of the 2");
    expect(row.textContent).toContain("Not delivered:");
    expect(row.textContent).toContain("Ship the release");
    expect(row.textContent).toContain("Couldn't confirm:");
    expect(row.textContent).toContain("Ada the Bot");
    expect(row.textContent).not.toContain("press Send again");
    expect(document.querySelector('[data-test="collab-hub-partial"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-hub-sent-hint"]')).toBeNull();
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);
    expect((byTest("collab-target-t-bot") as HTMLInputElement).checked).toBe(false);
    expect(fake.calls.filter((c) => c.name.startsWith("plugin.collab.") && c.name !== "plugin.collab.list")).toHaveLength(0);
    void wrapper;
  });

  it("clears the stored receipt the moment a new send starts in the same pane", async () => {
    const gate = deferred<{ ok: true }>();
    const { store } = makeCollabStore({
      ...mixedHandlers(),
      "plugin.collab.delegate": () => gate.promise,
    });
    const wrapper = mountDrawer(store, "en", {
      lastReceipt: { provenIds: ["t-session"], unconfirmedIds: [], total: 2 },
    });
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-last-receipt"]')).not.toBeNull();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "second round");
    await click(byTest("collab-hub-send"));
    const emitted = wrapper.emitted("receipt") ?? [];
    expect(emitted[0]?.[0]).toBeNull();
    expect(document.querySelector('[data-test="collab-hub-last-receipt"]')).toBeNull();
    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();
    void wrapper;
  });

  function mountCollabPane(store: ReturnType<typeof makeCollabStore>["store"], paneScope: { instanceId: string; threadId: string }) {
    store.ensurePane(paneScope);
    store.pane(paneScope)!.thread = makeThread({ id: paneScope.threadId, kind: "direct", title: paneScope.threadId });
    return mount(ThreadPane, { props: { scope: paneScope, store, autoLoad: false }, attachTo: document.body });
  }

  async function openDrawerFromPane(paneWrapper: ReturnType<typeof mountCollabPane>): Promise<void> {
    await paneWrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    (document.querySelector('[data-test="thread-collab-open"]') as HTMLElement).click();
    await flushPromises();
    await flushPromises();
  }

  it("keeps the returned receipt readable after close/reopen in the same pane, without resending", async () => {
    const { fake, store } = makeCollabStore(mixedHandlers());
    const pane = mountCollabPane(store, scope);
    await flushPromises();
    await openDrawerFromPane(pane);
    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-partial"]')).not.toBeNull();
    const delegateCalls = fake.calls.filter((c) => c.name === "plugin.collab.delegate").length;
    expect(delegateCalls).toBe(2);

    await click(byTest("collab-hub-close"));
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-drawer"]')).toBeNull();
    await openDrawerFromPane(pane);

    const row = byTest("collab-hub-last-receipt");
    expect(row.textContent).toContain("Not delivered:");
    expect(row.textContent).toContain("Ship the release");
    expect(row.textContent).toContain("Couldn't confirm:");
    expect(row.textContent).toContain("Ada the Bot");
    expect(row.textContent).not.toContain("press Send again");
    expect(document.querySelector('[data-test="collab-hub-partial"]')).toBeNull();
    expect((byTest("collab-hub-text") as HTMLTextAreaElement).value).toBe("");
    expect((byTest("collab-target-t-session") as HTMLInputElement).checked).toBe(false);
    expect(fake.calls.filter((c) => c.name === "plugin.collab.delegate" || c.name === "plugin.collab.send")).toHaveLength(delegateCalls);
    pane.unmount();
  });

  it("does not leak the receipt to another pane or across an account switch", async () => {
    const { store } = makeCollabStore(mixedHandlers());
    const paneA = mountCollabPane(store, scope);
    await flushPromises();
    await openDrawerFromPane(paneA);
    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship to both");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    await click(byTest("collab-hub-close"));
    await flushPromises();

    // Another mounted pane never sees pane A's receipt.
    const paneB = mountCollabPane(store, { instanceId: "i1", threadId: "t-other" });
    await flushPromises();
    await openDrawerFromPane(paneB);
    expect(document.querySelector('[data-test="collab-hub-last-receipt"]')).toBeNull();
    await click(byTest("collab-hub-close"));
    await flushPromises();
    paneB.unmount();

    // Account switch drops pane A's stored receipt. (The store also resets
    // the warm pane's thread on switch; re-seed it as a reload would.)
    store.setRecentNamespace("acct-2");
    await flushPromises();
    store.pane(scope)!.thread = makeThread({ id: scope.threadId, kind: "direct", title: scope.threadId });
    await flushPromises();
    await openDrawerFromPane(paneA);
    expect(document.querySelector('[data-test="collab-hub-last-receipt"]')).toBeNull();
    paneA.unmount();
  });

  // The stored snapshot is the returned round's verdict, frozen at return
  // time — later edits to the *current* retryable state (toggling a failed
  // target off, switching mode) must not rewrite history. Toggling only
  // narrows what a resend would target; it never changes what happened.
  it("keeps the original three-target buckets after toggling a failed target off without sending", async () => {
    const { store } = makeCollabStore(mixedHandlers());
    const pane = mountCollabPane(store, scope);
    await flushPromises();
    await openDrawerFromPane(pane);
    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship it");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();
    expect(byTest("collab-hub-partial").textContent).toContain("None of the 2");

    // Manually toggle a failed target off (no send): the live partial
    // narrows, but the stored history must keep both buckets and total 2
    // (sent count 0), never reclassifying the toggled peer as sent.
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, false);
    await flushPromises();
    const live = document.querySelector('[data-test="collab-hub-partial"]');
    expect(live?.textContent ?? "").not.toContain("Ship the release");

    await click(byTest("collab-hub-close"));
    await flushPromises();
    await openDrawerFromPane(pane);
    const row = byTest("collab-hub-last-receipt");
    expect(row.textContent).toContain("None of the 2");
    expect(row.textContent).toContain("Not delivered:");
    expect(row.textContent).toContain("Ship the release");
    expect(row.textContent).toContain("Couldn't confirm:");
    expect(row.textContent).toContain("Ada the Bot");
    pane.unmount();
  });

  it("keeps the stored receipt after switching mode without sending", async () => {
    const { store } = makeCollabStore(mixedHandlers());
    const pane = mountCollabPane(store, scope);
    await flushPromises();
    await openDrawerFromPane(pane);
    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship it");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    // Mode switch only resets the live retry UI; the returned round's
    // history stays stored for the next reopen — and while still open it
    // belongs to the Activity/records area, never the compose feedback
    // slot the current round's error/notice/receipt live in.
    await click(byTest("collab-mode-handoff"));
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-partial"]')).toBeNull();
    const stillOpen = document.querySelector('[data-test="collab-hub-last-receipt"]');
    expect(stillOpen).not.toBeNull();
    expect(stillOpen!.closest('[data-test="collab-hub-records"]')).not.toBeNull();

    await click(byTest("collab-hub-close"));
    await flushPromises();
    await openDrawerFromPane(pane);
    const row = byTest("collab-hub-last-receipt");
    expect(row.textContent).toContain("None of the 2");
    expect(row.textContent).toContain("Ship the release");
    expect(row.textContent).toContain("Ada the Bot");
    pane.unmount();
  });

  // A round still in flight when the account switches must not re-hang the
  // old account's receipt afterwards: the store resets the warm pane
  // (thread=null) and the drawer's dispose/epoch guards drop the late
  // result. Verification only — no extra defensive layer.
  it("does not re-hang a late round's receipt after an account switch during flight", async () => {
    const gate = deferred<{ ok: true }>();
    let failFirst = true;
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": (input: unknown) => {
        const target = (input as { targetThreadId?: string }).targetThreadId;
        if (target === "t-bot") {
          if (failFirst) { failFirst = false; return gate.promise.then(() => { throw Object.assign(new Error("gone"), { code: "not-found" }); }); }
          return { ok: true };
        }
        return gate.promise;
      },
      "plugin.collab.list": () => ({ envelopes: [] }),
    });
    const pane = mountCollabPane(store, scope);
    await flushPromises();
    await openDrawerFromPane(pane);
    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ship it");
    await click(byTest("collab-hub-send"));

    store.setRecentNamespace("acct-2");
    await flushPromises();
    expect(store.pane(scope)?.thread).toBeNull();

    gate.resolve({ ok: true });
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-last-receipt"]')).toBeNull();
    expect(fake.calls.filter((c) => c.name === "plugin.collab.delegate")).toHaveLength(2);
    pane.unmount();
  });
});
