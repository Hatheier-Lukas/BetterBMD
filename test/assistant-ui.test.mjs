import test from "node:test";
import assert from "node:assert/strict";
import {
  assistantPostedConfirmation,
  createAssistantSubmitter,
  shouldSubmitAssistantOnEnter,
} from "../public/src/assistant-ui.js";

test("Enter submits the assistant prompt, while Shift+Enter and IME composition do not", () => {
  assert.equal(shouldSubmitAssistantOnEnter({ key: "Enter", shiftKey: false, isComposing: false }), true);
  assert.equal(shouldSubmitAssistantOnEnter({ key: "Enter", shiftKey: true, isComposing: false }), false);
  assert.equal(shouldSubmitAssistantOnEnter({ key: "Enter", shiftKey: false, isComposing: true }), false);
  assert.equal(shouldSubmitAssistantOnEnter({ key: "Escape", shiftKey: false, isComposing: false }), false);
});

test("deduplicates in-flight assistant posts and refreshes views after a successful booking", async () => {
  let releasePost;
  let postCount = 0;
  let refreshCount = 0;
  const submit = createAssistantSubmitter(async () => { refreshCount += 1; });
  const operation = async () => {
    postCount += 1;
    await new Promise((resolve) => { releasePost = resolve; });
    return {
      status: "posted",
      entry: { voucherNumber: "2026-000001" },
      booking: { accountId: "5000", counterpartyAccountId: "2800", grossAmount: "19.99" },
    };
  };
  const first = submit("Büromaterial", operation);
  const duplicate = await submit("Büromaterial", operation);
  assert.equal(duplicate, null);
  assert.equal(postCount, 1);
  releasePost();
  const outcome = await first;
  assert.equal(outcome.result.status, "posted");
  assert.equal(refreshCount, 1);
  assert.equal(assistantPostedConfirmation(outcome.result), "2026-000001 gebucht · Konto 5000 · Gegenkonto 2800 · 19,99 EUR.");
});
