import { ref } from "vue";
import type { WorkbenchState } from "../thread/plugin-ui";

/**
 * One recommended action shown next to the composer. A registration is only
 * data: the host owns the chip, so built-in and third-party providers look and
 * behave identically and unregistering cannot leave a stray button behind.
 */
export interface QuickActionRegistration {
  /** Stable identity. A higher-priority registration with the same id replaces this one. */
  id: string;
  label: string;
  /** Exact text written into the composer when the chip is clicked. */
  text: string;
  description?: string;
  keywords?: readonly string[];
  /** Higher values sort first; ties keep the earlier registration first. */
  priority?: number;
  /** Receives the live workbench state; a throwing predicate hides only this action. */
  when?: (state: WorkbenchState) => boolean;
}

export interface QuickActionEntry extends QuickActionRegistration {
  pluginId: string;
  order: number;
}

/** A single composer row stays calm; overflow belongs in the Command Palette. */
export const QUICK_ACTION_LIMIT = 6;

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
      keywords: registration.keywords ? [...registration.keywords] : undefined,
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

  /** Chips for the current workbench state, deduplicated by id. */
  list(state: WorkbenchState): QuickActionEntry[] {
    const winners = new Map<string, QuickActionEntry>();
    for (const entry of this.entries) {
      if (!this.visible(entry, state)) continue;
      const current = winners.get(entry.id);
      if (!current || this.precedence(entry, current) < 0) winners.set(entry.id, entry);
    }
    return [...winners.values()]
      .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.order - right.order)
      .slice(0, QUICK_ACTION_LIMIT);
  }

  ownerOf(id: string, state: WorkbenchState): string | undefined {
    return this.list(state).find((entry) => entry.id === id)?.pluginId;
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
