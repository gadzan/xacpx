import { ref } from "vue";
import type { WorkbenchState } from "../thread/plugin-ui";

/**
 * One recommended action shown next to the composer. A registration is only
 * data: the host owns the chip, so built-in and third-party providers look and
 * behave identically and unregistering cannot leave a stray button behind.
 */
export interface QuickActionRegistration {
  /** Stable identity. A higher-priority registration wins the chip by default. */
  id: string;
  label: string;
  /** Exact text written into the composer when the chip is clicked. */
  text: string;
  description?: string;
  /** Higher values sort first; ties keep the earlier registration first. */
  priority?: number;
  /** Receives the live workbench state; a throwing predicate hides only this action. */
  when?: (state: WorkbenchState) => boolean;
}

export interface QuickActionEntry extends QuickActionRegistration {
  pluginId: string;
  order: number;
}

/** A single composer row stays calm; overflow is simply not rendered. */
export const QUICK_ACTION_LIMIT = 6;

/**
 * The implementation the user picked for one action in one thread.
 * `fallback` is the ordinary winner (highest priority); naming an owner pins
 * that exact implementation while it is registered.
 */
export type QuickActionChoice = "fallback" | { pluginId: string };

/** Owner id given to the official built-in activation. */
export const OFFICIAL_QUICK_ACTION_OWNER = "xacpx.quick-actions-ui";

const CHOICE_PREFIX = "xacpx.composer.choice:";

function choiceKey(namespace: string, draftKey: string): string {
  return `${CHOICE_PREFIX}${encodeURIComponent(namespace)}.${draftKey}`;
}

function isChoice(value: unknown): value is QuickActionChoice {
  if (value === "fallback") return true;
  return (
    typeof value === "object"
    && value !== null
    && typeof (value as { pluginId?: unknown }).pluginId === "string"
    && (value as { pluginId: string }).pluginId.length > 0
  );
}

/** Read this thread's saved implementation choices; corrupt data reads as none. */
export function readQuickActionChoices(namespace: string, draftKey: string | undefined): Record<string, QuickActionChoice> {
  if (!draftKey) return {};
  try {
    const raw = localStorage.getItem(choiceKey(namespace, draftKey));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const choices: Record<string, QuickActionChoice> = {};
    for (const [id, choice] of Object.entries(parsed as Record<string, unknown>)) {
      if (isChoice(choice)) choices[id] = choice;
    }
    return choices;
  } catch {
    return {};
  }
}

/** Persist only well-formed choices; the "fallback" marker deliberately rides along. */
export function writeQuickActionChoices(namespace: string, draftKey: string | undefined, choices: Readonly<Record<string, QuickActionChoice>>): void {
  if (!draftKey) return;
  try {
    const key = choiceKey(namespace, draftKey);
    const kept = Object.fromEntries(Object.entries(choices).filter(([, choice]) => isChoice(choice)));
    if (Object.keys(kept).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(kept));
  } catch { /* storage may be blocked */ }
}

/**
 * Drop choices whose named owner is no longer registered. The chip then reverts
 * to the live priority winner and nothing is dispatched on the user's behalf.
 */
export function reconcileQuickActionChoices(
  choices: Readonly<Record<string, QuickActionChoice>>,
  providers: Readonly<Record<string, readonly { pluginId: string }[]>>,
  fallbackOwner: Readonly<Record<string, string | undefined>>,
): Record<string, QuickActionChoice> {
  const next: Record<string, QuickActionChoice> = {};
  for (const [id, choice] of Object.entries(choices)) {
    const ids = providers[id] ?? [];
    if (ids.length === 0) continue;
    if (choice === "fallback") {
      if (fallbackOwner[id] && ids.some((entry) => entry.pluginId === fallbackOwner[id])) next[id] = choice;
      continue;
    }
    if (ids.some((entry) => entry.pluginId === choice.pluginId)) next[id] = choice;
  }
  return next;
}

/**
 * Reactive registry of composer quick actions. Every provider — the official
 * built-in activation and any third-party plugin — registers through this one
 * table, so replacement is a priority decision rather than a special case.
 */
export class QuickActionRegistry {
  readonly revision = ref(0);
  private entries: QuickActionEntry[] = [];
  private nextOrder = 0;

  register(ownerId: string, registration: QuickActionRegistration, priority = 0): () => void {
    if (!ownerId || !registration?.id || !registration.label || typeof registration.text !== "string") {
      return () => {};
    }
    // Re-registering the same id from the same owner replaces the previous
    // entry, so a hot reload cannot stack two chips.
    this.entries = this.entries.filter((entry) => !(entry.pluginId === ownerId && entry.id === registration.id));
    const entry: QuickActionEntry = {
      ...registration,
      pluginId: ownerId,
      priority: registration.priority ?? priority,
      order: ++this.nextOrder,
    };
    this.entries = [...this.entries, entry];
    this.revision.value += 1;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.entries = this.entries.filter((candidate) => candidate !== entry);
      this.revision.value += 1;
    };
  }

  /**
   * Every visible implementation of one action, best first. The provider chooser
   * reads this; an empty result means there is nothing to choose between.
   */
  providers(id: string, state: WorkbenchState): QuickActionEntry[] {
    return this.entries
      .filter((entry) => entry.id === id && this.visible(entry, state))
      .sort((left, right) => this.precedence(left, right) || left.order - right.order);
  }

  /** Ids that offer more than one visible implementation right now. */
  contestedIds(state: WorkbenchState): string[] {
    const counts = new Map<string, number>();
    for (const entry of this.entries) {
      if (!this.visible(entry, state)) continue;
      counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
    }
    return [...counts].filter(([, count]) => count > 1).map(([id]) => id);
  }

  /**
   * Chips for the current workbench state, deduplicated by id.
   *
   * Without `choices` the winner is the highest priority registration. A choice
   * pins one owner while it is still registered and visible; once that owner is
   * gone the chip quietly reverts to the priority winner.
   */
  list(state: WorkbenchState, choices?: Readonly<Record<string, QuickActionChoice>>): QuickActionEntry[] {
    const winners = new Map<string, QuickActionEntry>();
    for (const entry of this.entries) {
      if (!this.visible(entry, state)) continue;
      const current = winners.get(entry.id);
      if (!current || this.precedence(entry, current) < 0) winners.set(entry.id, entry);
    }
    if (choices) {
      for (const [id, choice] of Object.entries(choices)) {
        if (choice === "fallback") continue;
        const picked = this.providers(id, state).find((entry) => entry.pluginId === choice.pluginId);
        if (picked) winners.set(id, picked);
      }
    }
    return [...winners.values()]
      .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.order - right.order)
      .slice(0, QUICK_ACTION_LIMIT);
  }

  /** Negative when `candidate` should replace `current`. */
  private precedence(candidate: QuickActionEntry, current: QuickActionEntry): number {
    const priority = (candidate.priority ?? 0) - (current.priority ?? 0);
    if (priority !== 0) return -priority;
    return current.order - candidate.order;
  }

  private visible(entry: QuickActionEntry, state: WorkbenchState): boolean {
    if (!entry.when) return true;
    try {
      return entry.when(state) === true;
    } catch (error) {
      console.warn(`quick action ${entry.pluginId}/${entry.id} predicate failed`, error);
      return false;
    }
  }
}
