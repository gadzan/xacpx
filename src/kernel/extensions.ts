import { Service, symbols } from "cordis";

import type { AgentSessionListResult } from "../transport/types.js";
import type { Context } from "./context.js";
import type { KernelPlugin } from "./plugins/shared.js";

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

  private add<T extends { id: string; priority?: number }>(entries: Array<ExtensionEntry<T>>, extension: T): () => void {
    const caller = ((this as unknown as Record<symbol, Context>)[symbols.caller] ?? this.ctx) as Context;
    let active = true;
    const remove = (): void => {
      if (!active) return;
      active = false;
      const existing = entries.findIndex((entry) => entry.extension.id === extension.id);
      if (existing >= 0) entries.splice(existing, 1);
    };
    const effect = caller.effect(() => {
      const existing = entries.findIndex((entry) => entry.extension.id === extension.id);
      if (existing >= 0) entries.splice(existing, 1);
      entries.push({ extension, priority: extension.priority ?? 0 });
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
