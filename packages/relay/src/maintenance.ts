import type { AccountStore } from "./stores/accounts.js";
import type { InstanceStore } from "./stores/instances.js";

export interface MaintenanceStores {
  accounts: AccountStore;
  instances: InstanceStore;
}

export interface MaintenanceOptions {
  now?: () => Date;
}

export interface MaintenanceSummary {
  sessionsDeleted: number;
  pairingTokensDeleted: number;
  inviteCodesDeleted: number;
}

/** Expired sessions, pairing tokens and invite codes are the hub's only GC work. */
export function runMaintenance(stores: MaintenanceStores, opts: MaintenanceOptions = {}): MaintenanceSummary {
  const now = (opts.now ?? (() => new Date()))();
  return {
    sessionsDeleted: stores.accounts.pruneExpired(now),
    pairingTokensDeleted: stores.instances.prunePairingTokens(now),
    inviteCodesDeleted: stores.accounts.pruneInviteCodes(now),
  };
}

export function startMaintenanceLoop(
  stores: MaintenanceStores,
  opts: MaintenanceOptions,
  intervalMs: number,
  onError?: (err: unknown) => void,
): () => void {
  const timer = setInterval(() => {
    try {
      runMaintenance(stores, opts);
    } catch (err) {
      onError?.(err);
    }
  }, intervalMs);
  if (typeof timer === "object" && timer && "unref" in timer) (timer as { unref: () => void }).unref();
  return () => clearInterval(timer);
}
