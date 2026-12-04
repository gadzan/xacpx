/**
 * Channel Kit — media primitives.
 *
 * The implementation is core-owned: plugins and core must save, retain and
 * resolve the same media paths, and an outbound path check that disagreed with
 * the core writer would either reject a file core just wrote or admit one core
 * would never have produced. Re-exporting keeps a single authority.
 */
export * from "../media-store.js";
export * from "../outbound-media-safety.js";
