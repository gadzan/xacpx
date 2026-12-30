import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { BUILD_STAGES, BuildStepError, runCommand } from "../../../scripts/build-packages.mjs";

const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
  scripts: Record<string, string>;
};
const webPkg = JSON.parse(readFileSync(new URL("../../../packages/web/package.json", import.meta.url), "utf8")) as {
  scripts: Record<string, string>;
};

type BuildCommand = { label?: string; name?: string; argv: string[] };
type BuildTarget = { name: string; script: string; dependsOn: string[]; commands: BuildCommand[] };
type BuildStage = { id: number; name: string; setup?: BuildCommand[]; targets: BuildTarget[] };

const stages = BUILD_STAGES as unknown as BuildStage[];
const targets = stages.flatMap((stage) => stage.targets);
const targetByName = new Map(targets.map((target) => [target.name, target]));
const stageOf = new Map<string, number>();
for (const stage of stages) {
  for (const target of stage.targets) stageOf.set(target.name, stage.id);
}

function commandLine(command: BuildCommand): string {
  return command.argv.join(" ");
}

function nodeEvalCode(scriptName: string): string {
  const script = pkg.scripts[scriptName];
  expect(script).toBeDefined();
  const match = /^node -e "(.*)"$/.exec(script!);
  expect(match).not.toBeNull();
  return match![1]!;
}

function cleanCommand(scriptName: string): BuildCommand {
  return { label: scriptName, argv: ["node", "-e", nodeEvalCode(scriptName)] };
}

test("build:packages uses the DAG runner while every independent build script stays available", () => {
  expect(pkg.scripts["build:packages"]).toBe("node ./scripts/build-packages.mjs");
  for (const script of [
    "build",
    "build:plugin-api",
    "build:relay-protocol",
    "build:channel-yuanbao",
    "build:channel-feishu",
    "build:channel-discord",
    "build:channel-weixin",
    "build:control-bridge",
    "build:web",
    "build:relay",
    "build:channel-relay",
    "build:channel-web",
  ]) {
    expect(pkg.scripts[script]).toBeDefined();
  }
});

test("DAG has the five expected stages, every build target exactly once and zero duplicates", () => {
  expect(stages.map((stage) => ({ id: stage.id, name: stage.name, targets: stage.targets.map((target) => target.name) }))).toEqual([
    { id: 1, name: "relay-protocol", targets: ["relay-protocol"] },
    { id: 2, name: "plugin-api", targets: ["plugin-api"] },
    {
      id: 3,
      name: "parallel-packages",
      targets: ["root", "channel-yuanbao", "channel-feishu", "channel-discord", "channel-weixin", "control-bridge", "web"],
    },
    { id: 4, name: "downstream-packages", targets: ["channel-relay", "relay"] },
    { id: 5, name: "channel-web", targets: ["channel-web"] },
  ]);

  const names = targets.map((target) => target.name);
  expect(names).toHaveLength(12);
  expect(new Set(names).size).toBe(names.length);

  // Every build script (other than the aggregate + alias) has exactly one DAG node.
  const buildScripts = Object.keys(pkg.scripts)
    .filter((name) => name === "build" || name.startsWith("build:"))
    .filter((name) => name !== "build:packages" && name !== "build:relay-web")
    .sort();
  expect(buildScripts).toHaveLength(12);
  expect(targets.map((target) => target.script).sort()).toEqual(buildScripts);
  expect(new Set(targets.map((target) => target.script)).size).toBe(targets.length);
});

test("all declared dependencies complete in strictly earlier stages", () => {
  for (const stage of stages) {
    for (const target of stage.targets) {
      for (const dependency of target.dependsOn) {
        expect(targetByName.has(dependency)).toBe(true);
        expect(stageOf.get(dependency)!).toBeLessThan(stage.id);
      }
    }
  }

  expect(targetByName.get("root")?.dependsOn.sort()).toEqual(["plugin-api", "relay-protocol"]);
  expect(targetByName.get("web")?.dependsOn).toEqual(["relay-protocol"]);
  expect(targetByName.get("channel-relay")?.dependsOn.sort()).toEqual(["control-bridge", "plugin-api"]);
  expect(targetByName.get("relay")?.dependsOn.sort()).toEqual(["control-bridge", "web"]);
  expect(targetByName.get("channel-web")?.dependsOn.sort()).toEqual(["channel-relay", "plugin-api", "web"]);
});

test("clean:dist runs once before plugin-api and never after plugin-api in the root stage", () => {
  const setupSteps = stages.flatMap((stage) => stage.setup ?? []);
  expect(setupSteps.map((step) => step.name)).toEqual(["clean:dist"]);
  expect(stages[0]?.setup?.map((step) => commandLine(step))).toEqual([commandLine(cleanCommand("clean:dist"))]);

  const pluginApiStage = stages.find((stage) => stage.id === 2)!;
  expect(pluginApiStage.targets.map((target) => target.name)).toEqual(["plugin-api"]);
  expect(pluginApiStage.targets[0]?.commands.map(commandLine)).toEqual([
    "tsc -p tsconfig.plugin-api.json",
  ]);

  const root = targetByName.get("root")!;
  expect(root.commands).toHaveLength(1);
  expect(root.commands[0]?.argv.slice(0, 2)).toEqual(["bun", "build"]);
  expect(root.commands[0]?.argv).toContain("--outdir");
  expect(root.commands[0]?.argv).toContain("./dist");
  expect(root.commands.some((command) => commandLine(command).includes("rmSync('dist'"))).toBe(false);
  // Root build no longer repeats clean:dist/build:plugin-api; plugin-api declarations stay from stage 2.
  expect(root.commands.some((command) => commandLine(command).includes("build:plugin-api"))).toBe(false);
  expect(root.commands.some((command) => commandLine(command).includes("clean:dist"))).toBe(false);
  expect(root.commands.some((command) => command.argv.includes("tsc"))).toBe(false);
});

test("each target keeps the exact package.json build/clean/typecheck/assert commands", () => {
  const relayProtocol = targetByName.get("relay-protocol")!;
  expect(relayProtocol.commands.map((command) => command.label ?? command.name)).toEqual([
    "clean:relay-protocol",
    "bun build relay-protocol",
    "tsc relay-protocol",
    "assert:relay-protocol",
  ]);
  expect(commandLine(relayProtocol.commands[0]!)).toBe(commandLine(cleanCommand("clean:relay-protocol")));
  expect(pkg.scripts["build:relay-protocol"]).toContain(commandLine(relayProtocol.commands[1]!));
  expect(pkg.scripts["build:relay-protocol"]).toContain(commandLine(relayProtocol.commands[2]!));
  expect(pkg.scripts["build:relay-protocol"]).toContain("bun run assert:relay-protocol");
  expect(relayProtocol.commands[3]?.argv).toEqual(["node", "-e", nodeEvalCode("assert:relay-protocol")]);

  const root = targetByName.get("root")!;
  expect(pkg.scripts.build).toContain(commandLine(root.commands[0]!));
  expect(pkg.scripts.build).toContain("bun run clean:dist");
  expect(pkg.scripts.build).toContain("bun run build:plugin-api");

  const channelNames = ["channel-yuanbao", "channel-feishu", "channel-discord", "channel-weixin"] as const;
  for (const name of channelNames) {
    const target = targetByName.get(name)!;
    expect(target.commands).toHaveLength(3);
    expect(commandLine(target.commands[0]!)).toBe(commandLine(cleanCommand(`clean:${name}`)));
    const script = pkg.scripts[`build:${name}`]!;
    expect(script).toContain(commandLine(target.commands[1]!));
    expect(script).toContain(commandLine(target.commands[2]!));
  }

  const controlBridge = targetByName.get("control-bridge")!;
  expect(controlBridge.commands).toHaveLength(3);
  expect(commandLine(controlBridge.commands[0]!)).toBe(commandLine(cleanCommand("clean:control-bridge")));
  expect(pkg.scripts["build:control-bridge"]).toContain(commandLine(controlBridge.commands[1]!));
  expect(pkg.scripts["build:control-bridge"]).toContain(commandLine(controlBridge.commands[2]!));

  const web = targetByName.get("web")!;
  expect(web.commands).toHaveLength(2);
  expect(commandLine(web.commands[0]!)).toBe(commandLine(cleanCommand("clean:web")));
  expect(web.commands[1]?.argv).toEqual(["bun", "run", "--cwd", "packages/web", "build"]);
  expect(pkg.scripts["build:web"]).toContain("bun run --cwd packages/web build");
  expect(webPkg.scripts.build).toBe("vue-tsc --noEmit && vite build && vite build --config vite.sdk.config.ts");

  for (const name of ["channel-relay", "relay", "channel-web"] as const) {
    const target = targetByName.get(name)!;
    expect(target.commands).toHaveLength(3);
    expect(commandLine(target.commands[0]!)).toBe(commandLine(cleanCommand(`clean:${name}`)));
    const script = pkg.scripts[`build:${name}`]!;
    expect(script).toContain(commandLine(target.commands[1]!));
    expect(script).toContain(commandLine(target.commands[2]!));
  }
});

test("a failing command reports its target, step and output", async () => {
  const error = await runCommand(
    ["node", "-e", "process.stdout.write('expected failure output'); process.exit(7)"],
    { target: "demo-target", label: "demo-step" },
  ).then(
    () => undefined,
    (caught) => caught,
  );
  expect(error).toBeInstanceOf(BuildStepError);
  expect(error).toMatchObject({
    target: "demo-target",
    step: "demo-step",
    code: 7,
  });
  expect(error.output).toContain("expected failure output");
  expect(error.message).toContain('target "demo-target"');
  expect(error.message).toContain('step "demo-step"');
});
