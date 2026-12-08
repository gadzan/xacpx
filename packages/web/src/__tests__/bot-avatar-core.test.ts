import { describe, expect, it } from "vitest";
import { BOT_AVATAR_COLORS, BOT_AVATAR_EXPRESSIONS, BOT_AVATAR_SHAPES, type CharacterAvatarConfig } from "../lib/bot-avatar/types";
import { AVATAR_EXPRESSIONS, EYE_CENTER_PULL, EYE_SCALE_H, EYE_SCALE_W, EYE_SPREAD } from "../lib/bot-avatar/catalog";
import { avatarTransition, blinkRhythmFor, BLINK_INTERVAL_MAX, BLINK_INTERVAL_MIN, createBlinkRhythm, DEFAULT_BLINK_RHYTHM, sampleAvatar, sampleTransition, shouldCelebrate } from "../lib/bot-avatar/core";
import { eyePoses, radiusAtAngle } from "../lib/bot-avatar/geometry";
import type { BotAvatarState } from "../lib/bot-avatar-state";

const config: CharacterAvatarConfig = { version: 1, kind: "character", shape: "nuage", color: "violet", expression: "curieux", motion: "auto" };
const states: BotAvatarState[] = ["idle", "queued", "working", "streaming", "waiting", "completed", "failed", "cancelled", "indeterminate", "offline", "retired"];

describe("avatar geometry and deterministic sampling", () => {
  it("keeps all fitted default expressions inside their chosen silhouette", () => {
    for (const shape of BOT_AVATAR_SHAPES) for (const expression of BOT_AVATAR_EXPRESSIONS) {
      const pose = sampleAvatar({ config: { ...config, shape, expression }, state: "idle", motion: false }, 0);
      for (const eye of pose.eyes) for (const x of [-eye.w / 2, eye.w / 2]) for (const y of [-eye.h / 2, eye.h / 2]) {
        const px = eye.x + eye.a * x + eye.c * y, py = eye.y + eye.b * x + eye.d * y;
        expect(Math.hypot(px, py)).toBeLessThan(radiusAtAngle(pose.radii, Math.atan2(py, px)) * 34);
      }
    }
  });
  it("keeps every fitted eye corner inside the 0.83 safety radius for all colours, shapes and expressions", () => {
    expect([BOT_AVATAR_COLORS.length, BOT_AVATAR_SHAPES.length, BOT_AVATAR_EXPRESSIONS.length]).toEqual([12, 8, 16]);
    let checked = 0;
    for (const color of BOT_AVATAR_COLORS) for (const shape of BOT_AVATAR_SHAPES) for (const expression of BOT_AVATAR_EXPRESSIONS) {
      const pose = sampleAvatar({ config: { ...config, color, shape, expression }, state: "idle", motion: false }, 0);
      for (const eye of pose.eyes) for (const x of [-eye.w / 2, eye.w / 2]) for (const y of [-eye.h / 2, eye.h / 2]) {
        const px = eye.x + eye.a * x + eye.c * y, py = eye.y + eye.b * x + eye.d * y;
        expect(Math.hypot(px, py)).toBeLessThanOrEqual(radiusAtAngle(pose.radii, Math.atan2(py, px)) * 34 * 0.83 + 1e-9);
        checked++;
      }
    }
    expect(checked).toBe(12 * 8 * 16 * 2 * 4);
  });
  it("keeps drifting, working and streaming eyes inside the silhouette so the clip never cuts them", () => {
    for (const shape of BOT_AVATAR_SHAPES) for (const expression of BOT_AVATAR_EXPRESSIONS) for (const state of ["idle", "working", "streaming"] as const) {
      for (let t = 0; t < 12; t += 0.37) {
        const pose = sampleAvatar({ config: { ...config, shape, expression }, state, motion: true }, t, { x: Math.sin(t), y: Math.cos(t) });
        for (const eye of pose.eyes) for (const x of [-eye.w / 2, eye.w / 2]) for (const y of [-eye.h / 2, eye.h / 2]) {
          const px = eye.x + eye.a * x + eye.c * y, py = eye.y + eye.b * x + eye.d * y;
          expect(Math.hypot(px, py)).toBeLessThan(radiusAtAngle(pose.radii, Math.atan2(py, px)) * 34 * Math.min(pose.sx, pose.sy));
        }
      }
    }
  });
  it("draws bigger eyes pulled toward the centre with the shared scale and placement constants", () => {
    const expression = AVATAR_EXPRESSIONS.neutre;
    const pose = sampleAvatar({ config: { ...config, shape: "cercle", expression: "neutre" }, state: "idle", motion: false }, 0);
    const raw = eyePoses(expression.gaze, expression.split);
    const fit = pose.eyes[0].w / (expression.eyes[0].w * 34 * EYE_SCALE_W);
    expect(fit).toBeGreaterThan(0);
    expect(fit).toBeLessThanOrEqual(1);
    expect(pose.eyes[0].h).toBeCloseTo(expression.eyes[0].h * 34 * fit * EYE_SCALE_H, 9);
    const mx = (raw[0].x + raw[1].x) / 2 * 34 * fit, my = (raw[0].y + raw[1].y) / 2 * 34 * fit;
    for (const i of [0, 1] as const) {
      expect(pose.eyes[i].x).toBeCloseTo(mx * EYE_CENTER_PULL + (raw[i].x * 34 * fit - mx) * EYE_SPREAD, 9);
      expect(pose.eyes[i].y).toBeCloseTo(my * EYE_CENTER_PULL + (raw[i].y * 34 * fit - my) * EYE_SPREAD, 9);
    }
    const mid = Math.hypot((pose.eyes[0].x + pose.eyes[1].x) / 2, (pose.eyes[0].y + pose.eyes[1].y) / 2);
    expect(mid).toBeCloseTo(Math.hypot(mx, my) * EYE_CENTER_PULL, 9);
  });
  it("freezes preview samples and static states independent of time and pointer", () => {
    for (const state of states) {
      const target = { config, state, motion: false, celebrate: true };
      expect(sampleAvatar(target, 800, { x: 1, y: -1 })).toEqual(sampleAvatar(target, 0));
    }
    for (const state of ["waiting", "failed", "cancelled", "indeterminate", "offline", "retired"] as const) {
      expect(sampleAvatar({ config, state, motion: true }, 50)).toEqual(sampleAvatar({ config, state, motion: true }, 0));
    }
  });
  it("continues blinking after an hour and a day of visible idle time", () => {
    const target = { config, state: "idle" as const, motion: true };
    for (const start of [3600, 86400]) {
      const open = sampleAvatar(target, start + 1.2).eyes[0];
      const closed = sampleAvatar(target, start + 1.48).eyes[0];
      expect(Math.hypot(closed.b, closed.d)).toBeLessThan(Math.hypot(open.b, open.d) * 0.25);
    }
  });
  it("gives every avatar its own blink rhythm between the shortest and longest interval", () => {
    const target = { config, state: "idle" as const, motion: true };
    const starts = (rhythm: { seed: number; first: number }) => {
      const times: number[] = [];
      let previous = 1;
      for (let t = 0; t < 120; t += 0.01) {
        const open = sampleAvatar({ ...target, blink: rhythm }, t).eyes[0];
        const closed = sampleAvatar({ ...target, blink: rhythm }, t + 0.08).eyes[0];
        const shutting = Math.hypot(closed.b, closed.d) < Math.hypot(open.b, open.d) * 0.8;
        if (shutting && !previous) times.push(t);
        previous = shutting ? 1 : 0;
      }
      return times;
    };
    const rhythms = Array.from({ length: 8 }, () => createBlinkRhythm());
    for (const rhythm of rhythms) {
      const times = starts(rhythm);
      expect(times.length).toBeGreaterThan(1);
      for (let i = 1; i < times.length; i += 1) {
        const gap = times[i]! - times[i - 1]!;
        expect(gap).toBeGreaterThanOrEqual(BLINK_INTERVAL_MIN - 0.2);
        expect(gap).toBeLessThanOrEqual(BLINK_INTERVAL_MAX + 0.2);
      }
    }
    // Two avatars drawing different rhythms must not blink in step: their first blinks
    // land at different times, so the sidebar reads as many faces, not one metronome.
    const firsts = new Set(rhythms.map((rhythm) => starts(rhythm)[0]?.toFixed(1)));
    expect(firsts.size).toBeGreaterThan(1);
    // A rhythm is stable: the same seed always produces the same schedule.
    const rhythm = rhythms[0]!;
    expect(starts({ ...rhythm })).toEqual(starts({ ...rhythm }));
    // The fallback rhythm keeps the historical schedule, so tests and frozen previews
    // stay reproducible instead of blinking differently on every run.
    expect(DEFAULT_BLINK_RHYTHM.first).toBeCloseTo(1.4, 6);
  });
  it("keeps one Bot's blink rhythm across remounts and gives different Bots different rhythms", () => {
    const target = { config, state: "idle" as const, motion: true };
    const firstBlink = (key: string) => {
      const rhythm = blinkRhythmFor(key);
      for (let t = 0; t < 40; t += 0.01) {
        const open = sampleAvatar({ ...target, blink: rhythm }, t).eyes[0];
        const closed = sampleAvatar({ ...target, blink: rhythm }, t + 0.08).eyes[0];
        if (Math.hypot(closed.b, closed.d) < Math.hypot(open.b, open.d) * 0.8) return t;
      }
      return -1;
    };
    // Same Bot, same rhythm: its sidebar row and its conversation header stay one character.
    expect(blinkRhythmFor("inst-1:bot-1")).toEqual(blinkRhythmFor("inst-1:bot-1"));
    expect(firstBlink("inst-1:bot-1")).toBe(firstBlink("inst-1:bot-1"));
    // Different Bots, different rhythms: the sidebar reads as many faces, not one metronome.
    const keys = ["inst-1:bot-1", "inst-1:bot-2", "inst-1:bot-3", "inst-1:bot-4", "inst-2:bot-1"];
    for (const key of keys) {
      expect(blinkRhythmFor(key)).not.toEqual(blinkRhythmFor("inst-9:bot-9"));
    }
    expect(new Set(keys.map(firstBlink)).size).toBeGreaterThan(1);
  });
  it("makes working, streaming, queued and observed completion distinct controlled poses", () => {
    const idle = sampleAvatar({ config, state: "idle", motion: true }, 0.35);
    for (const state of ["working", "streaming", "queued"] as const) {
      expect(sampleAvatar({ config, state, motion: true }, 0.35)).not.toEqual(idle);
    }
    const completed = { config, state: "completed" as const, motion: true };
    expect(sampleAvatar({ ...completed, celebrate: true }, 0.35)).not.toEqual(sampleAvatar(completed, 0.35));
    expect(sampleAvatar({ ...completed, celebrate: true }, 2)).toEqual(sampleAvatar(completed, 2));
  });
  it("reads while working: a rhythmic gaze sweep the still and idle poses never make", () => {
    const working = { config, state: "working" as const, motion: true };
    const still = { config, state: "working" as const, motion: false };
    const gazeX = (target: { config: CharacterAvatarConfig; state: BotAvatarState; motion: boolean }, t: number) => {
      const pose = sampleAvatar(target, t);
      return (pose.eyes[0].x + pose.eyes[1].x) / 2;
    };
    const samples = (target: { config: CharacterAvatarConfig; state: BotAvatarState; motion: boolean }) =>
      Array.from({ length: 40 }, (_, i) => gazeX(target, i * 0.06));
    const span = (values: number[]) => Math.max(...values) - Math.min(...values);

    const workingSpan = span(samples(working));
    const idleSpan = span(samples({ config, state: "idle", motion: true }));
    expect(workingSpan).toBeGreaterThan(0.8);
    expect(workingSpan).toBeGreaterThan(idleSpan);
    // Frozen (motion off, static, reduced motion) keeps the calm attentive pose.
    expect(span(samples(still))).toBe(0);
    // The sweep is rhythmic, not noise: one period later the gaze is back where it was
    // (the couple of degrees the vertical focus settles by never move it sideways).
    const period = 2.4;
    expect(Math.abs(gazeX(working, 0.7) - gazeX(working, 0.7 + period))).toBeLessThan(0.01);
    expect(Math.abs(gazeX(working, 4.3) - gazeX(working, 4.3 + period * 2))).toBeLessThan(0.01);
  });
  it("breathes and bobs while working, and holds perfectly still otherwise", () => {
    const working = { config, state: "working" as const, motion: true };
    const poses = Array.from({ length: 24 }, (_, i) => sampleAvatar(working, i * 0.11));
    const lifts = poses.map((pose) => Number(pose.dy.toFixed(2)));
    expect(new Set(lifts).size).toBeGreaterThan(4);
    expect(Math.max(...lifts)).toBeGreaterThan(0.4);
    expect(Math.min(...lifts)).toBeLessThan(-0.4);
    // The breathing squashes the body with it, so the whole character moves as one.
    expect(Math.min(...poses.map((pose) => pose.sy))).toBeLessThan(0.99);
    expect(Math.max(...poses.map((pose) => pose.sx))).toBeGreaterThan(1.01);

    for (const state of states) {
      const still = sampleAvatar({ config, state, motion: false }, 3.2);
      expect(still.dy).toBe(0);
      expect(still.sx).toBe(1);
      expect(still.sy).toBe(1);
    }
    // Streaming keeps its own fast flick instead of the working breath.
    const streaming = Array.from({ length: 12 }, (_, i) => sampleAvatar({ config, state: "streaming", motion: true }, i * 0.1));
    expect(Math.max(...streaming.map((pose) => Math.abs(pose.dy)))).toBe(0);
  });
});

describe("avatar interrupted transitions", () => {
  it("starts every rapid update at the displayed mixed pose, not an old source or target", () => {
    const initial = sampleAvatar({ config, state: "idle", motion: true }, 1.5);
    const first = avatarTransition(initial, { config: { ...config, shape: "triangle", expression: "effraye" }, state: "working", motion: true }, 1.5);
    const displayed = sampleTransition(first, 1.59, { x: 0.3, y: -0.2 });
    const secondConfig = { ...config, shape: "capsule" as const, expression: "hilare" as const };
    const second = avatarTransition(displayed, { config: secondConfig, state: "streaming", motion: true }, 1.59);
    expect(sampleTransition(second, 1.59)).toEqual(displayed);
    secondConfig.color = "rouge";
    expect(sampleTransition(second, 3).color).toEqual([139, 92, 246]);
    const after = sampleTransition(second, 1.590001);
    expect(Math.abs(after.eyes[0].x - displayed.eyes[0].x)).toBeLessThan(0.001);
    expect(Math.abs(after.radii[0]! - displayed.radii[0]!)).toBeLessThan(0.001);
  });
  it("celebrates only observed active-to-completed transitions within a nonempty activity identity", () => {
    for (const previous of ["queued", "working", "streaming", "waiting"] as const) expect(shouldCelebrate(previous, "completed", "run-a", "run-a")).toBe(true);
    for (const previous of ["idle", "offline", "completed", "failed", "cancelled", "indeterminate", "retired"] as const) expect(shouldCelebrate(previous, "completed", "run-a", "run-a")).toBe(false);
    expect(shouldCelebrate("working", "completed", "run-a", "run-b")).toBe(false);
    expect(shouldCelebrate("working", "completed", undefined, undefined)).toBe(false);
  });
});
