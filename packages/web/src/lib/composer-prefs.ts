export const COMPOSER_EXPANDED_KEY = "xacpx.composer." + "expanded.v1";
export const COMPOSER_HEIGHT_KEY = "xacpx.composer." + "height.v1";

export const COMPOSER_MIN_HEIGHT = 86;
export const COMPOSER_MAX_HEIGHT = 520;
export const COMPOSER_DEFAULT_HEIGHT = 104;
export const COMPOSER_EXPANDED_HEIGHT = 220;

/** Content-driven auto-grow ceilings (textarea box, px). Kept as helpers so tests can
 *  assert the clamp without a layout engine. */
export const COMPOSER_AUTOGROW_DESKTOP_CAP = 260;
export const COMPOSER_AUTOGROW_MOBILE_CAP = 180;

export function composerAutogrowCap(isMobile: boolean, viewportHeight?: number): number {
  const cap = isMobile ? COMPOSER_AUTOGROW_MOBILE_CAP : COMPOSER_AUTOGROW_DESKTOP_CAP;
  const viewportShare = isMobile ? 0.34 : 0.38;
  if (!viewportHeight || viewportHeight <= 0) return cap;
  return Math.max(80, Math.min(cap, Math.round(viewportHeight * viewportShare)));
}

export function clampComposerHeight(value: number, viewportHeight?: number): number {
  const viewportMax = viewportHeight && viewportHeight > 0
    ? Math.max(COMPOSER_MIN_HEIGHT, Math.min(COMPOSER_MAX_HEIGHT, Math.round(viewportHeight * 0.6)))
    : COMPOSER_MAX_HEIGHT;
  if (!Number.isFinite(value)) return COMPOSER_DEFAULT_HEIGHT;
  return Math.max(COMPOSER_MIN_HEIGHT, Math.min(viewportMax, Math.round(value)));
}

export function readComposerExpanded(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(COMPOSER_EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeComposerExpanded(expanded: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COMPOSER_EXPANDED_KEY, expanded ? "1" : "0");
  } catch {
    // Preference persistence is best-effort.
  }
}

export function readComposerHeight(): number | undefined {
  if (typeof localStorage === "undefined") return undefined;
  try {
    const raw = localStorage.getItem(COMPOSER_HEIGHT_KEY);
    if (!raw) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? clampComposerHeight(value) : undefined;
  } catch {
    return undefined;
  }
}

export function writeComposerHeight(value: number): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COMPOSER_HEIGHT_KEY, String(clampComposerHeight(value)));
  } catch {
    // Preference persistence is best-effort.
  }
}
