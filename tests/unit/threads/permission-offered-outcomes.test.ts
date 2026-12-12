import { afterEach, expect, test } from "bun:test";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel, type CreateXacpxKernelOptions } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import { s } from "../../../packages/relay-protocol/src/rpc/schema";
import { timestampSchema } from "../../../packages/relay-protocol/src/rpc/entities";
import { createRpcClient, parseRealtimeEvent } from "../../../packages/relay-protocol/src/rpc/registry";

const open: XacpxKernel[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((kernel) => kernel.stop())); });

/** A harmless permission fixture: no real ACP agent, no tool execution. The
 *  engine only forwards the payload the runtime session would send and records
 *  the decision that came back. */
async function bootPermission(config: {
  requestId: string;
  /** `undefined` models a payload that carries no offered set at all. */
  availableOutcomes?: string[];
}) {
  const outcomes: string[] = [];
  const payloads: Array<Record<string, unknown>> = [];
  const frames: Array<Record<string, unknown>> = [];
  const engine: Record<string, unknown> = {
    start: () => {},
    dispose: async () => {},
    ensureSession: async () => {},
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
    prompt: async (input: EnginePromptInput) => {
      const decided = await (engine.options as {
        onPermissionRequest: (payload: Record<string, unknown>) => Promise<{ outcome: string }>;
      }).onPermissionRequest({
        logicalSessionId: input.logicalSessionId,
        requestId: config.requestId,
        title: "Bash: rm -rf build",
        kind: "execute",
        ...(config.availableOutcomes ? { availableOutcomes: config.availableOutcomes } : {}),
      });
      outcomes.push(decided.outcome);
      return { text: "done" };
    },
    options: {},
  };
  const options: CreateXacpxKernelOptions = {
    runtime: { createEngine: () => engine as never },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 5, leaseMs: 20, maxConcurrent: 2 } });
      await ctx.plugin(DefaultRouterPlugin);
    },
  };
  const kernel = await createXacpxKernel(options);
  open.push(kernel);
  kernel.on("interaction.updated", (interaction) => { frames.push(interaction as Record<string, unknown>); });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "direct", agent: "alpha" }) as {
    thread: { id: string };
  };
  const threadId = created.thread.id;
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1", threadId, text: "delete the build dir", requestId: `${config.requestId}-turn`,
  }) as { turn: { id: string } };

  let interaction: Record<string, unknown> | undefined;
  for (let index = 0; index < 400 && !interaction; index += 1) {
    const list = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
      interactions: Array<Record<string, unknown>>;
    };
    interaction = list.interactions.find((entry) => entry.id === config.requestId && entry.status === "open");
    if (!interaction) await Bun.sleep(5);
  }
  expect(interaction).toBeDefined();
  return {
    kernel,
    threadId,
    turnId: sent.turn.id,
    outcomes,
    frames,
    payloads,
    interaction: () => interaction,
    list: async () => (await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
      interactions: Array<Record<string, unknown>>;
    }).interactions.find((entry) => entry.id === config.requestId),
    respond: (answer: unknown) => kernel.rpc.dispatch("interactions.respond", {
      instanceId: "i1", interactionId: config.requestId, answer,
    }) as Promise<{ interaction: Record<string, unknown> }>,
  };
}

test("the interaction carries the kinds the agent actually offered", async () => {
  const run = await bootPermission({ requestId: "perm-offer-1", availableOutcomes: ["allow_once"] });
  expect(run.interaction()?.availableOutcomes).toEqual(["allow_once"]);
  await run.respond("allow_once");
  expect(run.outcomes).toEqual(["allow_once"]);
});

test("an unoffered decision is refused and leaves the question open", async () => {
  const run = await bootPermission({ requestId: "perm-offer-2", availableOutcomes: ["allow_once", "reject_once"] });
  // The Web card offers "Allow always" for every request today; that answer
  // must not be accepted as a narrower grant.
  await expect(run.respond("allow_always")).rejects.toMatchObject({ code: "outcome-not-offered" });
  expect(await run.list()).toMatchObject({ status: "open" });
  expect(run.outcomes).toEqual([]);

  // A retry with an offered decision still resolves the waiting request.
  await run.respond("allow_once");
  expect(await run.list()).toMatchObject({ status: "answered", answer: "allow_once" });
  expect(run.outcomes).toEqual(["allow_once"]);
});

test("a requested denial is refused instead of becoming a cancellation", async () => {
  const run = await bootPermission({ requestId: "perm-offer-3", availableOutcomes: ["allow_once"] });
  await expect(run.respond("reject_once")).rejects.toMatchObject({ code: "outcome-not-offered" });
  expect(run.outcomes).toEqual([]);
  await run.respond("cancel");
  expect(run.outcomes).toEqual(["cancel"]);
});

test("an explicitly empty offer accepts only a cancellation", async () => {
  const run = await bootPermission({ requestId: "perm-offer-4", availableOutcomes: [] });
  expect(run.interaction()?.availableOutcomes).toEqual([]);
  await expect(run.respond("allow_once")).rejects.toMatchObject({ code: "outcome-not-offered" });
  await run.respond("cancel");
  expect(run.outcomes).toEqual(["cancel"]);
});

test("a legacy interaction without an offered set keeps the old mapping", async () => {
  const run = await bootPermission({ requestId: "perm-offer-5" });
  expect(run.interaction()?.availableOutcomes).toBeUndefined();
  await run.respond("allow_always");
  expect(run.outcomes).toEqual(["allow_always"]);
});

test("a platform cancel is recorded and delivered as cancel, never as a denial", async () => {
  const run = await bootPermission({ requestId: "perm-offer-6", availableOutcomes: ["allow_once", "reject_once"] });
  const settled = await run.respond({ action: "cancel" });
  expect(settled.interaction.answer).toBe("cancel");
  expect(run.outcomes).toEqual(["cancel"]);
});

// The interaction shape the pre-offered-set clients parse strictly. Their
// `s.object` wrapper rejects unknown keys, so a new realtime field drops the
// whole frame in an old Hub or an old Browser. The HTTP list is the carrier
// that still reaches both: `createRpcClient` only proxies its transport.
const legacyInteractionSchema = s.object({
  id: s.string().min(1),
  instanceId: s.string().min(1),
  threadId: s.string().min(1),
  turnId: s.string().min(1).optional(),
  workItemId: s.string().min(1).optional(),
  kind: s.enum("question", "permission", "approval"),
  status: s.enum("open", "answered", "cancelled", "expired"),
  prompt: s.string().max(20_000),
  answer: s.json().optional(),
  createdAt: timestampSchema,
  expiresAt: timestampSchema.optional(),
});
const legacyInteractionUpdatedSchema = s.object({
  type: s.literal("interaction.updated"),
  interaction: legacyInteractionSchema,
});

test("the realtime frame keeps the legacy shape while list carries the offer", async () => {
  const run = await bootPermission({ requestId: "perm-offer-7", availableOutcomes: ["allow_once", "reject_once"] });
  const frame = run.frames.find((entry) => entry.id === "perm-offer-7" && entry.status === "open");
  expect(frame).toBeDefined();
  expect(frame).not.toHaveProperty("availableOutcomes");
  // An old Hub and an old Browser parse this frame instead of dropping it.
  expect(legacyInteractionUpdatedSchema.parse({ type: "interaction.updated", interaction: frame })).toEqual({
    type: "interaction.updated", interaction: frame,
  });
  expect(parseRealtimeEvent({ type: "interaction.updated", interaction: frame })).toEqual({
    type: "interaction.updated", interaction: frame,
  });
  // The scoped list is where a new client reads the offer.
  expect(run.interaction()?.availableOutcomes).toEqual(["allow_once", "reject_once"]);
});

test("the RPC client proxy preserves an offered set it does not parse", async () => {
  const client = createRpcClient(async () => ({
    interactions: [{ id: "perm-offer-8", availableOutcomes: ["allow_once"] }],
  }));
  const result = await client["interactions.list"]({ instanceId: "i1", limit: 1 });
  expect(result.interactions[0]?.availableOutcomes).toEqual(["allow_once"]);
});
