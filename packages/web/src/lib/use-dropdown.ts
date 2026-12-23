import { onBeforeUnmount, onMounted, reactive, ref, nextTick } from "vue";
import type { Component, Ref } from "vue";

// ── shared dropdown behaviour (relay-web redesign §F) ──────────────────────
// One composable drives every dropdown: an outside pointerdown closes, Esc
// closes and returns focus to the trigger, ↑↓/Home/End/Enter/Space navigate and
// select, selecting closes, and only one dropdown is open at a time (module
// registry below). Panels share one visual style — see DropdownPanel.vue.

/** One row of a dropdown. `selected` shows the trailing accent check. */
export interface DropdownRow {
  value: string;
  label: string;
  icon?: Component;
  disabled?: boolean;
  danger?: boolean;
  /** Secondary line (e.g. a workspace path): middle-ellipsized, full value on `title`. */
  sub?: string;
  /** Trailing muted note (e.g. "not installed"); on mobile it is the weak hint. */
  hint?: string;
  /** Render the label in the mono face (model ids, branches). */
  mono?: boolean;
  /** Selected row: trailing accent ✓ + font-medium (never a tinted row). */
  selected?: boolean;
  /** Multi-select rows keep the panel open after activation. */
  keepOpen?: boolean;
  /** Render a hairline divider above this row (desktop panel only). */
  separatorBefore?: boolean;
  testId?: string;
}
export interface DropdownGroup {
  label?: string;
  rows: DropdownRow[];
}

export interface DropdownController {
  open: boolean;
  /** Index into the panel's visible rows; -1 = none. */
  highlight: number;
  /** The trigger element, so Esc can return focus to it. */
  trigger: HTMLElement | null;
  toggle(): void;
  openMenu(): void;
  /** `focusTrigger` is set only for keyboard-driven closes (Esc). */
  closeMenu(options?: { focusTrigger?: boolean }): void;
  /** Registered by DropdownPanel while open: how many rows are navigable and
   *  what activating row `i` does. Disabled rows are excluded from `count`. */
  setNav(count: number, onSelect: (index: number) => void): void;
  /** Optional: jump the highlight to the next row whose label starts with a key
   *  (only fires when no search field owns the keyboard). */
  firstLetterJump?: (ch: string) => void;
}

// Module-level "only one open at a time": opening a dropdown closes whatever
// was open before it. The stored closer never returns focus — the newly opened
// trigger owns focus by then.
let activeClose: (() => void) | null = null;
// Keyboard ownership: the most recently opened floating layer handles keys, so
// a dropdown's row menu (ContextMenu) doesn't double-move highlights.
let keyboardOwner: object | null = null;

/** Claim document-level key handling for a floating layer (dropdown, row menu). */
export function claimKeyboard(owner: object | null): void {
  keyboardOwner = owner;
}

/** Release the claim, but only while `owner` still holds it. */
export function releaseKeyboard(owner: object): void {
  if (keyboardOwner === owner) keyboardOwner = null;
}

export function useDropdown(): DropdownController {
  const nav = { count: 0, onSelect: (_i: number) => {} };
  const closer = (): void => dd.closeMenu();
  const dd = reactive<DropdownController>({
    open: false,
    highlight: -1,
    trigger: null,
    toggle() {
      if (dd.open) dd.closeMenu();
      else dd.openMenu();
    },
    openMenu() {
      if (dd.open) return;
      if (activeClose !== closer) activeClose?.();
      activeClose = closer;
      claimKeyboard(dd);
      dd.open = true;
    },
    closeMenu(options) {
      if (!dd.open) return;
      dd.open = false;
      dd.highlight = -1;
      armedOutside = false;
      if (activeClose === closer) activeClose = null;
      releaseKeyboard(dd);
      if (options?.focusTrigger) dd.trigger?.focus();
    },
    setNav(count, onSelect) {
      nav.count = count;
      nav.onSelect = onSelect;
    },
  });

  function step(from: number, dir: 1 | -1): number {
    const n = nav.count;
    if (!n) return -1;
    let i = from < 0 ? (dir === 1 ? -1 : 0) : from;
    for (let guard = 0; guard < n; guard++) {
      i = (i + dir + n) % n;
      if (i >= 0) return i;
    }
    return from;
  }

  // Set by a Tab keydown so the focusin that follows can close the desktop panel
  // when keyboard focus leaves trigger + panel (pointer focus changes are left alone).
  let tabbing = false;

  // Mask isolation (below lg only). The sheet's backdrop covers the page, so an
  // outside tap must close on its CLICK, never on its pointerdown: closing on
  // pointerdown unmounts the scrim before that sequence's click dispatches, and
  // the click then lands on whatever the close uncovered (a Bot row, the New
  // button). The pointerdown only arms; the click closes this menu and leaves
  // the backdrop's own handler to close the sheet, so one sequence closes one
  // layer. A drag or a cancelled gesture disarms, so no later independent click
  // is ever lost. The desktop popover has no scrim, so it keeps closing on
  // pointerdown and the same click still reaches the control behind it.
  let armedOutside = false;
  let downX = 0;
  let downY = 0;
  const DRAG_PX = 10;

  function isOwn(t: Element | null): boolean {
    return !!t && (!!dd.trigger?.contains(t) || !!t.closest?.("[data-dd-panel]"));
  }

  function onKeydown(e: KeyboardEvent): void {
    tabbing = e.key === "Tab";
    if (!dd.open) return;
    // Another floating layer (e.g. a row's ContextMenu) owns the keyboard.
    if (keyboardOwner && keyboardOwner !== dd) return;
    const inTextField = e.target instanceof HTMLElement &&
      (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA");
    // A text field inside the panel owns its editing keys while the panel offers
    // nothing to navigate (the split picker's search box): Home/End and the
    // arrows must move the caret, not the highlight. Once rows are registered,
    // the arrows navigate as they do in a search-backed list.
    const fieldOwnsKeys = inTextField && nav.count === 0;
    switch (e.key) {
      case "ArrowDown": if (fieldOwnsKeys) break; e.preventDefault(); dd.highlight = step(dd.highlight, 1); break;
      case "ArrowUp": if (fieldOwnsKeys) break; e.preventDefault(); dd.highlight = step(dd.highlight, -1); break;
      case "Home": if (fieldOwnsKeys) break; e.preventDefault(); dd.highlight = nav.count ? 0 : -1; break;
      case "End": if (fieldOwnsKeys) break; e.preventDefault(); dd.highlight = nav.count - 1; break;
      case "Enter":
        // Enter inside a text field with nothing navigable belongs to the field
        // (e.g. the row rename form); otherwise it selects the highlight.
        if (!inTextField || nav.count > 0) {
          e.preventDefault();
          if (dd.highlight >= 0) nav.onSelect(dd.highlight);
        }
        break;
      case " ":
        if (inTextField) break; // typing a space in the search field
        e.preventDefault();
        if (dd.highlight >= 0) nav.onSelect(dd.highlight);
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        dd.closeMenu({ focusTrigger: true });
        break;
      default:
        // First-letter jump when no search field owns the keyboard.
        if (inTextField || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) break;
        if (dd.firstLetterJump) dd.firstLetterJump(e.key);
        break;
    }
  }

  function onOutsidePointerDown(e: PointerEvent): void {
    if (!dd.open) return;
    const target = e.target as Element | null;
    // The trigger and the panel keep it open; so does any floating layer the
    // panel owns (a row's ContextMenu), found via the shared marker attribute.
    if (isOwn(target)) {
      armedOutside = false;
      return;
    }
    if (typeof window !== "undefined" && window.innerWidth >= 1024) {
      armedOutside = false;
      // Outside click closes WITHOUT stealing focus back to the trigger.
      dd.closeMenu();
      return;
    }
    armedOutside = true;
    downX = e.clientX;
    downY = e.clientY;
  }

  function onPointerUp(e: PointerEvent): void {
    // A drag that ends far from where it started (scroll, swipe, grabber drag)
    // never produces a tap click: disarm so a later independent click is not
    // mistaken for this sequence's.
    if (!armedOutside) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > DRAG_PX) armedOutside = false;
  }

  function onPointerCancel(): void {
    // The platform took the gesture, so no click is coming.
    armedOutside = false;
  }

  function onClick(e: MouseEvent): void {
    if (!dd.open || !armedOutside) return;
    armedOutside = false;
    if (isOwn(e.target as Element | null)) return;
    dd.closeMenu();
  }

  function onFocusIn(e: FocusEvent): void {
    const viaTab = tabbing;
    tabbing = false;
    if (!dd.open || !viaTab || !dd.trigger) return;
    // Desktop popover only; the <lg MobileSheet manages its own focus.
    if (typeof window !== "undefined" && window.innerWidth < 1024) return;
    const target = e.target as Element | null;
    if (target && (dd.trigger.contains(target) || target.closest?.("[data-dd-panel]"))) return;
    dd.closeMenu();
  }

  onMounted(() => {
    // Capture phase: run before bubbling document listeners (useModalA11y), so its
    // Escape sees defaultPrevented regardless of which component mounted first,
    // and so the sheet's click-to-close resolves before the tap reaches anything.
    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("focusin", onFocusIn, true);
  });
  onBeforeUnmount(() => {
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("pointerdown", onOutsidePointerDown, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("pointercancel", onPointerCancel, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("focusin", onFocusIn, true);
    // Only release what this instance holds; another open dropdown keeps its claim.
    if (activeClose === closer) activeClose = null;
    releaseKeyboard(dd);
  });

  return dd;
}

/** The `lg` breakpoint as JS, shared so every dropdown switches to MobileSheet
 *  together (keep in sync with the Tailwind `lg` breakpoint). Reads innerWidth
 *  rather than matchMedia: jsdom and older WebViews report no media support. */
export function useIsMobile(): Ref<boolean> {
  const isMobile = ref(typeof window !== "undefined" && window.innerWidth < 1024);
  function sync(): void { isMobile.value = window.innerWidth < 1024; }
  onMounted(() => window.addEventListener("resize", sync));
  onBeforeUnmount(() => window.removeEventListener("resize", sync));
  return isMobile;
}

/** Dismiss a composer completion menu on an outside pointerdown.
 *
 *  Composer completions are not dropdowns: the textarea keeps focus and owns
 *  `aria-activedescendant`, and the menu opens from the typed text rather than
 *  from a trigger click. So this borrows only useDropdown's outside-click half
 *  — a pointerdown outside `root` (the composer card) and outside any surface
 *  marked `data-completion-surface` (the popover, or the mobile sheet) closes the
 *  menu without moving focus. Escape and the row keys stay in the composer, which
 *  already routes them through `completionKey`.
 */
export function useCompletionDismiss(
  root: Ref<HTMLElement | null>,
  isOpen: () => boolean,
  dismiss: () => void,
): void {
  function onPointerDown(e: PointerEvent): void {
    if (!isOpen()) return;
    const target = e.target as Element | null;
    if (!target) return;
    if (root.value?.contains(target)) return;
    if (target.closest?.("[data-completion-surface]")) return;
    dismiss();
  }
  onMounted(() => document.addEventListener("pointerdown", onPointerDown, true));
  onBeforeUnmount(() => document.removeEventListener("pointerdown", onPointerDown, true));
}

/** Focus a node after the DOM settles (panel open → search field). */
export function focusSoon(el: HTMLElement | null | undefined): void {
  if (!el) return;
  void nextTick(() => el.focus());
}

/** Where a floating panel can actually be drawn. */
export interface DropdownPlacement {
  /** Open above the trigger (there is no room below it). */
  upward: boolean;
  /** Pixel cap for the panel, or null when the space is roomy (or unmeasurable). */
  maxHeight: number | null;
  /** Left edge of the usable horizontal band (clipping ancestors ∩ viewport). */
  clipLeft: number;
  /** Right edge of the usable horizontal band. */
  clipRight: number;
  /** Usable width: `clipRight - clipLeft`. */
  availWidth: number;
}

/** Horizontal alignment of a panel against its trigger. */
export type DropdownHorizontalAlign = "start" | "end";

/**
 * Pure horizontal placement for a dropdown panel (UX-016 §5).
 *
 * Given the trigger box, the usable band `[clipLeft, clipRight]`, the trigger
 * width, the content's natural width (`desiredWidth`, already at least the
 * trigger width), and the component's minimum/cap widths, decide which width
 * the panel takes and how far it shifts from the trigger's left edge so both
 * panel edges land inside the band. `minWidth`/`maxWidth` are the component's
 * standalone limits; each is clamped to the band so a narrow clip area (a
 * dialog on a 320px phone) degrades to the band instead of overflowing it.
 */
export interface DropdownHorizontalInput {
  triggerLeft: number;
  triggerWidth: number;
  clipLeft: number;
  clipRight: number;
  minWidth: number;
  maxWidth: number;
  desiredWidth?: number;
  /**
   * Caller-chosen anchoring. `"end"` right-aligns the panel to the trigger
   * (bottom-end/top-end placements) and still pins to `clipLeft` when the
   * end-aligned panel would spill past the left clip edge, so a preferred
   * alignment can never bypass left-edge clipping. `"start"` (default)
   * left-aligns and flips to `"end"` only when the panel would spill right.
   */
  preferredAlign?: DropdownHorizontalAlign;
}

export interface DropdownHorizontalPlacement {
  /** Panel edges stay inside `[clipLeft, clipRight]` whenever the band allows. */
  width: number;
  /** `start` aligns the panel's left edge with the trigger's; `end` its right. */
  align: DropdownHorizontalAlign;
  /** Signed shift from the trigger's left edge (0 for a plain `start` panel). */
  offsetX: number;
  /**
   * The resolved cap applied to the panel. Never below `width`: a trigger
   * wider than the component cap keeps its own width, so the cap the panel
   * actually wears is `max(min(maxWidth, availWidth), width)`.
   */
  maxWidth: number;
  minWidth: number;
  clipLeft: number;
  clipRight: number;
  availWidth: number;
}

export function computeDropdownHorizontalPlacement(
  input: DropdownHorizontalInput,
): DropdownHorizontalPlacement {
  const clipLeft = input.clipLeft;
  const clipRight = input.clipRight;
  const availWidth = Math.max(0, clipRight - clipLeft);
  const minWidth = Math.min(Math.max(0, input.minWidth), availWidth);
  const maxWidth = Math.min(Math.max(0, input.maxWidth), availWidth);
  const triggerRight = input.triggerLeft + input.triggerWidth;
  // The panel is at least the trigger and the component minimum, and never
  // wider than the clip band. When the content's natural width is wider than
  // the component cap (a long model id under `w-max`), the cap is what keeps
  // the panel inside the band — a wider `desiredWidth` alone must never be
  // allowed to push a panel edge past the clip edge.
  // A trigger wider than the component cap keeps its own width (the
  // ThreadSwitchControl panel case): the cap governs how far *content*
  // growth may push the panel, never a shrink below the trigger.
  const desired = Math.min(
    Math.max(input.triggerWidth, minWidth, input.desiredWidth ?? 0),
    Math.max(maxWidth, minWidth, input.triggerWidth),
  );
  const width = Math.max(minWidth, desired);
  const cappedWidth = Math.max(maxWidth, width);
  let align: DropdownHorizontalAlign = "start";
  let offsetX = 0;
  if (input.preferredAlign === "end") {
    align = "end";
    offsetX = input.triggerWidth - width;
    if (triggerRight - width < clipLeft) {
      // End-anchored but too wide for the band from here: pin to the left edge.
      offsetX = clipLeft - input.triggerLeft;
    }
  } else if (input.triggerLeft + width > clipRight) {
    // Left-aligned would spill past the right edge: right-align instead.
    align = "end";
    offsetX = input.triggerWidth - width;
    if (triggerRight - width < clipLeft) {
      // Even end-aligned spills left (the trigger hugs the left edge and the
      // band is narrower than the panel): pin to the left clip edge.
      offsetX = clipLeft - input.triggerLeft;
    }
  }
  return { width, align, offsetX, maxWidth: cappedWidth, minWidth, clipLeft, clipRight, availWidth };
}

// A panel may be as tall as the shared `max-h-80`, and never collapses below the
// height of a few rows — a cap under that would be a worse answer than a flip.
const PANEL_MAX_HEIGHT = 320;
const PANEL_MIN_HEIGHT = 140;
const VIEWPORT_GAP = 8;
/** Below this much room, a bottom-anchored panel is worth flipping instead. */
const FLIP_BELOW = 220;

/**
 * Fit a popover between the trigger and the edges of the box that will clip it.
 *
 * A dropdown rendered inside a scrollable dialog form used to open downward no
 * matter what, so a field near the footer pushed its list under the footer and
 * the form's `overflow-y-auto` cut it in half. This measures the trigger against
 * the nearest clipping ancestors (crossed with the viewport) and reports whether
 * the panel should flip upward plus the height it may occupy.
 *
 * jsdom reports zeroed rects, so this returns the neutral answer there — callers
 * keep their CSS defaults and the unit tests see exactly the markup they did
 * before.
 */
export function measureDropdownPlacement(
  trigger: HTMLElement | null | undefined,
  placement: "bottom" | "bottom-end" | "top" | "top-end" = "bottom",
): DropdownPlacement {
  const explicitTop = placement === "top" || placement === "top-end";
  const neutral: DropdownPlacement = {
    upward: explicitTop,
    maxHeight: null,
    clipLeft: VIEWPORT_GAP,
    clipRight: typeof window !== "undefined" ? window.innerWidth - VIEWPORT_GAP : 0,
    availWidth: typeof window !== "undefined" ? Math.max(0, window.innerWidth - VIEWPORT_GAP * 2) : 0,
  };
  if (!trigger || typeof window === "undefined") return neutral;
  const rect = trigger.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return neutral;

  // Every clipping ancestor narrows the window, so intersect them all (a form
  // inside a dialog inside the viewport). `overflow-*` on one axis clips both
  // axes, so one pass narrows the vertical and the horizontal band alike.
  let clipTop = VIEWPORT_GAP;
  let clipBottom = window.innerHeight - VIEWPORT_GAP;
  let clipLeft = VIEWPORT_GAP;
  let clipRight = window.innerWidth - VIEWPORT_GAP;
  for (let el = trigger.parentElement; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    const clips = [cs.overflowX, cs.overflowY].some((v) => v !== "visible");
    if (!clips) continue;
    const box = el.getBoundingClientRect();
    if (box.height === 0) continue;
    clipTop = Math.max(clipTop, box.top);
    clipBottom = Math.min(clipBottom, box.bottom);
    clipLeft = Math.max(clipLeft, box.left);
    clipRight = Math.min(clipRight, box.right);
  }

  const spaceBelow = clipBottom - rect.bottom - VIEWPORT_GAP;
  const spaceAbove = rect.top - clipTop - VIEWPORT_GAP;
  // An explicit top placement is the caller's call; otherwise flip only when
  // below is both short and worse than above.
  const upward = explicitTop || (spaceBelow < FLIP_BELOW && spaceAbove > spaceBelow);
  const space = Math.floor(upward ? spaceAbove : spaceBelow);
  const maxHeight = space < PANEL_MAX_HEIGHT ? Math.max(PANEL_MIN_HEIGHT, space) : null;
  return { upward, maxHeight, clipLeft, clipRight, availWidth: Math.max(0, clipRight - clipLeft) };
}
