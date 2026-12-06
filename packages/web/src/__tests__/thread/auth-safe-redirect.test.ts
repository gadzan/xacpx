import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";

import { router } from "../../router";
import { safeInternalRedirect } from "../../lib/redirect";
import { isSafeLocation } from "../../lib/safe-session";
import LoginView from "../../views/LoginView.vue";

const relayConfig = {
  hostMode: "relay",
  auth: { required: true, mode: "token" },
  capabilities: { webPush: false },
  defaultInstanceId: "local",
};

function response(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

let signedIn = false;

async function mountLoginAt(path: string) {
  await router.push(path);
  await router.isReady();
  const wrapper = mount(LoginView, { global: { plugins: [router] } });
  await flushPromises();
  return wrapper;
}

async function signIn(wrapper: Awaited<ReturnType<typeof mountLoginAt>>) {
  await wrapper.get('[data-test="token-input"]').setValue("secret");
  await wrapper.get('[data-test="login-window"]').trigger("submit");
  await vi.waitFor(() => {
    expect(router.currentRoute.value.name).not.toBe("login");
  }, { timeout: 10_000, interval: 50 });
}

beforeEach(() => {
  signedIn = false;
  setActivePinia(createPinia());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/config") return response(relayConfig);
    if (url === "/api/login") {
      signedIn = true;
      return response({ username: "owner" });
    }
    if (url === "/api/me") return signedIn ? response({ username: "owner" }) : response({ error: "unauthorized" }, 401);
    return response({});
  }));
});

describe("authenticated safe-mode redirect", () => {
  it("returns to /__rescue after login and keeps safe mode on", async () => {
    const wrapper = await mountLoginAt("/__rescue");

    expect(router.currentRoute.value.name).toBe("login");
    expect(router.currentRoute.value.query.redirect).toBe("/__rescue");
    await signIn(wrapper);

    expect(router.currentRoute.value.fullPath).toBe("/__rescue");
    expect(isSafeLocation(router.currentRoute.value.path, router.currentRoute.value.query.safe)).toBe(true);
  }, 15_000);

  it("rejects a protocol-relative redirect and returns to the normal workbench", async () => {
    const wrapper = await mountLoginAt("/login?redirect=//evil.com");
    await signIn(wrapper);

    expect(router.currentRoute.value.fullPath).toBe("/");
    expect(isSafeLocation(router.currentRoute.value.path, router.currentRoute.value.query.safe)).toBe(false);
  }, 15_000);

  it("only accepts same-origin absolute paths", () => {
    expect(safeInternalRedirect("/__rescue")).toBe("/__rescue");
    expect(safeInternalRedirect("/?safe=1")).toBe("/?safe=1");
    expect(safeInternalRedirect("//evil.com")).toBe("/");
    expect(safeInternalRedirect("https://evil.com")).toBe("/");
    expect(safeInternalRedirect("/\\evil.com")).toBe("/");
    expect(safeInternalRedirect("/__rescue\n")).toBe("/");
    expect(safeInternalRedirect("/__rescue\u007f")).toBe("/");
    expect(safeInternalRedirect(undefined)).toBe("/");
  });
});
