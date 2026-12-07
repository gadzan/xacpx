import { describe, expect, it } from "vitest";
import { createThreadEngine } from "../thread/store";
import { displayInstanceName, ensureInstanceNames } from "../thread/instance-name";
import { fakeClient, makeRuntimeStatus } from "./thread/helpers";

const UUID = "d47b4c36-14a2-43b4-a611-7eda04a8fdf3";

describe("instance display names", () => {
  it("loads friendly host names and keeps the full id for callers", async () => {
    const fake = fakeClient({}, {
      instances: async () => ({ instances: [{ id: UUID, name: "Gadzan-LEGION", online: true }] }),
    });
    const store = createThreadEngine(fake.client);
    await ensureInstanceNames(store);
    expect(displayInstanceName(store, UUID)).toBe("Gadzan-LEGION");
  });

  it("supports RPC names and falls back to a short UUID", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    Object.assign(store, { instanceNameFor: (instanceId: string) => instanceId });
    store.data.remoteInstances = [makeRuntimeStatus(UUID, { name: "Workstation" })];
    expect(displayInstanceName(store, UUID)).toBe("Workstation");
    expect(displayInstanceName(store, "11111111-2222-3333-4444-555555555555")).toBe("11111111");
  });
});
