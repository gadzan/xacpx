import type { Component } from "vue";
import type { RightSidebarTabKind } from "./types";

/**
 * One body renderer for a tab kind.
 *
 * Bodies are registered here instead of being imported by the workbench shell,
 * so a plugin-owned surface can be swapped or removed without editing the shell;
 * `pluginId` in the kind metadata decides whether it is allowed to render.
 */
export interface RightSidebarBodyRegistration {
  kind: RightSidebarTabKind;
  component: Component;
}

const bodies = new Map<RightSidebarTabKind, Component>();

/** Register (or replace) the body component for one tab kind. */
export function registerRightSidebarBody(registration: RightSidebarBodyRegistration): void {
  bodies.set(registration.kind, registration.component);
}

export function unregisterRightSidebarBody(kind: RightSidebarTabKind): void {
  bodies.delete(kind);
}

export function rightSidebarBodyFor(kind: RightSidebarTabKind): Component | undefined {
  return bodies.get(kind);
}

/** Every kind that has a registered body, in registration order. */
export function listRightSidebarBodies(): RightSidebarTabKind[] {
  return [...bodies.keys()];
}

/**
 * Kinds whose body stays a kernel primitive, so the workbench shell may import
 * them directly. Everything else must come from this registry; that is what the
 * G-S4 import-graph guard enforces.
 */
export const KERNEL_RESIDENT_BODY_KINDS: ReadonlySet<RightSidebarTabKind> = new Set<RightSidebarTabKind>([
  // Review and side chat read/fork the conversation itself; the microkernel
  // keeps both even in the E0 empty shell, so nothing can gate them away.
  "review",
  "side-chat",
]);
