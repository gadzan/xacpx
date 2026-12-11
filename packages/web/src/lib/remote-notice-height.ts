/**
 * Height of the "being controlled" notice, published as a CSS variable so the
 * narrow-desktop side panels can dock below it instead of under the topbar.
 *
 * No lease (or a zero measurement) removes the variable, and the panels fall
 * back to their plain `3.25rem` dock. A measured height adds on top of that.
 */
export const REMOTE_CONTROL_NOTICE_HEIGHT_VAR = "--remote-control-notice-height";

/** Plain dock offset of the narrow-desktop side panels, in px at 16px root. */
export const REMOTE_CONTROL_NOTICE_BASE_DOCK_PX = 52;

/** Sidebar dock top in px for a measured notice height (0 = no notice). */
export function remoteNoticeDockTopPx(noticeHeightPx: number): number {
  return REMOTE_CONTROL_NOTICE_BASE_DOCK_PX + Math.max(0, Math.round(noticeHeightPx));
}

/** Write the measured notice height onto `target`; 0 clears it back to the base dock. */
export function publishRemoteNoticeHeight(target: HTMLElement, heightPx: number): void {
  const height = Math.max(0, Math.round(heightPx));
  if (height > 0) target.style.setProperty(REMOTE_CONTROL_NOTICE_HEIGHT_VAR, `${height}px`);
  else target.style.removeProperty(REMOTE_CONTROL_NOTICE_HEIGHT_VAR);
}
