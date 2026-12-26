import { describe, expect, it } from "bun:test";

import {
  routeAutoReview,
  clampAutoReviewTimeoutMs,
  autoReviewRetryBudgetMs,
  AUTO_REVIEW_GUARD_SLACK_MS,
  type AcpReviewerPort,
} from "../../../../../src/bridge/engine/runtime/auto-review-router";
import type { DirectAutoReviewConfig } from "../../../../../src/bridge/engine/runtime/auto-review-direct";

// AUTO-013 PR-2 router contract (AUTO-003 §6 T1-T6): direct-first, bounded
// retries with backoff, quota/config degrade without retry, hard total
// guard against abort-ignoring transports, late results discarded.
// Dispatch overrides the older matrix on attempt count: total attempts <= 3.

const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };

class FakeClock {
  t = 0;
  timers: Array<{ at: number; r: () => void }> = [];
  sleeps: number[] = [];
  now = () => this.t;
  sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    return new Promise((r) => this.timers.push({ at: this.t + ms, r }));
  };
  async drive<T>(p: Promise<T>): Promise<T> {
    let done = false;
    void p.then(() => { done = true; }, () => { done = true; });
    for (let i = 0; i < 200 && !done; i++) {
      await flush();
      if (done) break;
      if (this.timers.length === 0) throw new Error("fake clock stuck: no timers, promise unsettled");
      const next = Math.min(...this.timers.map((x) => x.at));
      this.t = Math.max(this.t, next);
      const due = this.timers.filter((x) => x.at <= this.t);
      this.timers = this.timers.filter((x) => x.at > this.t);
      for (const d of due) d.r();
    }
    if (!done) throw new Error("fake clock drive exceeded iterations");
    return p;
  }
}

const directConfig: DirectAutoReviewConfig = {
  enabled: true,
  transport: "openai-chat",
  baseUrl: "https://api.example.test",
  model: "m1",
  apiKey: "test-key",
  timeoutMs: 1_000,
};

function response(status: number, payload?: unknown): Response {
  return { status, json: async () => payload } as Response;
}
function decisionPayload(verdict: string, extra: Record<string, unknown> = {}): unknown {
  return { choices: [{ message: { content: JSON.stringify({ verdict, ...extra }) } }] };
}
function neverSignal(): AbortSignal { return new AbortController().signal; }

describe("timeout clamp + retry budget", () => {
  it("clamps to [1000, 30000] with 12000 default", () => {
    expect(clampAutoReviewTimeoutMs(undefined)).toBe(12_000);
    expect(clampAutoReviewTimeoutMs(5)).toBe(1_000);
    expect(clampAutoReviewTimeoutMs(999_999)).toBe(30_000);
    expect(clampAutoReviewTimeoutMs(2_500.4)).toBe(2_500);
  });
  it("budget = timeout*attempts + backoff sum", () => {
    expect(autoReviewRetryBudgetMs(1_000)).toBe(3_300);
    expect(AUTO_REVIEW_GUARD_SLACK_MS).toBe(1_000);
  });
});

describe("routeAutoReview T1-T6", () => {
  it("T1: hung first attempt times out, second attempt decides (direct)", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchFn = (() => {
      calls++;
      return calls === 1 ? new Promise<Response>(() => {}) : Promise.resolve(response(200, decisionPayload("allow")));
    }) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(out).toEqual({ kind: "decision", decision: { verdict: "allow" }, route: "direct", attempts: 2 });
    expect(calls).toBe(2);
  });

  it("T2: transient failures retry at most 3 attempts with 100/200ms backoff, then ACP", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchFn = (() => { calls++; return Promise.resolve(response(500, {})); }) as typeof fetch;
    const acp: AcpReviewerPort = { review: async () => '{"verdict":"ask"}' };
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, acpReviewer: acp, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(calls).toBe(3);
    expect(clock.sleeps.filter((ms) => ms === 100 || ms === 200)).toEqual([100, 200]);
    expect(out.kind).toBe("decision");
    if (out.kind === "decision") { expect(out.route).toBe("acp"); expect(out.attempts).toBe(4); }
  });

  it("quota 402/429: no retry, degrades immediately, unavailable=quota_exhausted", async () => {
    for (const status of [402, 429]) {
      const clock = new FakeClock();
      let calls = 0;
      const fetchFn = (() => { calls++; return Promise.resolve(response(status, {})); }) as typeof fetch;
      const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
      expect(calls, `status ${status}`).toBe(1);
      expect(out.kind).toBe("unavailable");
      if (out.kind === "unavailable") {
        expect(out.unavailableReason).toBe("quota_exhausted");
        expect(out.decision).toMatchObject({ verdict: "ask", unavailable: true, unavailableReason: "quota_exhausted" });
      }
    }
  });

  it("auth 401/403: no retry, unavailable=configuration_unavailable", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchFn = (() => { calls++; return Promise.resolve(response(401, {})); }) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(calls).toBe(1);
    expect(out.kind === "unavailable" && out.unavailableReason).toBe("configuration_unavailable");
  });

  it("T3: everything unavailable -> ask + unavailable flag, never a silent allow", async () => {
    const clock = new FakeClock();
    const fetchFn = (() => Promise.resolve(response(503, {}))) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(out.kind).toBe("unavailable");
    if (out.kind === "unavailable") {
      // Persistent 5xx is neither quota nor config nor a timeout:
      // it degrades to the generic no-available-model reason.
      expect(out.unavailableReason).toBe("no_available_model");
      expect(out.decision.verdict).toBe("ask");
      expect(out.decision.unavailable).toBe(true);
    }
    const none = await routeAutoReview("p", neverSignal(), {});
    expect(none).toMatchObject({ kind: "unavailable", unavailableReason: "no_available_model", attempts: 0 });
  });

  it("T4: late allow after attempt timeout is discarded; the live verdict wins", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchFn = (() => {
      calls++;
      if (calls === 1) {
        return clock.sleep(1_500).then(() => response(200, decisionPayload("allow")));
      }
      return Promise.resolve(response(200, decisionPayload("block", { reason: "out of scope" })));
    }) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(calls).toBe(2);
    expect(out.kind).toBe("decision");
    if (out.kind === "decision") expect(out.decision.verdict).toBe("block");
  });

  it("T5: abort-ignoring transport is stopped by the total guard (budget + slack)", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchFn = (() => { calls++; return new Promise<Response>(() => {}); }) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(calls).toBe(3);
    expect(out.kind).toBe("unavailable");
    expect(clock.t).toBeLessThanOrEqual(autoReviewRetryBudgetMs(1_000) + AUTO_REVIEW_GUARD_SLACK_MS + 1_000);
  });

  it("T6: owner abort stops the chain — no new attempt starts", async () => {
    const clock = new FakeClock();
    const controller = new AbortController();
    let calls = 0;
    const fetchFn = (() => { calls++; return new Promise<Response>(() => {}); }) as typeof fetch;
    const pending = routeAutoReview("p", controller.signal, { directConfig, fetchFn, sleep: clock.sleep, now: clock.now });
    await flush();
    controller.abort();
    const out = await clock.drive(pending);
    expect(calls).toBe(1);
    expect(out.kind).toBe("unavailable");
    if (out.kind === "unavailable") expect(out.decision.verdict).toBe("ask");
  });

  it("malformed direct reply is transient-retried; oversized ACP reply is malformed", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchFn = (() => {
      calls++;
      return Promise.resolve(calls === 1
        ? response(200, { choices: [{ message: { content: "not json at all" } }] })
        : response(200, decisionPayload("ask")));
    }) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), { directConfig, fetchFn, sleep: clock.sleep, now: clock.now }));
    expect(out.kind).toBe("decision");
    if (out.kind === "decision") expect(out.attempts).toBe(2);

    const clock2 = new FakeClock();
    let acpCalls = 0;
    const acp: AcpReviewerPort = {
      review: async () => { acpCalls++; return acpCalls === 1 ? "x".repeat(2_000) : '{"verdict":"block"}'; },
    };
    const out2 = await clock2.drive(routeAutoReview("p", neverSignal(), { acpReviewer: acp, sleep: clock2.sleep, now: clock2.now }));
    expect(out2.kind).toBe("decision");
    if (out2.kind === "decision") { expect(out2.route).toBe("acp"); expect(out2.decision.verdict).toBe("block"); }
  });

  it(" anthropic wire shape parses the same decision", async () => {
    const clock = new FakeClock();
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = ((url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Promise.resolve(response(200, { content: [{ type: "text", text: '{"verdict":"allow"}' }] }));
    }) as typeof fetch;
    const out = await clock.drive(routeAutoReview("p", neverSignal(), {
      directConfig: { ...directConfig, transport: "anthropic", baseUrl: "https://api.anthropic.example.test/" },
      fetchFn, sleep: clock.sleep, now: clock.now,
    }));
    expect(seen[0]?.url).toBe("https://api.anthropic.example.test/v1/messages");
    expect((seen[0]?.init.headers as Record<string, string>)["x-api-key"]).toBe("test-key");
    expect(out.kind).toBe("decision");
  });
});
