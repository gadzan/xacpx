import { createECDH } from "node:crypto";

export interface VapidConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/**
 * Only endpoints on known, standards-based push services are accepted.
 * The hub POSTes to each stored endpoint from its own network context —
 * accepting arbitrary HTTPS URLs would hand every account a blind server-side
 * POST primitive (SSRF).
 *
 * Allowed providers:
 * - Google FCM: fcm.googleapis.com, fcm.notifications.google.com
 * - Apple APNs: *.push.apple.com (Safari on macOS, iOS/iPadOS Home Screen Web Apps)
 */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") return false;
    // Push services should only be reachable over normal HTTPS (implicit or 443).
    if (url.port !== "" && url.port !== "443") return false;

    if (
      url.hostname === "fcm.googleapis.com" ||
      url.hostname === "fcm.notifications.google.com"
    ) {
      return true;
    }

    // Apple officially requires allowing any subdomain of push.apple.com.
    if (url.hostname.endsWith(".push.apple.com")) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

export function generateVapidKeys(): VapidConfig {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    subject: "mailto:you@example.com",
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: ecdh.getPrivateKey().toString("base64url"),
  };
}

export function vapidFromEnv(env: Record<string, string | undefined>): VapidConfig | null {
  const subject = env.XACPX_RELAY_VAPID_SUBJECT;
  const publicKey = env.XACPX_RELAY_VAPID_PUBLIC_KEY;
  const privateKey = env.XACPX_RELAY_VAPID_PRIVATE_KEY;
  if (!subject || !publicKey || !privateKey) return null;
  return { subject, publicKey, privateKey };
}

/**
 * Validate a VAPID config eagerly. `web-push` only rejects malformed keys at
 * first use, which would surface as an unhandled rejection inside the
 * fire-and-forget fan-out — the exact failure mode this module must prevent.
 * Returns null for configs that cannot work.
 */
// Mirrors web-push's own validation so an accepted config is one the library
// will actually accept at send time — not just a lookalike.
const STRICT_B64URL = /^[A-Za-z0-9_-]+$/;

export function validateVapidConfig(config: VapidConfig | null): VapidConfig | null {
  if (!config) return null;
  // web-push does `new URL(subject)`: only absolute mailto:/https: URLs pass.
  try {
    const u = new URL(config.subject);
    if (u.protocol !== "mailto:" && u.protocol !== "https:") return null;
  } catch {
    return null;
  }
  // Keys must be STRICT URL-safe base64 (web-push rejects '+'/'/'/'='), then
  // decode to exact P-256 material sizes: public = uncompressed point (65
  // bytes), private = scalar (32 bytes). Node's decoder is lenient about
  // garbage like '!' — strict alphabet + decoded length together close that.
  const b64urlOk = (v: string) => STRICT_B64URL.test(v);
  const b64url = (v: string) => v.replace(/-/g, "+").replace(/_/g, "/");
  if (!b64urlOk(config.publicKey) || !b64urlOk(config.privateKey)) return null;
  if (config.publicKey.length !== 87 || config.privateKey.length !== 43) return null;
  try {
    const pkBytes = Buffer.from(b64url(config.publicKey), "base64");
    const skBytes = Buffer.from(b64url(config.privateKey), "base64");
    if (pkBytes.length !== 65 || pkBytes[0] !== 0x04 || skBytes.length !== 32) return null;
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    ecdh.computeSecret(pkBytes);
  } catch {
    return null;
  }
  return config;
}
