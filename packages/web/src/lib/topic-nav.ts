import { shallowReactive } from "vue";
import type { ThreadScope } from "../thread/store";

export interface ForkOrigin {
  scope: ThreadScope;
  title: string;
  throughSeq?: number;
}

const origins = shallowReactive<Record<string, ForkOrigin>>({});

function key(scope: ThreadScope, namespace = ""): string {
  return `${namespace}\u0000${scope.instanceId}\u0000${scope.threadId}`;
}

/** Remember the source of a fork just opened in this browser session. */
export function rememberForkOrigin(scope: ThreadScope, origin: ForkOrigin, namespace = ""): void {
  origins[key(scope, namespace)] = origin;
}

export function forkOriginFor(scope: ThreadScope, namespace = ""): ForkOrigin | undefined {
  return origins[key(scope, namespace)];
}

export function forgetForkOrigin(scope: ThreadScope, namespace = ""): void {
  delete origins[key(scope, namespace)];
}
