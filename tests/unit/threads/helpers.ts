import { afterEach } from "bun:test";
import { openThreadServices, type ThreadHooks, type ThreadService, type ThreadServices } from "../../../src/threads";

const open: ThreadServices[] = [];

afterEach(() => {
  for (const services of open.splice(0)) services.threads.close();
});

export function setup(hooks: ThreadHooks = {}) {
  const services = openThreadServices(":memory:", hooks);
  open.push(services);
  const workspace = services.threads.createWorkspace({ id: "ws", name: "workspace", path: "/tmp/workspace" });
  const thread = services.threads.createThread({ kind: "direct", title: "Direct", workspaceId: workspace.id });
  const profile = services.threads.createProfile({
    id: "profile",
    name: "Agent",
    agent: "codex",
    driver: "codex",
    workspaceId: workspace.id,
  });
  const member = services.threads.addMember({ id: "member", threadId: thread.id, profileId: profile.id });
  return { ...services, workspace, thread, profile, member };
}

export function accept(services: ThreadService, threadId: string, memberId: string, requestId: string, text = "hello") {
  return services.accept({
    threadId,
    memberId,
    text,
    scope: "test",
    source: "unit",
    requestId,
  });
}
