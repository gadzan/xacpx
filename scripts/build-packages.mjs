import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");

// Each clean command mirrors the matching package.json `clean:*` script.
const cleanCode = (path) => `require('node:fs').rmSync('${path}',{recursive:true,force:true})`;
const cleanStep = (name, path, code = cleanCode(path)) => ({
  name,
  argv: ["node", "-e", code],
});

const ASSERT_RELAY_PROTOCOL_CODE =
  "const m=require('./packages/relay-protocol/dist/index.js');if(!m.CORE_RPCS||Object.keys(m.CORE_RPCS).length!==59||typeof m.createRpcClient!=='function'||typeof m.RpcRegistry!=='function'||typeof m.parseRealtimeEvent!=='function'){console.error('FATAL: relay-protocol dist is missing Cordis RPC runtime exports — the barrel (export *) was likely tree-shaken to empty. Do NOT ship this build.');process.exit(1)}console.log('relay-protocol dist exports OK')";

const step = (label, argv) => ({ label, argv });

const cleanDist = cleanStep("clean:dist", "dist");
const cleanRelayProtocol = cleanStep("clean:relay-protocol", "packages/relay-protocol/dist");
const cleanWeb = cleanStep("clean:web", "packages/web/dist");

const buildRelayProtocol = step("bun build relay-protocol", [
  "bun", "build",
  "./packages/relay-protocol/src/index.ts",
  "./packages/relay-protocol/src/auto-update.ts",
  "--outdir", "./packages/relay-protocol/dist",
  "--target", "node",
]);
const typecheckRelayProtocol = step("tsc relay-protocol", [
  "tsc", "-p", "packages/relay-protocol/tsconfig.json",
]);
const assertRelayProtocol = step("assert:relay-protocol", [
  "node", "-e", ASSERT_RELAY_PROTOCOL_CODE,
]);

const buildPluginApiTypes = step("tsc plugin-api", [
  "tsc", "-p", "tsconfig.plugin-api.json",
]);

const buildRootBundle = step("bun build root", [
  "bun", "build",
  "./src/cli.ts",
  "./src/adapters/hermes-acp-shim.ts",
  "./src/adapters/acp-output-guard-main.ts",
  "./src/adapters/acp-read-only-guard-main.ts",
  "./src/plugin-api.ts",
  "./src/updater/auto-update-helper.ts",
  "--outdir", "./dist",
  "--root", "./src",
  "--target", "node",
  "--external", "node-pty",
  "--external", "fs-ext",
  "--external", "write-file-atomic",
  "--external", "@ganglion/xacpx-channel-web",
]);

const channelBuild = (name, externals = []) => [
  cleanStep(`clean:${name}`, `packages/${name}/dist`),
  step(`bun build ${name}`, [
    "bun", "build",
    `./packages/${name}/src/index.ts`,
    "--outdir", `./packages/${name}/dist`,
    "--target", "node",
    "--external", "xacpx",
    ...externals.flatMap((external) => ["--external", external]),
  ]),
  step(`tsc ${name}`, ["tsc", "-p", `packages/${name}/tsconfig.json`]),
];

const buildChannelYuanbao = channelBuild("channel-yuanbao");
const buildChannelFeishu = channelBuild("channel-feishu");
const buildChannelDiscord = channelBuild("channel-discord", ["discord.js"]);
const buildChannelWeixin = channelBuild("channel-weixin", ["qrcode-terminal"]);

const buildControlBridge = [
  cleanStep("clean:control-bridge", "packages/control-bridge/dist"),
  step("bun build control-bridge", [
    "bun", "build",
    "./packages/control-bridge/src/index.ts",
    "--outdir", "./packages/control-bridge/dist",
    "--target", "node",
    "--external", "xacpx",
    "--external", "@ganglion/xacpx-relay-protocol",
  ]),
  step("tsc control-bridge", ["tsc", "-p", "packages/control-bridge/tsconfig.json"]),
];

const buildWeb = [
  cleanWeb,
  // packages/web's own `build` script is `vue-tsc --noEmit && vite build && vite build --config vite.sdk.config.ts`.
  step("bun run --cwd packages/web build", ["bun", "run", "--cwd", "packages/web", "build"]),
];

const buildChannelRelay = [
  cleanStep(
    "clean:channel-relay",
    "packages/channel-relay/dist",
    "require('node:fs').rmSync('packages/channel-relay/dist', { recursive: true, force: true })",
  ),
  step("bun build channel-relay", [
    "bun", "build",
    "./packages/channel-relay/src/index.ts",
    "./packages/channel-relay/src/terminal.ts",
    "--outdir", "./packages/channel-relay/dist",
    "--target", "node",
    "--external", "xacpx",
    "--external", "ws",
    "--external", "@ganglion/xacpx-relay-protocol",
    "--external", "@ganglion/xacpx-control-bridge",
  ]),
  step("tsc channel-relay", ["tsc", "-p", "packages/channel-relay/tsconfig.json"]),
];

const buildRelay = [
  cleanStep("clean:relay", "packages/relay/dist"),
  step("bun build relay", [
    "bun", "build",
    "./packages/relay/src/cli.ts",
    "--outdir", "./packages/relay/dist",
    "--target", "node",
    "--external", "ws",
    "--external", "hono",
    "--external", "@hono/node-server",
    "--external", "@ganglion/xacpx-relay-protocol",
    "--external", "@ganglion/xacpx-web",
    "--external", "@ganglion/xacpx-control-bridge",
  ]),
  step("tsc relay", ["tsc", "-p", "packages/relay/tsconfig.json"]),
];

const buildChannelWeb = [
  cleanStep("clean:channel-web", "packages/channel-web/dist"),
  step("bun build channel-web", [
    "bun", "build",
    "./packages/channel-web/src/index.ts",
    "--outdir", "./packages/channel-web/dist",
    "--target", "node",
    "--external", "xacpx",
    "--external", "@ganglion/xacpx-web",
    "--external", "@ganglion/xacpx-control-bridge",
    "--external", "@ganglion/xacpx-relay-protocol",
    "--external", "@ganglion/xacpx-channel-relay",
    "--external", "hono",
    "--external", "@hono/node-server",
    "--external", "ws",
  ]),
  step("tsc channel-web", ["tsc", "-p", "packages/channel-web/tsconfig.json"]),
];

/**
 * Build DAG. Targets in the same stage share no outputs and run in parallel;
 * every `dependsOn` target is guaranteed to finish in an earlier stage.
 * `clean:dist` runs in stage 1 before plugin-api so the root dist directory is
 * reset once, then plugin-api emits its declarations there before the root
 * bundle is written in stage 3 (never clean root dist after plugin-api).
 */
export const BUILD_STAGES = [
  {
    id: 1,
    name: "relay-protocol",
    setup: [cleanDist],
    targets: [
      {
        name: "relay-protocol",
        script: "build:relay-protocol",
        dependsOn: [],
        commands: [cleanRelayProtocol, buildRelayProtocol, typecheckRelayProtocol, assertRelayProtocol],
      },
    ],
  },
  {
    id: 2,
    name: "plugin-api",
    setup: [],
    targets: [
      {
        name: "plugin-api",
        script: "build:plugin-api",
        dependsOn: ["relay-protocol"],
        commands: [buildPluginApiTypes],
      },
    ],
  },
  {
    id: 3,
    name: "parallel-packages",
    setup: [],
    targets: [
      {
        name: "root",
        script: "build",
        dependsOn: ["relay-protocol", "plugin-api"],
        commands: [buildRootBundle],
      },
      {
        name: "channel-yuanbao",
        script: "build:channel-yuanbao",
        dependsOn: ["plugin-api"],
        commands: buildChannelYuanbao,
      },
      {
        name: "channel-feishu",
        script: "build:channel-feishu",
        dependsOn: ["plugin-api"],
        commands: buildChannelFeishu,
      },
      {
        name: "channel-discord",
        script: "build:channel-discord",
        dependsOn: ["plugin-api"],
        commands: buildChannelDiscord,
      },
      {
        name: "channel-weixin",
        script: "build:channel-weixin",
        dependsOn: ["plugin-api"],
        commands: buildChannelWeixin,
      },
      {
        name: "control-bridge",
        script: "build:control-bridge",
        dependsOn: ["plugin-api"],
        commands: buildControlBridge,
      },
      {
        name: "web",
        script: "build:web",
        dependsOn: ["relay-protocol"],
        commands: buildWeb,
      },
    ],
  },
  {
    id: 4,
    name: "downstream-packages",
    setup: [],
    targets: [
      {
        name: "channel-relay",
        script: "build:channel-relay",
        dependsOn: ["plugin-api", "control-bridge"],
        commands: buildChannelRelay,
      },
      {
        name: "relay",
        script: "build:relay",
        dependsOn: ["web", "control-bridge"],
        commands: buildRelay,
      },
    ],
  },
  {
    id: 5,
    name: "channel-web",
    setup: [],
    targets: [
      {
        name: "channel-web",
        script: "build:channel-web",
        dependsOn: ["plugin-api", "channel-relay", "web"],
        commands: buildChannelWeb,
      },
    ],
  },
];

const activeChildren = new Set();

export class BuildStepError extends Error {
  constructor(target, stepLabel, code, signal, output) {
    const reason = code === null ? `signal ${signal ?? "unknown"}` : `exit code ${code}`;
    super(`target "${target}" step "${stepLabel}" failed with ${reason}`);
    this.name = "BuildStepError";
    this.target = target;
    this.step = stepLabel;
    this.code = code;
    this.signal = signal;
    this.output = output;
  }
}

function resolveExecutable(argv, root) {
  const [command, ...args] = argv;
  if (command === "node") return { executable: process.execPath, args };
  if (command === "tsc" || command === "vue-tsc" || command === "vite") {
    const binary = join(root, "node_modules", ".bin", process.platform === "win32" ? `${command}.cmd` : command);
    if (existsSync(binary)) {
      if (process.platform === "win32") {
        return { executable: "cmd.exe", args: ["/d", "/s", "/c", binary, ...args] };
      }
      return { executable: binary, args };
    }
  }
  return { executable: command, args };
}

export function runCommand(argv, { cwd = REPO_ROOT, target = "build-packages", label = argv.join(" ") } = {}) {
  const { executable, args } = resolveExecutable(argv, cwd);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executable, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    activeChildren.add(child);
    let output = "";
    const onData = (stream) => (chunk) => {
      const text = chunk.toString();
      output += text;
      stream.write(text);
    };
    child.stdout.on("data", onData(process.stdout));
    child.stderr.on("data", onData(process.stderr));
    child.on("error", (error) => {
      activeChildren.delete(child);
      output += `${error.message}\n`;
      rejectPromise(new BuildStepError(target, label, null, error.message, output));
    });
    child.on("close", (code, signal) => {
      activeChildren.delete(child);
      if (code === 0) {
        resolvePromise();
        return;
      }
      rejectPromise(new BuildStepError(target, label, code, signal, output));
    });
  });
}

function abortActiveChildren() {
  for (const child of activeChildren) {
    try {
      child.kill();
    } catch {
      // The child may have exited between the failure and abort.
    }
  }
}

const formatSeconds = (ms) => `${(ms / 1000).toFixed(2)}s`;

async function runTarget(target, root) {
  for (const command of target.commands) {
    await runCommand(command.argv, {
      cwd: root,
      target: target.name,
      label: command.label ?? command.name ?? target.name,
    });
  }
}

async function runStage(stage, root) {
  const stageStart = performance.now();
  console.log(`\n[build-packages] Stage ${stage.id}/5: ${stage.name}`);
  for (const setupStep of stage.setup ?? []) {
    const start = performance.now();
    await runCommand(setupStep.argv, { cwd: root, target: setupStep.name, label: setupStep.name });
    console.log(`[build-packages]   ✓ ${setupStep.name} (${formatSeconds(performance.now() - start)})`);
  }
  if (stage.targets.length === 0) return;
  try {
    await Promise.all(stage.targets.map(async (target) => {
      const start = performance.now();
      await runTarget(target, root);
      console.log(`[build-packages]   ✓ ${target.name} (${formatSeconds(performance.now() - start)})`);
    }));
  } catch (error) {
    abortActiveChildren();
    throw error;
  }
  console.log(`[build-packages] Stage ${stage.id}/5 done in ${formatSeconds(performance.now() - stageStart)}`);
}

export async function runBuild({ root = REPO_ROOT, stages = BUILD_STAGES } = {}) {
  const totalStart = performance.now();
  for (const stage of stages) await runStage(stage, root);
  const total = performance.now() - totalStart;
  console.log(`\n[build-packages] all stages completed in ${formatSeconds(total)}`);
  return total;
}

async function main() {
  try {
    await runBuild();
  } catch (error) {
    if (error instanceof BuildStepError) {
      console.error(`\n[build-packages] FAILED target "${error.target}" at step "${error.step}" (${error.code === null ? error.signal ?? "error" : `exit code ${error.code}`})`);
      if (error.output.trim()) console.error(error.output);
    } else {
      console.error("[build-packages] FAILED:", error);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
