import type { VitePWAOptions } from "vite-plugin-pwa";

// Single source of truth for the PWA config so vite.config.ts and the drift
// test (src/__tests__/pwa.test.ts) assert against the SAME object — no
// regex-matching of config source text.
//
// This is a WS-backed live console: the goal is installability (home screen /
// standalone window) and instant repeat loads via app-shell precache, NOT
// offline data. Live data still needs the WS reconnect.
export const pwaOptions: Partial<VitePWAOptions> = {
  // A new shell is prepared in the background, but the open workbench stays on
  // the bundle it is already using until the user chooses to reload.
  registerType: "prompt",
  // We register explicitly in main.ts so registration order is predictable.
  injectRegister: false,
  includeAssets: ["favicon.ico", "icon.svg", "mask-icon.svg", "apple-touch-icon-180x180.png"],
  manifest: {
    name: "XACPX HUB",
    short_name: "XACPX",
    description:
      "Self-hosted relay dashboard for xacpx — remote-control acpx sessions.",
    lang: "en",
    theme_color: "#0E0F12",
    background_color: "#0E0F12",
    display: "standalone",
    orientation: "any",
    start_url: "/",
    scope: "/",
    // Only "any" (default) icons — no maskable. A maskable icon makes iOS treat
    // the tile as adaptive and shrink it into the safe zone with a light margin,
    // which showed up as a white border on the Home Screen icon. The icons are
    // already opaque, full-bleed tiles, so every launcher renders them
    // edge-to-edge (this mirrors how the HAPI PWA ships icons).
    icons: [
      { src: "pwa-64x64.png", sizes: "64x64", type: "image/png" },
      { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
      { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
    ],
  },
  workbox: {
    globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
    // App is an SPA: serve cached index.html for client-side routes, but NEVER
    // shadow the relay hub's API / WebSocket endpoints (including the desktop
    // binary upgrades — serving HTML there would break the noVNC handshake).
    navigateFallback: "/index.html",
    navigateFallbackDenylist: [/^\/api/, /^\/ws/, /^\/desktop\/(observe|instance)/],
    // Push handlers live in a classic-script island injected into the generated
    // SW: generateSW owns precaching; importScripts keeps our handlers unbundled.
    importScripts: ["/push-sw.js"],
    // Deliberately do not enable skipWaiting/clientsClaim here. The new worker
    // must stay waiting so an open tab is never silently taken over or reloaded.
    // Bundled font weights + main chunk can exceed the 2 MiB default.
    maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
  },
  // Keep the service worker out of `vite dev` to avoid stale-cache surprises.
  devOptions: { enabled: false },
};
