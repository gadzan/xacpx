import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MSG, parseRemoteAgentsListResult } from "@ganglion/xacpx-relay-protocol";
import { ControlService } from "../../../src/control/control-service";
import { RemoteHostService } from "../../../src/remote-agent/remote-host-service";

test("A forwards B's exact remote driver identity without filling from A", async () => {
  const stateDir = await mkdtemp(path.join(tmpdir(), "xacpx-remote-driver-"));
  const host = new RemoteHostService({
    stateDir,
    allowedAgents: ["alpha", "beta"],
    agentDrivers: { alpha: "omp", beta: undefined },
  });
  let localListCalls = 0;
  try {
    const response = await host.handleRequest({
      type: MSG.remoteAgentsList,
      payload: { targetInstanceId: "b" },
      sourceInstanceId: "a",
    });
    const directory = parseRemoteAgentsListResult(response);
    expect(directory).toEqual({
      agents: [
        { name: "alpha", driver: "omp" },
        { name: "beta", driver: undefined },
      ],
    });

    const control = new ControlService({
      instanceId: "a",
      agents: {
        list: () => {
          localListCalls += 1;
          return [
            { name: "alpha", driver: "codex" },
            { name: "beta", driver: "codex" },
          ];
        },
      },
      transport: {
        listRemoteAgents: async () => directory!.agents,
      },
    } as never);

    expect(await control.listAgentsForInstance("b")).toStrictEqual([
      { name: "alpha", driver: "omp" },
      { name: "beta", driver: undefined },
    ]);
    expect(localListCalls).toBe(0);
  } finally {
    await host.dispose();
    await rm(stateDir, { recursive: true, force: true });
  }
});
