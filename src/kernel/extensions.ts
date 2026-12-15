import { Service, symbols } from "cordis";

import type { AgentSessionListResult } from "../transport/types.js";
import type { Context } from "./context.js";
import type { KernelPlugin } from "./plugins/shared.js";
import type { SchedulerJob } from "./plugins/scheduler-plugin.js";

export interface AttachmentExtensionInput {
  instanceId: string;
  threadId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  content: Uint8Array;
  variant?: string;
}

export interface AttachmentPreview {
  mimeType: string;
  content: Uint8Array;
}

export interface AttachmentValidatorExtension {
  id: string;
  priority?: number;
  validate(input: AttachmentExtensionInput): void | Promise<void>;
}

export interface AttachmentPreviewExtension {
  id: string;
  priority?: number;
  preview(input: AttachmentExtensionInput): AttachmentPreview | undefined | Promise<AttachmentPreview | undefined>;
}

export interface NativeSessionScanInput {
  instanceId: string;
  agent: string;
  workspace: string;
  cwd: string;
  cursor?: string;
}

export interface NativeSessionScannerExtension {
  id: string;
  priority?: number;
  scan(input: NativeSessionScanInput): AgentSessionListResult | undefined | Promise<AgentSessionListResult | undefined>;
}

export interface UsageExtensionInput {
  instanceId: string;
  threadId: string;
  runId?: string;
}

export interface UsageSnapshot {
  contextTokens: number;
  contextWindow: number;
  percent?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
  cost?: { amount?: number; currency?: string };
  turnId?: string;
  eventSeq: number;
  at: string;
}

export interface UsageCalculatorExtension {
  id: string;
  priority?: number;
  calculate(input: UsageExtensionInput): UsageSnapshot | undefined | Promise<UsageSnapshot | undefined>;
}

export interface RoundtablePlanInput {
  threadId: string;
  turnId: string;
  memberIds: readonly string[];
  requestedRounds: number;
}

export interface RoundtablePlan {
  rounds: number;
  memberIds?: readonly string[];
}

export interface RoundtablePlannerExtension {
  id: string;
  priority?: number;
  plan(input: RoundtablePlanInput): RoundtablePlan | undefined | Promise<RoundtablePlan | undefined>;
}

export interface WorktreePolicyInput {
  instanceId: string;
  threadId: string;
  workspaceCwd: string;
  branchName?: string;
  baseBranch?: string;
}

export interface WorktreePolicyDecision {
  /** Deny creation when false. */
  allowed?: boolean;
  /** Extra branch prefix, validated again by the worktree block. */
  branchPrefix?: string;
  /** Base ref override; still validated as a safe Git ref by the block. */
  baseBranch?: string;
}

export interface WorktreePolicyExtension {
  id: string;
  priority?: number;
  decide(input: WorktreePolicyInput): WorktreePolicyDecision | undefined | Promise<WorktreePolicyDecision | undefined>;
}

export interface TraceProjectionInput {
  instanceId: string;
  threadId: string;
  turnId: string;
}

export interface TraceProjectionExtension {
  id: string;
  priority?: number;
  project(input: TraceProjectionInput): Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>;
}

export interface ThreadDispatchGuardInput {
  instanceId: string;
  threadId: string;
  kind: string;
  policy: Record<string, unknown>;
  text: string;
}

export interface ThreadMemberDispatchInput {
  instanceId: string;
  threadId: string;
  kind: string;
  parentThreadId?: string;
  memberId: string;
  profileId: string;
  /** Present when the guard runs for a concrete claimed turn/attempt. */
  turnId?: string;
  workItemId?: string;
}

export interface ThreadDispatchGuardExtension {
  id: string;
  priority?: number;
  validate(input: ThreadDispatchGuardInput): void | Promise<void>;
  /** Optional per-member check before a claimed member starts its prompt. */
  validateMember?(input: ThreadMemberDispatchInput): void | Promise<void>;
}

export interface FileSearchInput {
  instanceId: string;
  workspace: string;
  query: string;
  mode: "filename" | "content";
  path?: string;
  regex?: boolean;
  caseSensitive?: boolean;
  maxResults: number;
  maxFileBytes?: number;
  maxScan?: number;
}

export interface FileSearchHit {
  path: string;
  line: number;
  text: string;
}

export interface FileSearchProjection {
  matches?: string[];
  hits?: FileSearchHit[];
  truncated?: boolean;
}

export interface FileSearchProviderExtension {
  id: string;
  priority?: number;
  search(input: FileSearchInput): FileSearchProjection | undefined | Promise<FileSearchProjection | undefined>;
}

export interface GitGuardInput {
  instanceId: string;
  workspace: string;
  operation: "status" | "diff" | "stage" | "unstage" | "discard" | "untrack" | "branches" | "create-branch" | "checkout";
  paths?: readonly string[];
  branch?: string;
}

export interface GitGuardExtension {
  id: string;
  priority?: number;
  validate(input: GitGuardInput): void | Promise<void>;
}

export interface SchedulerExecutionInput {
  instanceId: string;
  job: SchedulerJob;
  requestId: string;
}

export interface SchedulerJobGuard {
  id: string;
  priority?: number;
  /** Any thrown error rejects this occurrence before handlers or default dispatch. */
  validate(input: SchedulerExecutionInput): void | Promise<void>;
}

export interface SchedulerExecutionHandler {
  id: string;
  priority?: number;
  /** Return true to own this occurrence; false/void falls through to default dispatch. */
  execute(input: SchedulerExecutionInput): boolean | void | Promise<boolean | void>;
}

interface ExtensionEntry<T> {
  extension: T;
  priority: number;
}

/**
 * Ordered extension points for the official capability blocks. Higher
 * priorities run first; the first preview/scanner/calculator that returns a
 * value wins, so a third-party plugin can override a default without patching
 * core. Validators all run and may reject by throwing an RpcError.
 */
export class KernelExtensionRegistry extends Service {
  private readonly attachmentValidators: Array<ExtensionEntry<AttachmentValidatorExtension>> = [];
  private readonly attachmentPreviewers: Array<ExtensionEntry<AttachmentPreviewExtension>> = [];
  private readonly sessionScanners: Array<ExtensionEntry<NativeSessionScannerExtension>> = [];
  private readonly usageCalculators: Array<ExtensionEntry<UsageCalculatorExtension>> = [];
  private readonly roundtablePlanners: Array<ExtensionEntry<RoundtablePlannerExtension>> = [];
  private readonly worktreePolicies: Array<ExtensionEntry<WorktreePolicyExtension>> = [];
  private readonly traceProjectors: Array<ExtensionEntry<TraceProjectionExtension>> = [];
  private readonly dispatchGuards: Array<ExtensionEntry<ThreadDispatchGuardExtension>> = [];
  private readonly fileSearchProviders: Array<ExtensionEntry<FileSearchProviderExtension>> = [];
  private readonly gitGuards: Array<ExtensionEntry<GitGuardExtension>> = [];
  private readonly schedulerJobGuards: Array<ExtensionEntry<SchedulerJobGuard>> = [];
  private readonly schedulerExecutionHandlers: Array<ExtensionEntry<SchedulerExecutionHandler>> = [];

  constructor(ctx: Context) {
    super(ctx, "kernelExtensions");
  }

  registerAttachmentValidator(extension: AttachmentValidatorExtension): () => void {
    return this.add(this.attachmentValidators, extension);
  }

  registerAttachmentPreview(extension: AttachmentPreviewExtension): () => void {
    return this.add(this.attachmentPreviewers, extension);
  }

  registerNativeSessionScanner(extension: NativeSessionScannerExtension): () => void {
    return this.add(this.sessionScanners, extension);
  }

  registerUsageCalculator(extension: UsageCalculatorExtension): () => void {
    return this.add(this.usageCalculators, extension);
  }

  registerRoundtablePlanner(extension: RoundtablePlannerExtension): () => void {
    return this.add(this.roundtablePlanners, extension);
  }

  registerWorktreePolicy(extension: WorktreePolicyExtension): () => void {
    return this.add(this.worktreePolicies, extension);
  }

  registerTraceProjection(extension: TraceProjectionExtension): () => void {
    return this.add(this.traceProjectors, extension);
  }

  registerThreadDispatchGuard(extension: ThreadDispatchGuardExtension): () => void {
    return this.add(this.dispatchGuards, extension);
  }

  registerFileSearchProvider(extension: FileSearchProviderExtension): () => void {
    return this.add(this.fileSearchProviders, extension);
  }

  registerGitGuard(extension: GitGuardExtension): () => void {
    return this.add(this.gitGuards, extension);
  }

  registerSchedulerJobGuard(extension: SchedulerJobGuard): () => void {
    return this.add(this.schedulerJobGuards, extension);
  }

  registerSchedulerExecutionHandler(extension: SchedulerExecutionHandler): () => void {
    return this.add(this.schedulerExecutionHandlers, extension);
  }

  async validateAttachment(input: AttachmentExtensionInput): Promise<void> {
    for (const validator of this.attachmentValidatorList()) await validator.validate(input);
  }

  async previewAttachment(input: AttachmentExtensionInput): Promise<AttachmentPreview | undefined> {
    for (const previewer of this.attachmentPreviewList()) {
      try {
        const result = await previewer.preview(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] attachment preview "${previewer.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async scanNativeSessions(input: NativeSessionScanInput): Promise<AgentSessionListResult | undefined> {
    for (const scanner of this.nativeSessionScannerList()) {
      try {
        const result = await scanner.scan(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] native-session scanner "${scanner.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async calculateUsage(input: UsageExtensionInput): Promise<UsageSnapshot | undefined> {
    for (const calculator of this.usageCalculatorList()) {
      try {
        const result = await calculator.calculate(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] usage calculator "${calculator.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async planRoundtable(input: RoundtablePlanInput): Promise<RoundtablePlan | undefined> {
    for (const planner of this.roundtablePlannerList()) {
      try {
        const result = await planner.plan(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] roundtable planner "${planner.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async decideWorktree(input: WorktreePolicyInput): Promise<WorktreePolicyDecision | undefined> {
    for (const policy of this.worktreePolicyList()) {
      try {
        const result = await policy.decide(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] worktree policy "${policy.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async projectTrace(input: TraceProjectionInput): Promise<Record<string, unknown> | undefined> {
    for (const projector of this.traceProjectorList()) {
      try {
        const result = await projector.project(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] trace projection "${projector.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async validateThreadDispatch(input: ThreadDispatchGuardInput): Promise<void> {
    for (const guard of this.dispatchGuardList()) await guard.validate(input);
  }

  async validateThreadMemberDispatch(input: ThreadMemberDispatchInput): Promise<void> {
    for (const guard of this.dispatchGuardList()) await guard.validateMember?.(input);
  }

  async searchFiles(input: FileSearchInput): Promise<FileSearchProjection | undefined> {
    for (const provider of this.fileSearchProviderList()) {
      try {
        const result = await provider.search(input);
        if (result) return result;
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] file search provider "${provider.id}" failed; falling back`, error);
      }
    }
    return undefined;
  }

  async validateGit(input: GitGuardInput): Promise<void> {
    for (const guard of this.gitGuardList()) await guard.validate(input);
  }

  async validateSchedulerJob(input: SchedulerExecutionInput): Promise<void> {
    for (const guard of this.schedulerJobGuardList()) await guard.validate(input);
  }

  async executeSchedulerJob(
    input: SchedulerExecutionInput,
    shouldContinue?: () => boolean,
  ): Promise<{ handled: boolean; aborted: boolean }> {
    for (const handler of this.schedulerExecutionHandlerList()) {
      if (shouldContinue && !shouldContinue()) return { handled: false, aborted: true };
      try {
        if (await handler.execute(input) === true) return { handled: true, aborted: false };
      } catch (error) {
        this.ctx.logger.warn(`[kernelExtensions] scheduler handler "${handler.id}" failed; falling back`, error);
      }
    }
    return { handled: false, aborted: false };
  }

  attachmentValidatorList(): readonly AttachmentValidatorExtension[] {
    return this.ordered(this.attachmentValidators);
  }

  attachmentPreviewList(): readonly AttachmentPreviewExtension[] {
    return this.ordered(this.attachmentPreviewers);
  }

  nativeSessionScannerList(): readonly NativeSessionScannerExtension[] {
    return this.ordered(this.sessionScanners);
  }

  usageCalculatorList(): readonly UsageCalculatorExtension[] {
    return this.ordered(this.usageCalculators);
  }

  roundtablePlannerList(): readonly RoundtablePlannerExtension[] {
    return this.ordered(this.roundtablePlanners);
  }

  worktreePolicyList(): readonly WorktreePolicyExtension[] {
    return this.ordered(this.worktreePolicies);
  }

  traceProjectorList(): readonly TraceProjectionExtension[] {
    return this.ordered(this.traceProjectors);
  }

  dispatchGuardList(): readonly ThreadDispatchGuardExtension[] {
    return this.ordered(this.dispatchGuards);
  }

  fileSearchProviderList(): readonly FileSearchProviderExtension[] {
    return this.ordered(this.fileSearchProviders);
  }

  gitGuardList(): readonly GitGuardExtension[] {
    return this.ordered(this.gitGuards);
  }

  schedulerJobGuardList(): readonly SchedulerJobGuard[] {
    return this.ordered(this.schedulerJobGuards);
  }

  schedulerExecutionHandlerList(): readonly SchedulerExecutionHandler[] {
    return this.ordered(this.schedulerExecutionHandlers);
  }

  private add<T extends { id: string; priority?: number }>(entries: Array<ExtensionEntry<T>>, extension: T): () => void {
    const caller = ((this as unknown as Record<symbol, Context>)[symbols.caller] ?? this.ctx) as Context;
    const entry = { extension, priority: extension.priority ?? 0 };
    let active = true;
    const remove = (): void => {
      if (!active) return;
      active = false;
      const index = entries.indexOf(entry);
      if (index >= 0) entries.splice(index, 1);
    };
    const effect = caller.effect(() => {
      const existing = entries.findIndex((candidate) => candidate.extension.id === extension.id);
      if (existing >= 0) entries.splice(existing, 1);
      entries.push(entry);
      entries.sort((left, right) => right.priority - left.priority);
      return remove;
    }, `kernel-extension:${extension.id}`);
    return () => {
      remove();
      void effect();
    };
  }

  private ordered<T>(entries: Array<ExtensionEntry<T>>): readonly T[] {
    return entries.map((entry) => entry.extension);
  }
}

export const kernelExtensionsPlugin: KernelPlugin<Record<string, never>> = (ctx) => {
  new KernelExtensionRegistry(ctx);
};
kernelExtensionsPlugin.inject = [];
