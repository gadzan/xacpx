import { describe, expect, it } from "vitest";
import {
  TOPOLOGY_MAX_NODES,
  invitationActive,
  invitationExpiry,
  topologyLayout,
} from "../settings/agent-net-view-model";

describe("Agent Net view model", () => {
  it("keeps the ring readable for few peers and grows it for more", () => {
    const three = topologyLayout(3);
    const six = topologyLayout(6);
    expect(three.width).toBeGreaterThanOrEqual(260);
    expect(three.cx).toBe(three.width / 2);
    expect(six.cx).toBe(six.width / 2);
    // More peers never shrink the ring or the readable gaps around it.
    expect(six.rx).toBeGreaterThanOrEqual(three.rx);
    expect(six.ry).toBeGreaterThanOrEqual(three.ry);
    expect(six.height).toBeGreaterThanOrEqual(three.height);
  });

  it("never lets neighbouring node rings overlap, and keeps a lone peer off the hub", () => {
    for (let count = 1; count <= TOPOLOGY_MAX_NODES; count += 1) {
      const { cx, cy, rx, ry } = topologyLayout(count);
      const points = Array.from({ length: count }, (_, index) => {
        const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
        return { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
      });
      // A single peer must not collapse onto the hub: 18px hub ring + 13px node
      // ring means anything under ~31px draws one circle over the other.
      for (const point of points) {
        expect(Math.hypot(point.x - cx, point.y - cy)).toBeGreaterThanOrEqual(35);
      }
      if (count === 1) continue;
      let min = Infinity;
      for (let i = 0; i < points.length; i += 1) {
        const a = points[i]!;
        const b = points[(i + 1) % points.length]!;
        min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y));
      }
      // Each ring is 26px across plus an 8px breathing gap.
      expect(min).toBeGreaterThanOrEqual(34);
    }
  });

  it("caps the drawn peers at a readable count", () => {
    expect(TOPOLOGY_MAX_NODES).toBe(6);
  });

  it("describes invitation expiry without inventing a date", () => {
    const now = Date.parse("2026-12-23T00:00:00.000Z");
    expect(invitationExpiry({}, now)).toEqual({ kind: "none" });
    expect(invitationExpiry({ expiresAt: "2026-12-22T00:00:00.000Z" }, now)).toEqual({ kind: "expired" });
    expect(invitationExpiry({ expiresAt: "2026-12-23T05:00:00.000Z" }, now)).toEqual({ kind: "hours", hours: 5 });
    expect(invitationExpiry({ expiresAt: "2026-12-26T00:00:00.000Z" }, now)).toEqual({
      kind: "date",
      at: Date.parse("2026-12-26T00:00:00.000Z"),
    });
  });

  it("hides revoked and expired invitations from the active list", () => {
    const now = Date.parse("2026-12-23T00:00:00.000Z");
    expect(invitationActive({ expiresAt: "2026-12-31T00:00:00.000Z" }, now)).toBe(true);
    expect(invitationActive({ expiresAt: "2026-12-31T00:00:00.000Z", revokedAt: "2026-12-23T00:00:00.000Z" }, now)).toBe(false);
    expect(invitationActive({ revoked: true }, now)).toBe(false);
    expect(invitationActive({ expiresAt: "2026-12-22T00:00:00.000Z" }, now)).toBe(false);
  });
});
