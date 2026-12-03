import { defineStore } from "pinia";
import { onScopeDispose, ref, watch } from "vue";
import {
  isErrorPayload,
  type SessionEffortResult,
  type SessionEffortSetResult,
  type SessionModelResult,
  type SessionModelSetResult,
  type SessionSwitchCancelResult,
  type SessionSwitchSetResult,
  type SwitchIntentDto,
  type SwitchTargetDto,
  type WebServerEvent,
} from "@ganglion/xacpx-relay-protocol";
import { api, ApiError } from "../api/client";
import { subscribeWebEvents } from "../api/events";
import { pushToast } from "../lib/use-toasts";
import * as viewCache from "../lib/view-snapshot-cache";
import { useAuthStore } from "./auth";
import { useInstancesStore, type SessionRow } from "./instances";
import type { EffectiveExecutionTarget } from "../lib/execution-target";

type ControlSnapshot = { current?: string; available: string[] };

const LIVE_CONTROL_ACTIVITY_TYPES = new Set([
  "turn-output",
  "tool-event",
  "turn-thought",
  "plan",
  "turn-usage",
  "agent-commands",
]);

/** Per-session model and effort controls for the composer chips. The hub stamps chatKey for
 *  these chat-scoped RPCs, so the web only sends sessionAlias. */
export const useSessionControlsStore = defineStore("session-controls", () => {
  const modelCurrent = ref<string | undefined>(undefined);
  const modelAvailable = ref<string[]>([]);
  const modelLoading = ref(false);
  const modelError = ref("");
  /** Which operation produced `modelError`: an automatic load/refresh or an explicit switch. */
  const modelErrorSource = ref<"" | "load" | "set">("");
  const effortCurrent = ref<string | undefined>(undefined);
  const effortAvailable = ref<string[]>([]);
  const effortLoading = ref(false);
  let activeContext: string | null = null;
  let requestRevision = 0;
  const pendingModelSets = new Map<string, Promise<void>>();
  const authoritativeModels = new Map<string, { revision: number; current: string | undefined }>();
  let effortActiveContext: string | null = null;
  let effortRevision = 0;
  const pendingEffortSets = new Map<string, Promise<void>>();
  const authoritativeEfforts = new Map<string, { revision: number; current: string | undefined }>();
  const modelSnapshots = ref<Record<string, ControlSnapshot>>({});
  const effortSnapshots = ref<Record<string, ControlSnapshot>>({});
  const modelScopeRevisions = new Map<string, number>();
  const effortScopeRevisions = new Map<string, number>();
  const effectiveSessionTargets = new Map<string, EffectiveExecutionTarget>();
  let accountGeneration = 0;
  // The web store intentionally holds controls for only the selected session. When that
  // session starts a turn, refresh model+effort on its FIRST real-time activity event so
  // adapter-side config changes become visible during the turn instead of waiting for the
  // final history/session round-trip. A final refresh still converges authoritative state.
  let awaitingFirstActivityFor: string | null = null;
  const pendingReadyRefreshes = new Map<string, Promise<void>>();

  const cacheUser = (): string | null => useAuthStore().account?.username ?? null;
  const contextKey = (instanceId: string, alias: string): string => `${instanceId}\u0000${alias}`;
  const isCurrentRequest = (context: string, revision: number): boolean =>
    activeContext === context && requestRevision === revision;
  function recordAuthoritativeModel(context: string, revision: number, model: string | undefined): void {
    const existing = authoritativeModels.get(context);
    if (!existing || revision >= existing.revision) {
      authoritativeModels.set(context, { revision, current: model });
    }
  }
  function rollbackModel(context: string, fallback: string | undefined): string | undefined {
    const authoritative = authoritativeModels.get(context);
    return authoritative ? authoritative.current : fallback;
  }
  function recordAuthoritativeEffort(context: string, revision: number, effort: string | undefined): void {
    const existing = authoritativeEfforts.get(context);
    if (!existing || revision >= existing.revision) {
      authoritativeEfforts.set(context, { revision, current: effort });
    }
  }
  function rollbackEffort(context: string, fallback: string | undefined): string | undefined {
    const authoritative = authoritativeEfforts.get(context);
    return authoritative ? authoritative.current : fallback;
  }

  function clearModelState(): void {
    modelCurrent.value = undefined;
    modelAvailable.value = [];
    modelError.value = "";
    modelErrorSource.value = "";
  }

  /** Clear the automatic-load diagnostic (used by the global banner's dismiss). */
  function dismissModelError(): void {
    modelError.value = "";
    modelErrorSource.value = "";
  }

  function writePendingSwitch(instanceId: string, alias: string, pending: SwitchIntentDto | undefined, revision?: number): boolean {
    return useInstancesStore().writeSessionPendingSwitch(instanceId, alias, pending, revision);
  }

  function sessionPendingSwitch(instanceId: string | null, alias: string | null): SwitchIntentDto | undefined {
    if (!instanceId || !alias) return undefined;
    return useInstancesStore().findSessionRow(instanceId, alias)?.pendingSwitch;
  }

  function modelStateFor(instanceId: string, alias: string): ControlSnapshot {
    return modelSnapshots.value[contextKey(instanceId, alias)] ?? { current: undefined, available: [] };
  }

  function effortStateFor(instanceId: string, alias: string): ControlSnapshot {
    return effortSnapshots.value[contextKey(instanceId, alias)] ?? { current: undefined, available: [] };
  }

  function hasControlSnapshots(instanceId: string, alias: string): boolean {
    const key = contextKey(instanceId, alias);
    return key in modelSnapshots.value && key in effortSnapshots.value;
  }

  function sessionEffectiveTarget(instanceId: string, alias: string): EffectiveExecutionTarget {
    const context = contextKey(instanceId, alias);
    const row = useInstancesStore().findSessionRow(instanceId, alias);
    const advertised = row?.effectiveTarget;
    if (advertised?.agent) {
      return {
        instanceId: advertised.instanceId ?? row?.executionInstanceId ?? instanceId,
        agent: advertised.agent,
        model: advertised.resetModel ? undefined : advertised.model,
        effort: advertised.resetEffort ? undefined : advertised.effort,
      };
    }
    const stored = effectiveSessionTargets.get(context);
    if (stored) return stored;
    return {
      instanceId: row?.executionInstanceId ?? instanceId,
      agent: row?.agent ?? "",
      model: modelStateFor(instanceId, alias).current,
      effort: effortStateFor(instanceId, alias).current,
    };
  }

  function syncEffectiveTarget(instanceId: string, alias: string): void {
    effectiveSessionTargets.set(contextKey(instanceId, alias), sessionEffectiveTarget(instanceId, alias));
  }

  function recordEffectiveFromControls(instanceId: string, alias: string): void {
    const row = useInstancesStore().findSessionRow(instanceId, alias);
    const target: EffectiveExecutionTarget = {
      instanceId: row?.executionInstanceId ?? instanceId,
      agent: row?.agent ?? "",
      model: modelStateFor(instanceId, alias).current,
      effort: effortStateFor(instanceId, alias).current,
    };
    effectiveSessionTargets.set(contextKey(instanceId, alias), target);
    if (row) row.effectiveTarget = target;
  }

  function isUnsupportedRpcError(error: unknown): boolean {
    const code = error instanceof ApiError
      ? error.code
      : error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return code === "unsupported-rpc" || code === "unknown-type";
  }

  async function legacySwitchFallback(instanceId: string, alias: string, target: SwitchTargetDto, row: SessionRow | undefined): Promise<boolean> {
    const currentExecution = row?.executionInstanceId ?? instanceId;
    const requestedExecution = target.instanceId ?? instanceId;
    // A machine move can never be approximated by a local model mutation.
    if (requestedExecution !== instanceId || currentExecution !== instanceId) {
      pushToast("info", "switch.crossMachineUnsupported");
      return false;
    }
    if (row && target.agent !== row.agent) {
      pushToast("info", "switch.agentUnsupported");
      return false;
    }
    const currentModel = modelStateFor(instanceId, alias).current;
    const currentEffort = effortStateFor(instanceId, alias).current;
    // Older cores have no adapter-default reset contract.
    if ((target.resetModel === true && currentModel !== undefined)
      || (target.resetEffort === true && currentEffort !== undefined)) {
      pushToast("info", "switch.defaultUnsupported");
      return false;
    }
    let applied = true;
    if (target.model !== undefined && target.model !== currentModel) {
      applied = await setModel(instanceId, alias, target.model, { optimistic: false }) && applied;
    }
    if (target.effort !== undefined && target.effort !== currentEffort) {
      applied = await setEffort(instanceId, alias, target.effort) && applied;
    }
    return applied;
  }

  /** Register the complete next-send target. The active turn is untouched. */
  async function setSessionSwitch(
    instanceId: string,
    alias: string,
    target: SwitchTargetDto,
    reason?: string,
  ): Promise<boolean> {
    const row = useInstancesStore().findSessionRow(instanceId, alias);
    let result: SessionSwitchSetResult | { error: { code: string; message: string } };
    try {
      result = await api.rpc<SessionSwitchSetResult>(instanceId, "control.session.switch.set", {
        sessionAlias: alias,
        target,
        ...(reason ? { reason } : {}),
      });
    } catch (error) {
      if (isUnsupportedRpcError(error)) return await legacySwitchFallback(instanceId, alias, target, row);
      pushToast("error", "switch.failed");
      return false;
    }
    if (!isErrorPayload(result)) {
      if (result.pending) return writePendingSwitch(instanceId, alias, result.pending);
      void useInstancesStore().loadSessions(instanceId);
      return true;
    }
    if (["unsupported-rpc", "unknown-type"].includes(result.error.code)) {
      return await legacySwitchFallback(instanceId, alias, target, row);
    }
    pushToast("error", "switch.failed");
    return false;
  }

  /** CAS cancel: a stale revision synchronizes the newer intent and is never erased. */
  async function cancelSessionSwitch(instanceId: string, alias: string, revision: number): Promise<boolean> {
    let result: SessionSwitchCancelResult | { error: { code: string; message: string } };
    try {
      result = await api.rpc<SessionSwitchCancelResult>(instanceId, "control.session.switch.cancel", {
        sessionAlias: alias,
        controlRevision: revision,
      });
    } catch {
      pushToast("error", "switch.failed");
      return false;
    }
    if (isErrorPayload(result)) {
      pushToast("error", "switch.failed");
      return false;
    }
    const applied = writePendingSwitch(instanceId, alias, result.pending, result.cancelled ? revision : undefined);
    if (!result.cancelled) pushToast("info", "switch.cancelStale");
    return result.cancelled && applied;
  }

  function clearEffortState(): void {
    effortCurrent.value = undefined;
    effortAvailable.value = [];
  }

  function applyModelSnapshot(snapshot: ControlSnapshot): void {
    modelCurrent.value = snapshot.current;
    modelAvailable.value = Array.isArray(snapshot.available) ? snapshot.available : [];
  }
  function applyEffortSnapshot(snapshot: ControlSnapshot): void {
    effortCurrent.value = snapshot.current;
    effortAvailable.value = Array.isArray(snapshot.available) ? snapshot.available : [];
  }
  function cacheModel(
    user: string | null,
    instanceId: string,
    alias: string,
    snapshot: ControlSnapshot,
    token: viewCache.SnapshotGenerationToken | null,
  ): void {
    modelSnapshots.value[contextKey(instanceId, alias)] = snapshot;
    if (user && token && cacheUser() === user) {
      void viewCache.write(user, "session-model", instanceId, alias, snapshot, token);
    }
  }
  function cacheEffort(
    user: string | null,
    instanceId: string,
    alias: string,
    snapshot: ControlSnapshot,
    token: viewCache.SnapshotGenerationToken | null,
  ): void {
    effortSnapshots.value[contextKey(instanceId, alias)] = snapshot;
    if (user && token && cacheUser() === user) {
      void viewCache.write(user, "session-effort", instanceId, alias, snapshot, token);
    }
  }

  function reset(): void {
    activeContext = null;
    requestRevision += 1;
    modelLoading.value = false;
    clearModelState();
    effortActiveContext = null;
    effortRevision += 1;
    effortLoading.value = false;
    clearEffortState();
    awaitingFirstActivityFor = null;
  }

  function resetForAccountChange(): void {
    accountGeneration += 1;
    reset();
    pendingModelSets.clear();
    authoritativeModels.clear();
    modelScopeRevisions.clear();
    pendingEffortSets.clear();
    authoritativeEfforts.clear();
    effortScopeRevisions.clear();
    modelSnapshots.value = {};
    effortSnapshots.value = {};
    effectiveSessionTargets.clear();
    useInstancesStore().resetSessionSwitches();
  }

  async function loadModel(instanceId: string | null, alias: string | null, isValid?: () => boolean, options?: { refresh?: boolean }): Promise<boolean> {
    if (!instanceId || !alias) { reset(); return false; }
    const context = contextKey(instanceId, alias);
    if (activeContext !== context) {
      clearModelState();
      awaitingFirstActivityFor = null;
    }
    activeContext = context;
    const revision = (modelScopeRevisions.get(context) ?? 0) + 1;
    modelScopeRevisions.set(context, revision);
    const currentLoad = (): boolean => modelScopeRevisions.get(context) === revision;
    const cacheOwner = cacheUser();
    const cacheToken = cacheOwner
      ? viewCache.captureGenerationToken(cacheOwner, "session-model", instanceId, alias)
      : null;
    modelLoading.value = true;
    modelError.value = "";
    modelErrorSource.value = "";
    let seeded = false;
    try {
      // Never paint a pre-mutation cache while a model change for this exact
      // session is still settling. The authoritative cache is updated by setModel.
      const pendingSet = pendingModelSets.get(context);
      if (pendingSet) {
        await pendingSet;
        if (!currentLoad() || (isValid && !isValid())) return false;
      }
      const user = cacheOwner;
      if (user && !options?.refresh) {
        const snapshot = viewCache.peek<ControlSnapshot>(user, "session-model", instanceId, alias)
          ?? await viewCache.read<ControlSnapshot>(user, "session-model", instanceId, alias);
        if (!currentLoad() || cacheUser() !== user || (isValid && !isValid())) return false;
        if (snapshot) {
          modelSnapshots.value[context] = snapshot;
          if (activeContext === context) applyModelSnapshot(snapshot);
          seeded = true;
        }
      }
      // A remount/session round-trip can request a fresh read while an earlier
      // selection for this same session is still being reconciled. Read only
      // after the latest mutation settles, otherwise the load can publish the
      // pre-mutation model and make the later set response look stale.
      const r = await api.rpc<SessionModelResult>(instanceId, "control.session.model.get", {
        sessionAlias: alias,
        ...(options?.refresh ? { refresh: true } : {}),
      });
      if (!currentLoad() || (isValid && !isValid())) return false;
      if (isErrorPayload(r)) {
        if (!seeded && activeContext === context) clearModelState();
        if (activeContext === context) {
          modelError.value = r.error.message;
          modelErrorSource.value = "load";
        }
        return false;
      }
      const observedModel = typeof r.current === "string" ? r.current : undefined;
      const observedAvailable = Array.isArray(r.available) ? r.available : [];
      recordAuthoritativeModel(context, revision, observedModel);
      cacheModel(cacheOwner, instanceId, alias, { current: observedModel, available: observedAvailable }, cacheToken);
      if (activeContext === context) {
        modelCurrent.value = observedModel;
        modelAvailable.value = observedAvailable;
      }
      return true;
    } catch (error) {
      if (!currentLoad() || (isValid && !isValid())) return false;
      if (activeContext === context) {
        if (!seeded) clearModelState();
        modelError.value = error instanceof Error ? error.message : String(error);
        modelErrorSource.value = "load";
      }
      return false;
    } finally {
      if (activeContext === context && currentLoad()) modelLoading.value = false;
    }
  }

  async function setModel(instanceId: string, alias: string, id: string, options?: { optimistic?: boolean }): Promise<boolean> {
    // Recovery keeps showing the saved model until both native and acpx state agree.
    const context = contextKey(instanceId, alias);
    if (activeContext !== context) clearModelState();
    activeContext = context;
    modelScopeRevisions.set(context, (modelScopeRevisions.get(context) ?? 0) + 1);
    const cacheOwner = cacheUser();
    const ownerGeneration = accountGeneration;
    const cacheToken = cacheOwner
      ? viewCache.captureGenerationToken(cacheOwner, "session-model", instanceId, alias)
      : null;
    const prev = modelCurrent.value;
    const availableAtSet = [...modelAvailable.value];
    const revision = ++requestRevision;
    // This mutation supersedes any in-flight model load for the same UI store.
    // Its stale finally block is intentionally ignored, so clear the spinner now.
    modelLoading.value = false;
    modelError.value = "";
    modelErrorSource.value = "";
    if (options?.optimistic !== false) modelCurrent.value = id;
    const operation = (async (): Promise<boolean> => {
      try {
        const r = await api.rpc<SessionModelSetResult>(instanceId, "control.session.model.set", { sessionAlias: alias, modelId: id });
        if (isErrorPayload(r)) {
          if (isCurrentRequest(context, revision)) {
            modelCurrent.value = rollbackModel(context, prev);
            modelError.value = r.error.message;
            modelErrorSource.value = "set";
            reportModelSwitchFailure(r.error.message);
          }
          return false;
        }
        if (r.pending === true) {
          // The daemon accepted the switch but timed out before it could observe
          // the result; it reconciles in the background. This is not a failure,
          // so keep the chip on the last known model and say so with an info toast.
          const observed = rollbackModel(context, prev);
          if (ownerGeneration === accountGeneration) {
            recordAuthoritativeModel(context, revision, observed);
          }
          cacheModel(cacheOwner, instanceId, alias, { current: observed, available: availableAtSet }, cacheToken);
          if (isCurrentRequest(context, revision)) {
            modelCurrent.value = observed;
            pushToast("info", "chat.modelSetPending");
          }
          return false;
        }
        if (r.ok === false) {
          const observed = r.current === null
            ? undefined
            : typeof r.current === "string" ? r.current : rollbackModel(context, prev);
          if (ownerGeneration === accountGeneration) {
            recordAuthoritativeModel(context, revision, observed);
          }
          cacheModel(cacheOwner, instanceId, alias, { current: observed, available: availableAtSet }, cacheToken);
          if (isCurrentRequest(context, revision)) {
            modelCurrent.value = observed;
            modelError.value = `requested ${id}; authoritative model is ${r.current ?? "unknown"}`;
            modelErrorSource.value = "set";
            reportModelSwitchFailure(
              `requested ${id}; authoritative model is ${r.current ?? "unknown"}`,
            );
          }
          return false;
        }
        const observed = r.current === null
          ? undefined
          : typeof r.current === "string" ? r.current : id;
        if (ownerGeneration === accountGeneration) {
          recordAuthoritativeModel(context, revision, observed);
        }
        cacheModel(cacheOwner, instanceId, alias, { current: observed, available: availableAtSet }, cacheToken);
        if (isCurrentRequest(context, revision)) {
          modelCurrent.value = observed;
        }
        recordEffectiveFromControls(instanceId, alias);
        return true;
      } catch (e) {
        if (isCurrentRequest(context, revision)) {
          modelCurrent.value = rollbackModel(context, prev);
          modelError.value = e instanceof Error ? e.message : String(e);
          modelErrorSource.value = "set";
          reportModelSwitchFailure(e instanceof Error ? e.message : "set-failed");
        }
        return false;
      }
    })();
    const settled = operation.then(() => undefined, () => undefined);
    pendingModelSets.set(context, settled);
    try {
      return await operation;
    } finally {
      if (pendingModelSets.get(context) === settled) {
        pendingModelSets.delete(context);
      }
    }
  }

  async function loadEffort(instanceId: string | null, alias: string | null, isValid?: () => boolean): Promise<boolean> {
    if (!instanceId || !alias) {
      effortActiveContext = null;
      effortRevision += 1;
      effortLoading.value = false;
      clearEffortState();
      awaitingFirstActivityFor = null;
      return false;
    }
    const context = contextKey(instanceId, alias);
    if (effortActiveContext !== context) {
      clearEffortState();
      awaitingFirstActivityFor = null;
    }
    effortActiveContext = context;
    const revision = (effortScopeRevisions.get(context) ?? 0) + 1;
    effortScopeRevisions.set(context, revision);
    const currentLoad = (): boolean => effortScopeRevisions.get(context) === revision;
    const cacheOwner = cacheUser();
    const cacheToken = cacheOwner
      ? viewCache.captureGenerationToken(cacheOwner, "session-effort", instanceId, alias)
      : null;
    effortLoading.value = true;
    let seeded = false;
    try {
      const pendingSet = pendingEffortSets.get(context);
      if (pendingSet) {
        await pendingSet;
        if (!currentLoad() || (isValid && !isValid())) return false;
      }
      const user = cacheOwner;
      if (user) {
        const snapshot = viewCache.peek<ControlSnapshot>(user, "session-effort", instanceId, alias)
          ?? await viewCache.read<ControlSnapshot>(user, "session-effort", instanceId, alias);
        if (!currentLoad() || cacheUser() !== user || (isValid && !isValid())) return false;
        if (snapshot) {
          effortSnapshots.value[context] = snapshot;
          if (effortActiveContext === context) applyEffortSnapshot(snapshot);
          seeded = true;
        }
      }
      const effortResult = await api.rpc<SessionEffortResult>(instanceId, "control.session.effort.get", { sessionAlias: alias });
      if (!currentLoad() || (isValid && !isValid())) return false;
      if (isErrorPayload(effortResult)) {
        effortSnapshots.value[context] = { current: undefined, available: [] };
        if (!seeded && effortActiveContext === context) clearEffortState();
        return false;
      }
      const observedEffort = typeof effortResult.current === "string" ? effortResult.current : undefined;
      const observedAvailable = Array.isArray(effortResult.available) ? effortResult.available : [];
      recordAuthoritativeEffort(context, revision, observedEffort);
      cacheEffort(cacheOwner, instanceId, alias, { current: observedEffort, available: observedAvailable }, cacheToken);
      if (effortActiveContext === context) {
        effortCurrent.value = observedEffort;
        effortAvailable.value = observedAvailable;
      }
      return true;
    } catch {
      if (effortActiveContext === context && currentLoad()) {
        effortSnapshots.value[context] = { current: undefined, available: [] };
      }
      if (!currentLoad() || (isValid && !isValid())) return false;
      if (effortActiveContext === context && !seeded) clearEffortState();
      return false;
    } finally {
      if (effortActiveContext === context && currentLoad()) effortLoading.value = false;
    }
  }

  async function setEffort(instanceId: string, alias: string, effort: string): Promise<boolean> {
    const context = contextKey(instanceId, alias);
    if (effortActiveContext !== context) clearEffortState();
    effortActiveContext = context;
    const cacheOwner = cacheUser();
    const ownerGeneration = accountGeneration;
    const cacheToken = cacheOwner
      ? viewCache.captureGenerationToken(cacheOwner, "session-effort", instanceId, alias)
      : null;
    const previous = authoritativeEfforts.get(context)?.current ?? effortCurrent.value;
    const availableAtSet = [...effortAvailable.value];
    const revision = ++effortRevision;
    effortScopeRevisions.set(context, (effortScopeRevisions.get(context) ?? 0) + 1);
    effortLoading.value = false;
    effortCurrent.value = effort;
    const operation = (async (): Promise<boolean> => {
      try {
        const setResult = await api.rpc<SessionEffortSetResult>(instanceId, "control.session.effort.set", {
          sessionAlias: alias,
          effort,
        });
        if (isErrorPayload(setResult) || setResult.ok === false) {
          if (effortActiveContext === context && effortRevision === revision) {
            let observed = rollbackEffort(context, previous);
            if (!isErrorPayload(setResult) && (setResult.current === null || typeof setResult.current === "string")) {
              observed = setResult.current ?? undefined;
              if (ownerGeneration === accountGeneration) {
                recordAuthoritativeEffort(context, revision, observed);
              }
              cacheEffort(cacheOwner, instanceId, alias, { current: observed, available: availableAtSet }, cacheToken);
            }
            effortCurrent.value = observed;
            reportEffortSwitchFailure(isErrorPayload(setResult) ? setResult.error.message : `requested ${effort} was not applied`);
          }
          return false;
        }
        const observed = typeof setResult.current === "string" ? setResult.current : effort;
        if (ownerGeneration === accountGeneration) {
          recordAuthoritativeEffort(context, revision, observed);
        }
        cacheEffort(cacheOwner, instanceId, alias, { current: observed, available: availableAtSet }, cacheToken);
        if (effortActiveContext === context && effortRevision === revision) effortCurrent.value = observed;
        recordEffectiveFromControls(instanceId, alias);
        return true;
      } catch (error) {
        if (effortActiveContext === context && effortRevision === revision) {
          effortCurrent.value = rollbackEffort(context, previous);
          reportEffortSwitchFailure(error instanceof Error ? error.message : "set-failed");
        }
        return false;
      }
    })();
    const settled = operation.then(() => undefined, () => undefined);
    pendingEffortSets.set(context, settled);
    try {
      return await operation;
    } finally {
      if (pendingEffortSets.get(context) === settled) pendingEffortSets.delete(context);
    }
  }

  function waitForEffortSet(instanceId: string, alias: string): Promise<void> | undefined {
    return pendingEffortSets.get(contextKey(instanceId, alias));
  }

  function isSelectedContext(context: string): boolean {
    return activeContext === context || effortActiveContext === context;
  }

  async function waitForPendingControlMutations(context: string): Promise<void> {
    // Drain to quiescence rather than snapshotting the maps once. A second mutation can
    // start while we are awaiting the first one; passive refresh must not allocate load
    // revisions until the latest model/effort mutations for this context have all settled.
    while (true) {
      const pending = [
        pendingModelSets.get(context),
        pendingEffortSets.get(context),
      ].filter((promise): promise is Promise<void> => promise !== undefined);
      if (pending.length === 0) return;
      await Promise.all(pending);
    }
  }

  async function refreshLiveControls(
    instanceId: string,
    alias: string,
    isValid?: () => boolean,
  ): Promise<boolean> {
    const context = contextKey(instanceId, alias);
    if (!isSelectedContext(context) || (isValid && !isValid())) return false;
    // Passive reads wait for mutations to settle before taking revision ownership.
    await waitForPendingControlMutations(context);
    if (!isSelectedContext(context) || (isValid && !isValid())) return false;
    const results = await Promise.all([
      loadModel(instanceId, alias, isValid),
      loadEffort(instanceId, alias, isValid),
    ]);
    return results.every(Boolean);
  }

  async function refreshReadyControls(instanceId: string, alias: string, transportSession: string): Promise<void> {
    const context = contextKey(instanceId, alias);
    const generation = accountGeneration;
    const isValid = () => generation === accountGeneration
      && activeContext === context && effortActiveContext === context
      && useInstancesStore().findSessionRow(instanceId, alias)?.transportSession === transportSession;
    if (!isValid()) return;
    const key = JSON.stringify([generation, context, transportSession]);
    const pending = pendingReadyRefreshes.get(key);
    if (pending) return pending;
    const operation = (async () => {
      // Readiness is explicit; an empty successful catalog means unsupported, not pending.
      // Only failed reads retry, at most three attempts, and never across a new incarnation.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) {
          const delay = Promise.withResolvers<void>();
          setTimeout(delay.resolve, attempt * 500);
          await delay.promise;
        }
        if (!isValid()) return;
        if (await refreshLiveControls(instanceId, alias, isValid)) return;
      }
    })();
    pendingReadyRefreshes.set(key, operation);
    try {
      await operation;
    } finally {
      if (pendingReadyRefreshes.get(key) === operation) pendingReadyRefreshes.delete(key);
    }
  }

  /**
   * Turn lifecycle bridge for controls that ACP can mutate while a prompt is running.
   * We deliberately refresh once on the first live activity (not once per token/chunk),
   * then once on finish. A reconnect state-snapshot with an active selected turn also
   * refreshes immediately because turn-started may have been missed while offline.
   */
  async function applyLiveEvent(event: WebServerEvent): Promise<void> {
    if (event.kind === "state-snapshot") {
      const activeTurn = event.turns.find((turn) =>
        isSelectedContext(contextKey(event.instanceId, turn.sessionAlias)),
      );
      if (!activeTurn) {
        if (awaitingFirstActivityFor?.startsWith(`${event.instanceId}\u0000`)) {
          awaitingFirstActivityFor = null;
        }
        return;
      }
      awaitingFirstActivityFor = null;
      await refreshLiveControls(event.instanceId, activeTurn.sessionAlias);
      return;
    }

    if (event.kind !== "control-event") return;
    const e = event.event;
    const applySnapshot = (alias: string, snapshot: {
      consumedRevision?: number;
      pendingSwitch?: SwitchIntentDto;
      effectiveTarget?: SwitchTargetDto;
    }): void => {
      useInstancesStore().applySessionSwitchSnapshot(event.instanceId, alias, snapshot);
      syncEffectiveTarget(event.instanceId, alias);
    };
    if (e.type === "sessions-changed") {
      if (e.sessionAlias) {
        applySnapshot(e.sessionAlias, {
          ...(e.consumedRevision !== undefined ? { consumedRevision: e.consumedRevision } : {}),
          ...(e.pendingSwitch ? { pendingSwitch: e.pendingSwitch } : {}),
          ...(e.effectiveTarget ? { effectiveTarget: e.effectiveTarget } : {}),
        });
      }
      if (e.readySessionAlias && e.readyTransportSession) {
        await refreshReadyControls(event.instanceId, e.readySessionAlias, e.readyTransportSession);
      }
      return;
    }
    if (!("sessionAlias" in e) || typeof e.sessionAlias !== "string") return;
    const alias = e.sessionAlias;
    const context = contextKey(event.instanceId, alias);
    const selected = isSelectedContext(context);

    if (e.type === "session-agent-switch") {
      applySnapshot(alias, {
        ...(e.consumedRevision !== undefined ? { consumedRevision: e.consumedRevision } : {}),
        effectiveTarget: e.agentSwitch.toTarget,
      });
      if (selected) await refreshLiveControls(event.instanceId, alias);
      return;
    }

    if (e.type === "turn-started") {
      if (selected) awaitingFirstActivityFor = context;
      return;
    }

    if (e.type === "turn-finished") {
      applySnapshot(alias, {
        ...(e.consumedRevision !== undefined ? { consumedRevision: e.consumedRevision } : {}),
        ...(e.pendingSwitch ? { pendingSwitch: e.pendingSwitch } : {}),
        ...(e.effectiveTarget ? { effectiveTarget: e.effectiveTarget } : {}),
      });
      if (selected) {
        if (awaitingFirstActivityFor === context) awaitingFirstActivityFor = null;
        await refreshLiveControls(event.instanceId, alias);
      }
      return;
    }
    if (!selected) return;

    if (LIVE_CONTROL_ACTIVITY_TYPES.has(e.type) && awaitingFirstActivityFor === context) {
      awaitingFirstActivityFor = null;
      await refreshLiveControls(event.instanceId, alias);
    }
  }

  const unsubscribeWebEvents = subscribeWebEvents((event) => { void applyLiveEvent(event); });
  onScopeDispose(unsubscribeWebEvents);

  const auth = useAuthStore();
  watch(() => auth.account?.username ?? null, () => resetForAccountChange(), { flush: "sync" });

  return {
    modelCurrent, modelAvailable, modelLoading, modelError, modelErrorSource, dismissModelError,
    reset, loadModel, setModel, setSessionSwitch, cancelSessionSwitch, sessionPendingSwitch,
    modelStateFor, effortStateFor, sessionEffectiveTarget, hasControlSnapshots,
    effortCurrent, effortAvailable, effortLoading, loadEffort, setEffort, waitForEffortSet,
    applyLiveEvent,
  };
});

function reportModelSwitchFailure(detail: string): void {
  // Keep command lines and captured output out of the compact composer UI. They remain
  // available in browser diagnostics while the user sees the app's standard toast.
  console.error("[relay-web] model switch failed", detail);
  pushToast("error", "chat.modelSetFailed");
}

function reportEffortSwitchFailure(detail: string): void {
  console.error("[relay-web] effort switch failed", detail);
  pushToast("error", "chat.effortSetFailed");
}