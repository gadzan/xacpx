import { expect, test } from "bun:test";
import { normalizeAcpElicitationForm } from "../../../../../src/interactions/elicitation-schema";
import {
  buildInteractionElicitationRequest,
  isAgentInteractionQuestion,
  readInteractionAnswerOptionId,
  readInteractionOfferedOptions,
  readInteractionQuestionText,
} from "../../../../../src/bridge/engine/runtime/agent-interaction-question";

/** A realistic Antigravity interaction question as acpx delivers it to the host. */
function question(overrides: {
  toolCallId?: string;
  title?: string;
  content?: unknown;
  options?: unknown;
} = {}): unknown {
  return {
    sessionId: "session-1",
    toolCall: {
      toolCallId: overrides.toolCallId ?? "interaction_deploy_target",
      title: overrides.title ?? "Which deployment target should I use?",
      kind: "other",
      ...(overrides.content !== undefined ? { content: overrides.content } : {}),
    },
    options:
      overrides.options ??
      [
        { optionId: "target_production", name: "Production", kind: "allow_once" },
        { optionId: "target_staging", name: "Staging", kind: "allow_once" },
      ],
  };
}

test("only an interaction_ tool-call id is an interaction question", () => {
  expect(isAgentInteractionQuestion(question())).toBe(true);
  // An ordinary tool approval must keep flowing to the permission resolver.
  expect(isAgentInteractionQuestion(question({ toolCallId: "edit_file" }))).toBe(false);
  expect(isAgentInteractionQuestion({ sessionId: "s" })).toBe(false);
  expect(isAgentInteractionQuestion({ toolCall: { toolCallId: 7 } })).toBe(false);
  expect(isAgentInteractionQuestion(null)).toBe(false);
});

test("the question text is the agent's own title, then its first text block", () => {
  expect(readInteractionQuestionText(question())).toBe("Which deployment target should I use?");
  expect(
    readInteractionQuestionText(
      question({
        title: "   ",
        content: [
          { type: "text", text: "Pick a region" },
          { type: "text", text: "later block" },
        ],
      }),
    ),
  ).toBe("Pick a region");
  // Never empty: a form with no message is refused by the normalizer. Neither a
  // title nor a text block, so the generic prompt stands in.
  expect(
    readInteractionQuestionText({
      sessionId: "session-1",
      toolCall: { toolCallId: "interaction_x", kind: "other", content: [] },
      options: [{ optionId: "a", name: "A", kind: "allow_once" }],
    }),
  ).toBe("The agent is waiting for your answer.");
});

test("offered answers keep the agent's ids and labels", () => {
  const offered = readInteractionOfferedOptions(question());
  expect(offered).toEqual({
    ok: true,
    options: [
      { optionId: "target_production", name: "Production" },
      { optionId: "target_staging", name: "Staging" },
    ],
  });
});

test("an option without a usable id is dropped, never rendered as choosable", () => {
  const offered = readInteractionOfferedOptions(
    question({
      options: [
        { name: "Production", kind: "allow_once" },
        { optionId: "target_staging", name: "Staging", kind: "allow_once" },
      ],
    }),
  );
  expect(offered).toEqual({ ok: true, options: [{ optionId: "target_staging", name: "Staging" }] });
});

test("a question with no selectable answer is refused with a reason", () => {
  expect(readInteractionOfferedOptions(question({ options: [] })).ok).toBe(false);
  expect(readInteractionOfferedOptions(question({ options: [{ name: "x", kind: "allow_once" }] })).ok).toBe(false);
  expect(readInteractionOfferedOptions(question({ options: "nope" })).ok).toBe(false);
});

test("the synthesized option VALUE is the agent's own optionId, so the answer maps back", () => {
  // Asserted through the normalizer's typed output: the value the user picks is
  // the id upstream needs, and the label is the agent's own wording.
  const synthesized = buildInteractionElicitationRequest(question());
  if (!synthesized.ok) throw new Error("expected synthesis to succeed");
  const normalized = normalizeAcpElicitationForm(synthesized.request);
  if (!normalized.ok) throw new Error("expected the synthesized form to normalize");
  expect(normalized.form.fields[0]).toMatchObject({
    kind: "single-select",
    options: [
      { value: "target_production", label: "Production" },
      { value: "target_staging", label: "Staging" },
    ],
  });
});

test("the synthesized request normalizes into one single-select form field", () => {
  const synthesized = buildInteractionElicitationRequest(question());
  if (!synthesized.ok) throw new Error("expected synthesis to succeed");
  const normalized = normalizeAcpElicitationForm(synthesized.request);
  if (!normalized.ok) throw new Error("expected the synthesized form to normalize");
  expect(normalized.form.message).toBe("Which deployment target should I use?");
  expect(normalized.form.fields).toEqual([
    {
      kind: "single-select",
      key: "answer",
      title: "Which deployment target should I use?",
      required: true,
      options: [
        { value: "target_production", label: "Production" },
        { value: "target_staging", label: "Staging" },
      ],
    },
  ]);
});

test("an option with no label still renders, using its id as the label", () => {
  const synthesized = buildInteractionElicitationRequest(
    question({ options: [{ optionId: "target_production", kind: "allow_once" }] }),
  );
  if (!synthesized.ok) throw new Error("expected synthesis to succeed");
  const normalized = normalizeAcpElicitationForm(synthesized.request);
  expect(normalized.ok).toBe(true);
  if (!normalized.ok) return;
  expect(normalized.form.fields[0]).toMatchObject({
    kind: "single-select",
    options: [{ value: "target_production", label: "target_production" }],
  });
});

test("an over-long option id or label is refused instead of truncated", () => {
  const long = "x".repeat(201);
  expect(buildInteractionElicitationRequest(question({ options: [{ optionId: long, name: "ok", kind: "allow_once" }] })).ok).toBe(false);
  expect(buildInteractionElicitationRequest(question({ options: [{ optionId: "ok", name: long, kind: "allow_once" }] })).ok).toBe(false);
});

test("a non-interaction payload is refused, so a tool approval can never become a form", () => {
  const synthesized = buildInteractionElicitationRequest(question({ toolCallId: "edit_file" }));
  expect(synthesized).toEqual({ ok: false, reason: "not an interaction question" });
});

test("an over-long question text is refused instead of truncated", () => {
  const synthesized = buildInteractionElicitationRequest(question({ title: "q".repeat(8_001) }));
  expect(synthesized.ok).toBe(false);
});

test("the answer is read, never trusted", () => {
  expect(readInteractionAnswerOptionId({ answer: "target_staging" })).toBe("target_staging");
  expect(readInteractionAnswerOptionId({ answer: "" })).toBeUndefined();
  expect(readInteractionAnswerOptionId({ answer: 7 })).toBeUndefined();
  expect(readInteractionAnswerOptionId({})).toBeUndefined();
  expect(readInteractionAnswerOptionId(null)).toBeUndefined();
  expect(readInteractionAnswerOptionId(undefined)).toBeUndefined();
});
