import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import TeamMemberDetachDialog from "../../thread/right-sidebar/tabs/TeamMemberDetachDialog.vue";
import { i18n } from "../../i18n";

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(TeamMemberDetachDialog, {
    attachTo: document.body,
    props: { memberName: "Ada", locale: "en", ...props },
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("TeamMemberDetachDialog busy focus containment", () => {
  it("moves focus to the dialog container while busy, guards Tab and restores a control after recovery", async () => {
    const wrapper = mountDialog({ busy: false });
    await nextTick();
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[data-test="team-member-detach-dialog"]');
    const cancel = document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-cancel"]');
    expect(dialog).not.toBeNull();
    expect(cancel).not.toBeNull();
    expect(document.activeElement).toBe(cancel);

    await wrapper.setProps({ busy: true });
    await nextTick();
    expect(cancel?.disabled).toBe(true);
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement).not.toBe(document.body);

    const busyTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.dispatchEvent(busyTab);
    expect(busyTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog);

    const busyEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(busyEscape);
    await flushPromises();
    expect(wrapper.emitted("cancel")).toBeUndefined();
    expect(document.activeElement).toBe(dialog);

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);
    const escapeTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.dispatchEvent(escapeTab);
    expect(escapeTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog);

    outside.focus();
    await wrapper.setProps({ busy: false, error: "Could not remove Ada from the team." });
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(cancel);
    expect(dialog?.contains(document.activeElement)).toBe(true);
    expect(document.querySelector('[data-test="team-member-detach-error"]')?.textContent).toContain("Could not remove Ada");
    wrapper.unmount();
  });

  it("starts on the dialog container when initially busy and pulls Shift+Tab focus back inside", async () => {
    const wrapper = mountDialog({ busy: true });
    await nextTick();
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[data-test="team-member-detach-dialog"]');
    expect(dialog).not.toBeNull();
    expect(document.activeElement).toBe(dialog);

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    await wrapper.setProps({ busy: false });
    await nextTick();
    await nextTick();
    expect(dialog?.contains(document.activeElement)).toBe(true);

    const outsideAgain = document.createElement("button");
    document.body.appendChild(outsideAgain);
    outsideAgain.focus();
    const shiftTab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('[data-test="team-member-detach-stop"]'));
    wrapper.unmount();
  });
});
