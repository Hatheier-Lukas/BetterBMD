import test from "node:test";
import assert from "node:assert/strict";
import {
  AssistantError,
  generateGeminiResponse,
  processBookingPrompt,
} from "../server/assistant.mjs";
import { sampleAccounts, samplePaymentMethods, sampleTaxCodes } from "../public/src/ledger.js";

const year = new Date().getFullYear();
const prompt = `Büromaterial, 12,50 EUR, 20 % USt, Bank, 11.02.${year}`;
const context = {
  accounts: sampleAccounts.map(({ id, name, type, group, role }) => ({ id, name, type, group, role })),
  taxCodes: sampleTaxCodes,
  paymentMethods: samplePaymentMethods.map(({ id, label, bookingSymbol, counterpartyAccountId }) => ({
    id,
    label,
    bookingSymbol,
    counterpartyAccountId,
  })),
};
const ready = {
  status: "ready",
  message: "Vorschlag geprüft.",
  missingFields: [],
  ambiguities: [],
  booking: {
    date: `${year}-02-11`,
    description: "Büromaterial",
    bookingType: "purchase",
    accountId: "5000",
    counterpartyAccountId: "2800",
    paymentMethodId: "bank",
    taxCodeId: "AT20",
    grossAmount: "12.50",
  },
};

test("posts only a complete, explicitly grounded booking after server validation", async () => {
  let posted = 0;
  const result = await processBookingPrompt({
    prompt,
    context,
    generate: async () => ready,
    hasOpenPeriod: async () => true,
    post: async () => {
      posted += 1;
      return { voucherNumber: "2026-000001" };
    },
  });
  assert.equal(result.status, "posted");
  assert.equal(posted, 1);
});

test("keeps incomplete, ambiguous, tenant-invalid and closed-period suggestions as drafts", async (t) => {
  const cases = [
    ["clarification response", prompt, { ...ready, status: "clarification" }],
    ["missing amount in prompt", `Büromaterial, 20 % USt, Bank, 11.02.${year}`, ready],
    ["ambiguous model response", prompt, { ...ready, ambiguities: ["Konto ist unklar"] }],
    ["unknown tenant account", prompt, { ...ready, booking: { ...ready.booking, accountId: "outside-tenant" } }],
    ["closed period", prompt, ready],
  ];
  for (const [name, inputPrompt, response] of cases) {
    await t.test(name, async () => {
      let posted = false;
      const result = await processBookingPrompt({
        prompt: inputPrompt,
        context,
        generate: async () => response,
        hasOpenPeriod: async () => name !== "closed period",
        post: async () => {
          posted = true;
          return {};
        },
      });
      assert.equal(result.status, "draft");
      assert.equal(posted, false);
    });
  }
});

test("rejects malformed or contradictory model output without posting", async () => {
  for (const response of [
    "{not-json",
    { ...ready, booking: { ...ready.booking, grossAmount: "99.99" } },
    { ...ready, extra: "unexpected" },
  ]) {
    let posted = false;
    const result = await processBookingPrompt({
      prompt,
      context,
      generate: async () => response,
      hasOpenPeriod: async () => true,
      post: async () => {
        posted = true;
        return {};
      },
    }).then((value) => value, (error) => error);
    assert.ok(result instanceof AssistantError || result.status === "draft");
    assert.equal(posted, false);
  }
});

test("does not include the server credential in the Gemini request or result", async (contextScope) => {
  const previousKey = process.env.GEMINI_API_KEY;
  const marker = "unit-test-placeholder-not-a-credential";
  contextScope.after(() => {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  process.env.GEMINI_API_KEY = marker;
  let request;
  const client = {
    interactions: {
      create: async (value) => {
        request = value;
        return { output_text: JSON.stringify(ready) };
      },
    },
  };
  const result = await generateGeminiResponse({ prompt, context, client });
  assert.equal(JSON.stringify(request).includes(marker), false);
  assert.equal(JSON.stringify(result).includes(marker), false);
  assert.equal(request.store, false);
});
