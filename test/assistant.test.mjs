import test from "node:test";
import assert from "node:assert/strict";
import {
  AssistantError,
  fallbackAssistantResponse,
  generateGeminiResponse,
  processAssistantMessage,
  processBookingPrompt,
} from "../server/assistant.mjs";
import { sampleAccounts, samplePaymentMethods, sampleTaxCodes } from "../public/src/ledger.js";

const year = new Date().getFullYear();
const prompt = `Büromaterial, 12,50 EUR, 20 % USt, Bank, 11.02.${year}`;
const context = {
  accounts: sampleAccounts.map(({ id, name, type, accountClass, group, role }) => ({
    id,
    name,
    type,
    accountClass,
    group,
    role,
  })),
  taxCodes: sampleTaxCodes,
  paymentMethods: samplePaymentMethods.map(({ id, label, bookingSymbol, counterpartyAccountId }) => ({
    id,
    label,
    bookingSymbol,
    counterpartyAccountId,
  })),
};
const ready = {
  intent: "booking",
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
    models: {
      generateContent: async (value) => {
        request = value;
        return { text: JSON.stringify(ready) };
      },
    },
  };
  const result = await generateGeminiResponse({ prompt, context, client });
  assert.equal(JSON.stringify(request).includes(marker), false);
  assert.equal(JSON.stringify(result).includes(marker), false);
  assert.equal(request.model, "gemini-2.5-flash");
  assert.equal(request.config.responseMimeType, "application/json");
  assert.match(request.config.systemInstruction, /"code":"5410","name":"Schmiermittelverbrauch","class":5,"type":"expense"/);
  assert.match(request.config.systemInstruction, /"code":"2700","name":"Kassa","class":2,"type":"asset"/);
});

test("uses deterministic tenant-data fallback when Gemini is unavailable", async () => {
  const fallbackPrompt = `Büromaterial, Konto 5000, 12,50 EUR, 20 % USt, Bank, 11.02.${year}`;
  const extracted = fallbackAssistantResponse(fallbackPrompt, context);
  assert.equal(extracted.intent, "booking");
  assert.equal(extracted.status, "ready");
  assert.equal(extracted.booking.accountId, "5000");
  assert.equal(extracted.booking.counterpartyAccountId, "2800");

  let posted = false;
  const result = await processAssistantMessage({
    prompt: fallbackPrompt,
    context,
    generate: async () => { throw new Error("mocked Gemini outage"); },
    hasOpenPeriod: async () => true,
    post: async () => {
      posted = true;
      return { voucherNumber: "2026-000001" };
    },
    saveFeedback: async () => assert.fail("booking fallback must not save feedback"),
  });
  assert.equal(result.status, "posted");
  assert.equal(posted, true);
});

test("matches compound account names, payment mappings and account-class direction without Gemini", () => {
  const prompt = "ich habe einen karton schmiermittel am 19.8 um 249,99€ gekauft in bar";
  const result = fallbackAssistantResponse(prompt, context);
  assert.equal(result.booking.accountId, "5410");
  assert.equal(result.booking.counterpartyAccountId, "2700");
  assert.equal(result.booking.paymentMethodId, "cash");
  assert.equal(result.status, "clarification");

  assert.equal(fallbackAssistantResponse("Schmiermittel gekauft", context).booking.accountId, "5410");
  assert.equal(fallbackAssistantResponse("Schmiermittel Vorrat gekauft", context).booking.accountId, "1365");

  const salesContext = {
    ...context,
    accounts: context.accounts.filter((account) => ["4000", "5410"].includes(account.id)),
  };
  const sale = fallbackAssistantResponse("Handelswaren verkauft", salesContext);
  assert.equal(sale.booking.accountId, "4000");
  assert.equal(sale.status, "clarification");
});

test("fallback asks instead of posting when any mandatory detail is unresolved", async () => {
  const incompletePrompt = `Büromaterial, Konto 5000, 12,50 EUR, 11.02.${year}`;
  let posted = false;
  const result = await processAssistantMessage({
    prompt: incompletePrompt,
    context,
    generate: async () => { throw new Error("mocked Gemini outage"); },
    hasOpenPeriod: async () => true,
    post: async () => {
      posted = true;
      return {};
    },
    saveFeedback: async () => assert.fail("booking fallback must not save feedback"),
  });
  assert.equal(result.status, "draft");
  assert.equal(result.draft.taxCodeId, "");
  assert.equal(result.draft.paymentMethodId, "");
  assert.equal(posted, false);
});

test("routes feedback intent to tenant-scoped feedback storage, never the ledger", async () => {
  const suggestion = "Die Kontensuche sollte schneller sein.";
  assert.equal(fallbackAssistantResponse(suggestion, context).intent, "feedback");
  let stored = "";
  let posted = false;
  const result = await processAssistantMessage({
    prompt: suggestion,
    context,
    generate: async () => { throw new Error("mocked Gemini outage"); },
    hasOpenPeriod: async () => true,
    post: async () => {
      posted = true;
      return {};
    },
    saveFeedback: async (message) => {
      stored = message;
      return { id: "feedback-test-id", message };
    },
  });
  assert.equal(result.intent, "feedback");
  assert.equal(result.status, "feedback_saved");
  assert.equal(stored, suggestion);
  assert.equal(posted, false);
});
