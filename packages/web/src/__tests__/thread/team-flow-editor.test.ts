import { describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import TeamFlowEditor from "../../thread/right-sidebar/tabs/TeamFlowEditor.vue";
import TeamFlowCanvas from "../../thread/right-sidebar/tabs/TeamFlowCanvas.vue";
import type { TeamFlowDetail } from "../../thread/team-flow-model";

function makeFlow(overrides: Partial<TeamFlowDetail> = {}): TeamFlowDetail {
  return {
    flowId: "tflow_editor",
    instanceId: "i1",
    name: "Release flow",
    description: "Ship a release",
    executionWorkspaceId: "w1",
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "a", title: "Plan", roleId: "lead", dependsOn: [] },
      { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      { id: "c", title: "Review", roleId: "lead", dependsOn: [] },
    ],
    version: 3,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lastGoalId: null,
    lastBatchSeq: null,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

async function mountEditor(flow: TeamFlowDetail | null = makeFlow(), props: Record<string, unknown> = {}) {
  const wrapper = mount(TeamFlowEditor, {
    props: { flow, ...props },
    attachTo: document.body,
  });
  await settle();
  return wrapper;
}

function card(wrapper: Awaited<ReturnType<typeof mountEditor>>, taskId: string) {
  const found = wrapper.find(`[data-test="team-flow-editor-card"][data-task-id="${taskId}"]`);
  expect(found.exists()).toBe(true);
  return found;
}

function lastDraft(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
  const emitted = wrapper.emitted("update:draft");
  expect(emitted?.length).toBeGreaterThan(0);
  return emitted!.at(-1)![0] as {
    tasks: Array<{ id: string; title: string; roleId: string; dependsOn: string[] }>;
    baseVersion: number | null;
  };
}

describe("TeamFlowEditor", () => {
  it("renders role lanes, edits a title with undo/redo, and never mutates the saved flow", async () => {
    const flow = makeFlow();
    const saved = JSON.stringify(flow);
    const wrapper = await mountEditor(flow);
    expect(wrapper.findAll('[data-test="team-flow-editor-lane"]').map((lane) => lane.attributes("data-role-lane"))).toEqual(["lead", "dev"]);
    expect(card(wrapper, "a").text()).toContain("Plan");
    expect(card(wrapper, "b").text()).toContain("Waits for: Plan");

    await card(wrapper, "a").trigger("click");
    const titleInput = wrapper.find('[data-test="team-flow-editor-title-input"]');
    expect((titleInput.element as HTMLInputElement).value).toBe("Plan");
    await titleInput.setValue("Plan carefully");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Plan carefully");
    expect(lastDraft(wrapper).tasks.find((task) => task.id === "a")!.title).toBe("Plan carefully");
    expect(JSON.stringify(flow)).toBe(saved);
    expect(flow.tasks[0]!.title).toBe("Plan");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    await wrapper.find('[data-test="team-flow-editor-undo"]').trigger("click");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Plan");
    expect(lastDraft(wrapper).tasks.find((task) => task.id === "a")!.title).toBe("Plan");

    await wrapper.find('[data-test="team-flow-editor-redo"]').trigger("click");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Plan carefully");
    expect(JSON.stringify(flow)).toBe(saved);
  });

  it("adds a step into a chosen lane, validates a blank title in place, and supports delete plus undo", async () => {
    const wrapper = await mountEditor();
    const devLane = wrapper.find('[data-role-lane="dev"]');
    await devLane.find('[data-test="team-flow-editor-lane-add"]').trigger("click");
    await settle();
    const form = wrapper.find('[data-test="team-flow-editor-add-form"]');
    expect(form.exists()).toBe(true);
    expect((wrapper.find('[data-test="team-flow-editor-add-role"]').element as HTMLSelectElement).value).toBe("dev");

    await wrapper.find('[data-test="team-flow-editor-add-title"]').setValue("   ");
    await form.trigger("submit");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-add-error"]').text()).toContain("cannot be blank");
    expect(wrapper.findAll('[data-test="team-flow-editor-card"]')).toHaveLength(3);

    await wrapper.find('[data-test="team-flow-editor-add-title"]').setValue("Ship notes");
    await form.trigger("submit");
    await settle();
    expect(wrapper.findAll('[data-test="team-flow-editor-card"]')).toHaveLength(4);
    const added = wrapper.find('[data-test="team-flow-editor-card"][data-task-id="task-1"]');
    expect(added.exists()).toBe(true);
    expect(added.attributes("data-role-id")).toBe("dev");
    expect(added.text()).toContain("Ship notes");
    expect(lastDraft(wrapper).tasks.at(-1)).toEqual({
      id: "task-1",
      title: "Ship notes",
      roleId: "dev",
      dependsOn: [],
    });
    expect(wrapper.find('[data-test="team-flow-editor-detail"]').exists()).toBe(true);

    await wrapper.find('[data-test="team-flow-editor-delete"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="task-1"]').exists()).toBe(false);
    expect(lastDraft(wrapper).tasks.map((task) => task.id)).toEqual(["a", "b", "c"]);

    await wrapper.find('[data-test="team-flow-editor-undo"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="task-1"]').exists()).toBe(true);
  });

  it("moves steps across lanes and reorders within a lane without changing unrelated fields", async () => {
    const wrapper = await mountEditor();
    await card(wrapper, "b").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-role-select"]').setValue("lead");
    await settle();
    expect(card(wrapper, "b").attributes("data-role-id")).toBe("lead");
    const moved = lastDraft(wrapper).tasks;
    expect(moved.map((task) => task.id)).toEqual(["a", "b", "c"]);
    expect(moved.find((task) => task.id === "b")).toEqual({
      id: "b",
      title: "Build",
      roleId: "lead",
      dependsOn: ["a"],
    });
    expect(document.activeElement).toBe(card(wrapper, "b").element);

    await wrapper.find('[data-test="team-flow-editor-undo"]').trigger("click");
    await settle();

    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-move-down"]').trigger("click");
    await settle();
    const lane = wrapper.find('[data-role-lane="lead"]');
    expect(lane.findAll('[data-test="team-flow-editor-card"]').map((entry) => entry.attributes("data-task-id"))).toEqual(["c", "a"]);
    const reordered = lastDraft(wrapper).tasks;
    expect(reordered.map((task) => task.id)).toEqual(["c", "b", "a"]);
    const originalById = new Map(makeFlow().tasks.map((task) => [task.id, task]));
    for (const task of reordered) expect(task).toEqual(originalById.get(task.id));
    expect(document.activeElement).toBe(card(wrapper, "a").element);
  });

  it("edits multiple prerequisites, removes one dependency without deleting a task, and blocks a three-node cycle in place", async () => {
    const flow = makeFlow({
      tasks: [
        { id: "a", title: "A", roleId: "lead", dependsOn: [] },
        { id: "b", title: "B", roleId: "dev", dependsOn: ["a"] },
        { id: "c", title: "C", roleId: "dev", dependsOn: ["b"] },
        { id: "d", title: "D", roleId: "lead", dependsOn: [] },
      ],
    });
    const wrapper = await mountEditor(flow);
    await card(wrapper, "a").trigger("click");

    const depSelect = wrapper.find('[data-test="team-flow-editor-dep-select"]');
    expect((depSelect.element as HTMLSelectElement).querySelector('option[value="c"]')?.textContent).toBe("C");
    expect((depSelect.element as HTMLSelectElement).querySelector('option[value="a"]')).toBeNull();
    await depSelect.setValue("c");
    await wrapper.find('[data-test="team-flow-editor-dep-add"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-detail-error"]').text()).toContain("A → C → B → A");
    expect(card(wrapper, "a").find('[data-test="team-flow-editor-card-error"]').text()).toContain("A → C → B → A");
    const unchanged = wrapper.findComponent(TeamFlowEditor).vm.getDraft?.();
    if (unchanged) expect(unchanged.tasks).toEqual(flow.tasks);

    await card(wrapper, "c").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-dep-select"]').setValue("d");
    await wrapper.find('[data-test="team-flow-editor-dep-add"]').trigger("click");
    await settle();
    expect(card(wrapper, "c").text()).toContain("Waits for: B, D");
    expect(lastDraft(wrapper).tasks.find((task) => task.id === "c")!.dependsOn).toEqual(["b", "d"]);
    expect(wrapper.find('[data-test="team-flow-editor-detail-error"]').exists()).toBe(false);

    const chips = wrapper.findAll('[data-test="team-flow-editor-dep-chip"]');
    expect(chips.map((chip) => chip.attributes("data-dependency-id"))).toEqual(["b", "d"]);
    await wrapper.find('[data-test="team-flow-editor-dep-chip"][data-dependency-id="b"] [data-test="team-flow-editor-dep-remove"]').trigger("click");
    await settle();
    expect(lastDraft(wrapper).tasks.find((task) => task.id === "c")).toEqual({
      id: "c",
      title: "C",
      roleId: "dev",
      dependsOn: ["d"],
    });
    expect(lastDraft(wrapper).tasks).toHaveLength(4);
    expect(card(wrapper, "c").text()).toContain("Waits for: D");
  });

  it("connects from a completion port, rejects self-connection in place, and leaves a live run canvas untouched", async () => {
    const flow = makeFlow();
    const liveTasks = flow.tasks.map((task) => ({ ...task, dependsOn: [...task.dependsOn], status: "running" }));
    const liveSnapshot = JSON.stringify(liveTasks);
    const runView = mount(TeamFlowCanvas, {
      props: { tasks: liveTasks, roles: flow.roles, expandable: false },
      attachTo: document.body,
    });
    const wrapper = await mountEditor(flow);
    const runNodesBefore = runView.findAll('[data-test="team-flow-node"]').map((node) => ({
      id: node.attributes("data-task-id"),
      layer: node.attributes("data-layer"),
      text: node.text(),
    }));
    const runEdgesBefore = runView.findAll('[data-test="team-flow-edge"]').map((edge) => edge.attributes("d"));

    await card(wrapper, "c").find('[data-test="team-flow-editor-connect-port"]').trigger("click");
    await settle();
    expect(card(wrapper, "c").find('[data-test="team-flow-editor-connect-target"]').exists()).toBe(false);
    expect(card(wrapper, "a").find('[data-test="team-flow-editor-connect-target"]').exists()).toBe(true);
    await card(wrapper, "a").find('[data-test="team-flow-editor-connect-target"]').trigger("click");
    await settle();
    expect(lastDraft(wrapper).tasks.find((task) => task.id === "a")!.dependsOn).toEqual(["c"]);
    expect(card(wrapper, "a").text()).toContain("Waits for: Review");

    await card(wrapper, "a").find('[data-test="team-flow-editor-connect-port"]').trigger("click");
    await settle();
    await card(wrapper, "a").trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-detail-error"]').text()).toContain("cannot depend on itself");

    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Renamed live step");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    expect(JSON.stringify(liveTasks)).toBe(liveSnapshot);
    expect(runView.findAll('[data-test="team-flow-node"]').map((node) => ({
      id: node.attributes("data-task-id"),
      layer: node.attributes("data-layer"),
      text: node.text(),
    }))).toEqual(runNodesBefore);
    expect(runView.findAll('[data-test="team-flow-edge"]').map((edge) => edge.attributes("d"))).toEqual(runEdgesBefore);
  });

  it("drags to reorder inside a lane and across lanes, changing only order or roleId", async () => {
    const flow = makeFlow({
      tasks: [
        { id: "a", title: "A", roleId: "lead", dependsOn: [] },
        { id: "b", title: "B", roleId: "lead", dependsOn: [] },
        { id: "c", title: "C", roleId: "lead", dependsOn: [] },
        { id: "d", title: "D", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    const wrapper = await mountEditor(flow);
    const originalById = new Map(flow.tasks.map((task) => [task.id, task]));
    let hit: Element | null = null;
    const previousElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => hit,
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 7 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      return event;
    };
    try {
      const handleA = card(wrapper, "a").find('[data-test="team-flow-editor-drag-handle"]');
      handleA.element.dispatchEvent(pointer("pointerdown", 10, 10));
      hit = card(wrapper, "c").element;
      window.dispatchEvent(pointer("pointermove", 100, 10));
      await settle();
      expect(document.querySelector('[data-test="team-flow-editor-drag-ghost"]')).not.toBeNull();
      expect(wrapper.findAll('[data-test="team-flow-editor-drop-slot"]').length).toBe(1);
      window.dispatchEvent(pointer("pointerup", 100, 10));
      await settle();
      const afterReorder = lastDraft(wrapper).tasks;
      expect(afterReorder.map((task) => task.id)).toEqual(["b", "c", "a", "d"]);
      for (const task of afterReorder) expect(task).toEqual(originalById.get(task.id));

      const handleA2 = card(wrapper, "a").find('[data-test="team-flow-editor-drag-handle"]');
      handleA2.element.dispatchEvent(pointer("pointerdown", 20, 20));
      hit = wrapper.find('[data-role-lane="dev"]').element;
      window.dispatchEvent(pointer("pointermove", 60, 60));
      await settle();
      expect(wrapper.find('[data-role-lane="dev"]').classes()).toContain("is-drop-target");
      window.dispatchEvent(pointer("pointerup", 60, 60));
      await settle();
      const afterRoleMove = lastDraft(wrapper).tasks;
      expect(afterRoleMove.map((task) => task.id)).toEqual(["b", "c", "a", "d"]);
      expect(afterRoleMove.find((task) => task.id === "a")).toEqual({
        ...originalById.get("a"),
        roleId: "dev",
      });
      expect(afterRoleMove.find((task) => task.id === "b")).toEqual(originalById.get("b"));
      expect(afterRoleMove.find((task) => task.id === "d")).toEqual(originalById.get("d"));
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: previousElementFromPoint,
      });
    }
  });

  it("cancels an active drag or connection with Escape without changing the draft", async () => {
    const wrapper = await mountEditor();
    const before = JSON.stringify(wrapper.vm.getDraft());
    let hit: Element | null = null;
    const previousElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => hit,
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 9 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      return event;
    };
    try {
      card(wrapper, "a").find('[data-test="team-flow-editor-drag-handle"]').element.dispatchEvent(pointer("pointerdown", 5, 5));
      hit = card(wrapper, "c").element;
      window.dispatchEvent(pointer("pointermove", 80, 5));
      await settle();
      expect(document.querySelector('[data-test="team-flow-editor-drag-ghost"]')).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await settle();
      expect(document.querySelector('[data-test="team-flow-editor-drag-ghost"]')).toBeNull();
      expect(JSON.stringify(wrapper.vm.getDraft())).toBe(before);

      const port = card(wrapper, "a").find('[data-test="team-flow-editor-connect-port"]');
      await port.trigger("click");
      await settle();
      expect(card(wrapper, "c").find('[data-test="team-flow-editor-connect-target"]').exists()).toBe(true);
      await port.trigger("keydown", { key: "Escape" });
      await settle();
      expect(card(wrapper, "c").find('[data-test="team-flow-editor-connect-target"]').exists()).toBe(false);
      expect(JSON.stringify(wrapper.vm.getDraft())).toBe(before);
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: previousElementFromPoint,
      });
    }
  });

  it("uses the rendered lane axis for before/after drop boundaries when stacked cards are wider than tall", async () => {
    const wrapper = await mountEditor();
    const rect = (top: number) => ({
      left: 0,
      top,
      right: 200,
      bottom: top + 84,
      width: 200,
      height: 84,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(card(wrapper, "a").element, "getBoundingClientRect").mockReturnValue(rect(0));
    vi.spyOn(card(wrapper, "c").element, "getBoundingClientRect").mockReturnValue(rect(96));
    let hit: Element | null = null;
    const previousElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => hit,
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 13 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      return event;
    };
    try {
      hit = card(wrapper, "c").element;
      card(wrapper, "a").find('[data-test="team-flow-editor-drag-handle"]').element.dispatchEvent(pointer("pointerdown", 10, 10));
      window.dispatchEvent(pointer("pointermove", 100, 96 + 84 * 0.8));
      await settle();
      const slot = document.querySelector('[data-test="team-flow-editor-drop-slot"]') as HTMLElement | null;
      expect(slot).not.toBeNull();
      expect(slot!.classList.contains("is-after")).toBe(true);
      expect(slot!.closest('[data-test="team-flow-editor-card"]')?.getAttribute("data-task-id")).toBe("c");
      window.dispatchEvent(pointer("pointerup", 100, 96 + 84 * 0.8));
      await settle();
      const lane = wrapper.find('[data-role-lane="lead"]');
      expect(lane.findAll('[data-test="team-flow-editor-card"]').map((entry) => entry.attributes("data-task-id"))).toEqual(["c", "a"]);
      expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: previousElementFromPoint,
      });
    }
  });

  it("cancels an in-progress pointer connection drag with Escape without committing a dependency", async () => {
    const wrapper = await mountEditor();
    let hit: Element | null = null;
    const previousElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => hit,
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 15 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      return event;
    };
    try {
      card(wrapper, "c").find('[data-test="team-flow-editor-connect-port"]').element.dispatchEvent(pointer("pointerdown", 10, 10));
      hit = card(wrapper, "b").element;
      window.dispatchEvent(pointer("pointermove", 200, 120));
      await settle();
      expect(document.querySelector(".flow-editor-connect-preview")).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await settle();
      expect(document.querySelector(".flow-editor-connect-preview")).toBeNull();
      window.dispatchEvent(pointer("pointerup", 200, 120));
      await settle();
      const draft = wrapper.vm.getDraft() as { tasks: Array<{ id: string; dependsOn: string[] }> };
      expect(draft.tasks.find((task) => task.id === "b")?.dependsOn).toEqual(["a"]);
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: previousElementFromPoint,
      });
    }
  });

  it("emits expectedVersion save input, preserves the draft on conflict, and reloads only on request", async () => {
    const flow = makeFlow({ version: 4 });
    const wrapper = await mountEditor(flow);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Plan v2");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    await wrapper.find('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    const saved = wrapper.emitted("save")?.[0]?.[0] as Record<string, unknown>;
    expect(saved).toMatchObject({
      flowId: "tflow_editor",
      name: "Release flow",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 4,
    });
    expect(saved).not.toHaveProperty("instanceId");
    expect(saved.tasks).toEqual(lastDraft(wrapper).tasks);
    expect(saved.roles).toEqual(flow.roles);

    await wrapper.setProps({ saving: true });
    expect(wrapper.find('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
    await wrapper.setProps({ saving: false, versionConflict: { serverVersion: 5 } });
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').text()).toContain("5");
    expect(card(wrapper, "a").text()).toContain("Plan v2");
    await wrapper.find('[data-test="team-flow-editor-reload"]').trigger("click");
    expect(wrapper.emitted("reload")).toHaveLength(1);
    expect(card(wrapper, "a").text()).toContain("Plan v2");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    const serverFlow = makeFlow({
      version: 5,
      updatedAt: "2026-12-04T01:00:00.000Z",
      tasks: [
        { id: "a", title: "Server title", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    await wrapper.setProps({ flow: serverFlow, versionConflict: null });
    // Dirty same-flow prop refresh keeps the local draft until the host
    // completes the requested reload with the fetched saved flow.
    await settle();
    expect(card(wrapper, "a").text()).toContain("Plan v2");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    (wrapper.vm as unknown as { reloadSavedFlow: (flow: TeamFlowDetail) => void }).reloadSavedFlow(serverFlow);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Server title");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
  });

  it("keeps the insertion boundary when the drop marker appears under the pointer and drops at the target position", async () => {
    const flow = makeFlow({
      roles: [{ key: "lead", title: "Lead", responsibility: "Plan and review" }],
      tasks: [
        { id: "a", title: "A", roleId: "lead", dependsOn: [] },
        { id: "b", title: "B", roleId: "lead", dependsOn: [] },
        { id: "c", title: "C", roleId: "lead", dependsOn: [] },
      ],
    });
    const wrapper = await mountEditor(flow);
    const cardC = card(wrapper, "c");
    vi.spyOn(cardC.element, "getBoundingClientRect").mockReturnValue({
      left: 200,
      top: 0,
      right: 380,
      bottom: 100,
      width: 180,
      height: 100,
      x: 200,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    let hit: Element | null = null;
    const previousElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => {
        const slot = document.querySelector('[data-test="team-flow-editor-drop-slot"]') as HTMLElement | null;
        // Simulate browser hit-testing: only a marker that opted out of pointer
        // events lets the pointer fall through to the card underneath it.
        if (slot && slot.style.pointerEvents !== "none") return slot;
        return hit;
      },
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 11 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      return event;
    };
    try {
      hit = cardC.element;
      card(wrapper, "a").find('[data-test="team-flow-editor-drag-handle"]').element.dispatchEvent(pointer("pointerdown", 10, 10));
      window.dispatchEvent(pointer("pointermove", 240, 50));
      await settle();
      const slot = document.querySelector('[data-test="team-flow-editor-drop-slot"]') as HTMLElement | null;
      expect(slot).not.toBeNull();
      expect(slot!.style.pointerEvents).toBe("none");
      // The marker is an absolutely positioned overlay inside the target card,
      // not a flex item, so it neither hit-tests nor shifts the cards.
      expect(slot!.closest('[data-test="team-flow-editor-card"]')?.getAttribute("data-task-id")).toBe("c");

      // The pointer moves again while the insertion marker is now under it.
      window.dispatchEvent(pointer("pointermove", 250, 50));
      await settle();
      const slotAfterMove = document.querySelector('[data-test="team-flow-editor-drop-slot"]') as HTMLElement | null;
      expect(slotAfterMove).not.toBeNull();
      expect(slotAfterMove!.closest('[data-test="team-flow-editor-card"]')?.getAttribute("data-task-id")).toBe("c");
      const taskIdsInDom = [...wrapper.find('[data-role-lane="lead"] .flow-editor-lane-tasks').element.children]
        .map((child) => (child as HTMLElement).dataset.taskId);
      expect(taskIdsInDom).toEqual(["a", "b", "c"]);

      window.dispatchEvent(pointer("pointerup", 250, 50));
      await settle();
      const lane = wrapper.find('[data-role-lane="lead"]');
      expect(lane.findAll('[data-test="team-flow-editor-card"]').map((entry) => entry.attributes("data-task-id"))).toEqual(["b", "a", "c"]);
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: previousElementFromPoint,
      });
    }
  });

  it("adopts the latest observed saved version when undo returns a dirty draft to its old baseline", async () => {
    const flowV3 = makeFlow({ version: 3 });
    const wrapper = await mountEditor(flowV3);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local edit");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    const serverV4 = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T02:00:00.000Z",
      tasks: [
        { id: "a", title: "Server v4", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    await wrapper.setProps({ flow: serverV4 });
    await settle();
    expect(card(wrapper, "a").text()).toContain("Local edit");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    await wrapper.find('[data-test="team-flow-editor-undo"]').trigger("click");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Server v4");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);

    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("After v4");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    await wrapper.find('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    const savePayload = wrapper.emitted("save")?.at(-1)?.[0] as { expectedVersion: number } | undefined;
    expect(savePayload?.expectedVersion).toBe(4);
  });

  it("adopts the latest observed saved version when a manual edit restores the old baseline content", async () => {
    const flowV3 = makeFlow({ version: 3 });
    const wrapper = await mountEditor(flowV3);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local edit");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    const serverV4 = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T02:00:00.000Z",
      tasks: [
        { id: "a", title: "Server v4", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    await wrapper.setProps({ flow: serverV4 });
    await settle();
    expect(card(wrapper, "a").text()).toContain("Local edit");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Plan");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Server v4");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);

    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("After v4");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    await wrapper.find('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    const savePayload = wrapper.emitted("save")?.at(-1)?.[0] as { expectedVersion: number } | undefined;
    expect(savePayload?.expectedVersion).toBe(4);
  });

  it("ignores a late older same-identity snapshot while clean and while dirty", async () => {
    const flowV4 = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T02:00:00.000Z",
      tasks: [
        { id: "a", title: "Server v4", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    const staleV3 = makeFlow({
      version: 3,
      updatedAt: "2026-12-04T01:00:00.000Z",
      tasks: [
        { id: "a", title: "Stale v3", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });

    const cleanWrapper = await mountEditor(flowV4);
    await cleanWrapper.setProps({ flow: staleV3 });
    await settle();
    expect(card(cleanWrapper, "a").text()).toContain("Server v4");
    expect(cleanWrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((cleanWrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);

    const dirtyWrapper = await mountEditor(flowV4);
    await card(dirtyWrapper, "a").trigger("click");
    await dirtyWrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local on v4");
    await dirtyWrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    await dirtyWrapper.setProps({ flow: staleV3 });
    await settle();
    expect(card(dirtyWrapper, "a").text()).toContain("Local on v4");
    expect(dirtyWrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((dirtyWrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);

    (dirtyWrapper.vm as unknown as { reloadSavedFlow: () => void }).reloadSavedFlow();
    await settle();
    expect(card(dirtyWrapper, "a").text()).toContain("Local on v4");
    expect(dirtyWrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((dirtyWrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);
  });

  it("rejects stale same-identity and wrong-identity explicit reloadSavedFlow calls", async () => {
    const flowA = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T02:00:00.000Z",
      tasks: [
        { id: "a", title: "A v4", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    const staleA = makeFlow({
      version: 3,
      updatedAt: "2026-12-04T01:00:00.000Z",
      tasks: [
        { id: "a", title: "A stale v3", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    const flowB = makeFlow({
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      version: 2,
      updatedAt: "2026-12-04T05:00:00.000Z",
      tasks: [{ id: "x", title: "Other task", roleId: "dev", dependsOn: [] }],
    });
    const wrapper = await mountEditor(flowA);
    const reload = (wrapper.vm as unknown as { reloadSavedFlow: (flow: TeamFlowDetail) => void }).reloadSavedFlow.bind(wrapper.vm);

    reload(staleA);
    await settle();
    expect(card(wrapper, "a").text()).toContain("A v4");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);

    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local A");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    reload(flowB);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Local A");
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="x"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_editor",
      baseVersion: 4,
    });

    reload(staleA);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Local A");
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="x"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_editor",
      baseVersion: 4,
    });
  });

  it("preserves a dirty draft on same-flow background updates and only replaces it on explicit save success or confirmed reload", async () => {
    const flow = makeFlow({ version: 3 });
    const wrapper = await mountEditor(flow);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local edit");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    const serverV4 = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T02:00:00.000Z",
      tasks: [
        { id: "a", title: "Server v4", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    await wrapper.setProps({ flow: serverV4 });
    await settle();
    expect(card(wrapper, "a").text()).toContain("Local edit");
    expect(card(wrapper, "a").text()).not.toContain("Server v4");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(3);

    await wrapper.find('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    const savePayload = wrapper.emitted("save")!.at(-1)![0] as { expectedVersion: number; tasks: Array<{ id: string; title: string }> };
    expect(savePayload.expectedVersion).toBe(3);
    expect(savePayload.tasks.find((task) => task.id === "a")!.title).toBe("Local edit");

    // Reload click only asks the host to fetch the same identity's latest saved
    // flow; until the host confirms with reloadSavedFlow(fetched), the draft stays.
    await wrapper.setProps({ versionConflict: { serverVersion: 4 } });
    await wrapper.find('[data-test="team-flow-editor-reload"]').trigger("click");
    await settle();
    expect(wrapper.emitted("reload")).toHaveLength(1);
    expect(card(wrapper, "a").text()).toContain("Local edit");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(3);
    (wrapper.vm as unknown as { reloadSavedFlow: (flow: TeamFlowDetail) => void }).reloadSavedFlow(serverV4);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Server v4");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(4);

    // Explicit save success replaces the baseline even if the host passes the saved flow directly.
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local v5");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    const savedV5 = makeFlow({
      version: 5,
      updatedAt: "2026-12-04T03:00:00.000Z",
      tasks: [
        { id: "a", title: "Saved v5", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    (wrapper.vm as unknown as { applySavedFlow: (flow: TeamFlowDetail) => void }).applySavedFlow(savedV5);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Saved v5");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(5);
    expect(wrapper.find('[data-test="team-flow-editor-undo"]').attributes("disabled")).toBeDefined();

    // A clean draft still follows a background refresh automatically.
    const serverV6 = makeFlow({
      version: 6,
      updatedAt: "2026-12-04T04:00:00.000Z",
      tasks: [
        { id: "a", title: "Server v6", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    await wrapper.setProps({ flow: serverV6 });
    await settle();
    expect(card(wrapper, "a").text()).toContain("Server v6");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(6);
  });

  it("keeps a dirty draft whose content matches a newer server version dirty with its old expectedVersion", async () => {
    const flow = makeFlow({ version: 3 });
    const wrapper = await mountEditor(flow);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Same content");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    const serverV4 = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T02:00:00.000Z",
      tasks: [
        { id: "a", title: "Same content", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
        { id: "c", title: "Review", roleId: "lead", dependsOn: [] },
      ],
    });
    await wrapper.setProps({ flow: serverV4 });
    await settle();
    expect(card(wrapper, "a").text()).toContain("Same content");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { baseVersion: number | null }).baseVersion).toBe(3);
    expect(wrapper.find('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeUndefined();

    await wrapper.find('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    const payload = wrapper.emitted("save")?.at(-1)?.[0] as { expectedVersion: number } | undefined;
    expect(payload?.expectedVersion).toBe(3);
  });

  it("does not let a reload request drop the draft, switch a blocked flow, or roll back to an older saved copy", async () => {
    const flowA = makeFlow({ version: 3 });
    const flowB = makeFlow({
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      version: 2,
      updatedAt: "2026-12-04T05:00:00.000Z",
      tasks: [{ id: "x", title: "Other task", roleId: "dev", dependsOn: [] }],
    });
    const wrapper = await mountEditor(flowA);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local A");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    await wrapper.setProps({ flow: flowB });
    await settle();
    expect(wrapper.emitted("switch-blocked")).toBeTruthy();
    await wrapper.setProps({ versionConflict: { serverVersion: 4 } });
    await wrapper.find('[data-test="team-flow-editor-reload"]').trigger("click");
    await settle();

    expect(wrapper.emitted("reload")).toHaveLength(1);
    expect(wrapper.emitted("reload")?.[0]?.[0]).toEqual({ flowId: "tflow_editor" });
    expect(card(wrapper, "a").text()).toContain("Local A");
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="x"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_editor",
      baseVersion: 3,
    });
    // Even a no-argument reload cannot switch to the blocked target flow.
    (wrapper.vm as unknown as { reloadSavedFlow: () => void }).reloadSavedFlow();
    await settle();
    expect(card(wrapper, "a").text()).toContain("Local A");
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="x"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    const fetchedA = makeFlow({
      version: 4,
      updatedAt: "2026-12-04T06:00:00.000Z",
      tasks: [
        { id: "a", title: "Server A v4", roleId: "lead", dependsOn: [] },
        { id: "b", title: "Build", roleId: "dev", dependsOn: ["a"] },
      ],
    });
    (wrapper.vm as unknown as { reloadSavedFlow: (flow: TeamFlowDetail) => void }).reloadSavedFlow(fetchedA);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Server A v4");
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="x"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_editor",
      baseVersion: 4,
    });
  });

  it("blocks repeated Save during a conflict and disables Reload while saving", async () => {
    const wrapper = await mountEditor();
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Conflict edit");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    await wrapper.setProps({ versionConflict: { serverVersion: 4 } });
    expect(wrapper.find('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
    await wrapper.find('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    expect(wrapper.emitted("save")).toBeUndefined();
    expect(card(wrapper, "a").text()).toContain("Conflict edit");

    await wrapper.setProps({ saving: true });
    const reload = wrapper.find('[data-test="team-flow-editor-reload"]');
    expect(reload.attributes("disabled")).toBeDefined();
    await reload.trigger("click");
    await settle();
    expect(wrapper.emitted("reload")).toBeUndefined();
    expect(card(wrapper, "a").text()).toContain("Conflict edit");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
  });

  it("blocks a dirty flow switch until the host switches explicitly or supplies a restored draft for the target flow", async () => {
    const flowA = makeFlow();
    const flowB = makeFlow({
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      version: 2,
      updatedAt: "2026-12-04T05:00:00.000Z",
      tasks: [{ id: "x", title: "Other task", roleId: "dev", dependsOn: [] }],
    });
    const wrapper = await mountEditor(flowA);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local edit");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    await wrapper.setProps({ flow: flowB });
    await settle();
    const blocked = wrapper.emitted("switch-blocked")?.at(-1)?.[0] as {
      fromFlowId: string | null;
      toFlowId: string | null;
      draft: { tasks: Array<{ id: string; title: string }> };
    };
    expect(blocked?.fromFlowId).toBe("tflow_editor");
    expect(blocked?.toFlowId).toBe("tflow_other");
    expect(blocked?.draft.tasks.find((task) => task.id === "a")?.title).toBe("Local edit");
    expect(card(wrapper, "a").text()).toContain("Local edit");
    expect(wrapper.find('[data-test="team-flow-editor-card"][data-task-id="x"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    (wrapper.vm as unknown as { switchFlow: () => void }).switchFlow();
    await settle();
    expect(card(wrapper, "x").text()).toContain("Other task");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_other",
      baseVersion: 2,
    });
  });

  it("restores a host-held draft from restoredDraft when switching to another flow identity", async () => {
    const flowA = makeFlow();
    const flowB = makeFlow({
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      version: 2,
      updatedAt: "2026-12-04T05:00:00.000Z",
      tasks: [{ id: "x", title: "Other task", roleId: "dev", dependsOn: [] }],
    });
    const restoredB = {
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      executionWorkspaceId: flowB.executionWorkspaceId,
      roles: flowB.roles,
      tasks: [{ id: "x", title: "Restored edit", roleId: "dev", dependsOn: [] }],
      baseVersion: 2,
    };
    const wrapper = await mountEditor(flowA);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Local edit A");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    await wrapper.setProps({ flow: flowB, restoredDraft: restoredB });
    await settle();
    expect(wrapper.emitted("switch-blocked")).toBeUndefined();
    expect(card(wrapper, "x").text()).toContain("Restored edit");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_other",
      baseVersion: 2,
    });
  });

  it("restores an initial host-held draft and treats restoredDraft=null as an explicit clean switch", async () => {
    const flowA = makeFlow();
    const flowB = makeFlow({
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      version: 2,
      updatedAt: "2026-12-04T05:00:00.000Z",
      tasks: [{ id: "x", title: "Other task", roleId: "dev", dependsOn: [] }],
    });
    const restoredB = {
      flowId: "tflow_other",
      name: "Other flow",
      description: "Another saved flow",
      executionWorkspaceId: flowB.executionWorkspaceId,
      roles: flowB.roles,
      tasks: [{ id: "x", title: "Restored initial edit", roleId: "dev", dependsOn: [] }],
      baseVersion: 2,
    };
    const restoredWrapper = await mountEditor(flowB, { restoredDraft: restoredB });
    expect(card(restoredWrapper, "x").text()).toContain("Restored initial edit");
    expect(restoredWrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect((restoredWrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_other",
      baseVersion: 2,
    });

    const identicalRestored = {
      ...restoredB,
      tasks: [{ id: "x", title: "Other task", roleId: "dev", dependsOn: [] }],
      baseVersion: 1,
    };
    const cleanRestoredWrapper = await mountEditor(flowB, { restoredDraft: identicalRestored });
    expect(cleanRestoredWrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect(cleanRestoredWrapper.find('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
    expect((cleanRestoredWrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_other",
      baseVersion: 2,
    });

    const wrapper = await mountEditor(flowA);
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Dirty A");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    await wrapper.setProps({ flow: flowB, restoredDraft: null });
    await settle();
    expect(wrapper.emitted("switch-blocked")).toBeUndefined();
    expect(card(wrapper, "x").text()).toContain("Other task");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect((wrapper.vm.getDraft() as { flowId: string | null; baseVersion: number | null })).toMatchObject({
      flowId: "tflow_other",
      baseVersion: 2,
    });
  });

  it("does not let keyboard undo or redo bypass disabled controls while saving", async () => {
    const wrapper = await mountEditor();
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Edited title");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();
    const root = wrapper.find(".team-flow-editor").element;
    const keydown = (key: string, shiftKey = false) => {
      const event = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      root.dispatchEvent(event);
    };

    await wrapper.setProps({ saving: true });
    keydown("z");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Edited title");
    expect((wrapper.vm.getDraft() as { tasks: Array<{ id: string; title: string }> }).tasks[0]!.title).toBe("Edited title");
    expect(wrapper.find('[data-test="team-flow-editor-undo"]').attributes("disabled")).toBeDefined();

    await wrapper.setProps({ saving: false });
    await wrapper.find('[data-test="team-flow-editor-undo"]').trigger("click");
    await settle();
    expect(card(wrapper, "a").text()).toContain("Plan");
    expect(wrapper.find('[data-test="team-flow-editor-redo"]').attributes("disabled")).toBeUndefined();

    await wrapper.setProps({ saving: true });
    keydown("z", true);
    await settle();
    expect(card(wrapper, "a").text()).toContain("Plan");
    expect((wrapper.vm.getDraft() as { tasks: Array<{ id: string; title: string }> }).tasks[0]!.title).toBe("Plan");
  });

  it("renders dependency edge paths from the rendered card geometry", async () => {
    const wrapper = await mountEditor();
    wrapper.findAll('[data-test="team-flow-editor-card"]').forEach((entry, index) => {
      vi.spyOn(entry.element, "getBoundingClientRect").mockReturnValue({
        left: 10 + index * 200,
        top: 10,
        right: 190 + index * 200,
        bottom: 110,
        width: 180,
        height: 100,
        x: 10 + index * 200,
        y: 10,
        toJSON: () => ({}),
      } as DOMRect);
    });
    vi.spyOn(wrapper.find(".flow-editor-board").element, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 800,
      bottom: 400,
      width: 800,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    await wrapper.vm.resetDraft?.();
    await settle();
    const edges = wrapper.findAll('[data-test="team-flow-editor-edge"]');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.attributes("data-from")).toBe("a");
    expect(edges[0]!.attributes("data-to")).toBe("b");
    expect(edges[0]!.attributes("d")).toMatch(/^M .* C .*$/);
  });

  it("locks editing and labels explicit reload pending while the host fetches", async () => {
    const wrapper = await mountEditor(makeFlow(), { versionConflict: { serverVersion: 4 } });
    await card(wrapper, "a").trigger("click");
    await wrapper.find('[data-test="team-flow-editor-title-input"]').setValue("Pending edit");
    await wrapper.find('[data-test="team-flow-editor-title-save"]').trigger("click");
    await settle();

    await wrapper.setProps({ reloading: true });
    await settle();
    const reload = wrapper.find('[data-test="team-flow-editor-reload"]');
    expect(reload.attributes("disabled")).toBeDefined();
    expect(reload.text()).toContain("Reloading");
    expect(reload.attributes("aria-busy")).toBe("true");
    expect(wrapper.find(".team-flow-editor").attributes("aria-busy")).toBe("true");
    expect(wrapper.find('[data-test="team-flow-editor-title-input"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="team-flow-editor-add-open"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="team-flow-editor-discard"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
    await reload.trigger("click");
    await settle();
    expect(wrapper.emitted("reload")).toBeUndefined();

    await wrapper.setProps({ reloading: false });
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-reload"]').attributes("disabled")).toBeUndefined();
    expect(wrapper.find('[data-test="team-flow-editor-reload"]').text()).toContain("Reload saved flow");
    expect(wrapper.find('[data-test="team-flow-editor-title-input"]').attributes("disabled")).toBeUndefined();
  });
});
