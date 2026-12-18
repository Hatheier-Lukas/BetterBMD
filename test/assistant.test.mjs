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
  currentFiscalYear: year,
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
  assert.match(request.config.systemInstruction, /"id":"AT20","label":"20 % · Normalsteuersatz \(Beispiel\)","ratePercent":20/);
  assert.match(request.config.systemInstruction, /CURRENT FISCAL YEAR: \d{4}/);
  assert.match(request.config.systemInstruction, /default to the tenant's AT20 code/);
});

test("sends a validated receipt as Gemini inline data and can post only a complete image extraction", async () => {
  const image = { mimeType: "application/pdf", data: Buffer.from("%PDF-1.7\n").toString("base64") };
  let request;
  const client = {
    models: {
      generateContent: async (value) => {
        request = value;
        return { text: JSON.stringify(ready) };
      },
    },
  };
  await generateGeminiResponse({ prompt: "", context, image, client });
  assert.equal(request.contents[0].parts[1].inlineData.mimeType, "application/pdf");
  assert.equal(request.contents[0].parts[1].inlineData.data, image.data);
  assert.match(request.config.systemInstruction, /image or PDF is attached/);

  let posted = false;
  const result = await processAssistantMessage({
    prompt: "",
    image,
    context,
    generate: async () => ready,
    hasOpenPeriod: async () => true,
    post: async () => {
      posted = true;
      return { voucherNumber: "2026-000001" };
    },
    logger: () => {},
  });
  assert.equal(result.status, "posted");
  assert.equal(posted, true);

  let postedUnclearImage = false;
  const draft = await processAssistantMessage({
    prompt: "",
    image,
    context,
    generate: async () => ({ ...ready, status: "clarification", ambiguities: ["Steuersatz nicht lesbar"] }),
    hasOpenPeriod: async () => true,
    post: async () => {
      postedUnclearImage = true;
      return {};
    },
    logger: () => {},
  });
  assert.equal(draft.status, "draft");
  assert.equal(postedUnclearImage, false);
});

test("sends receipt inline data through the Gemini SDK using mocked fetch", async (t) => {
  const previousKey = process.env.GEMINI_API_KEY;
  t.after(() => {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  process.env.GEMINI_API_KEY = "unit-test-placeholder-not-a-credential";
  const image = { mimeType: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") };
  let requestBody;
  const result = await generateGeminiResponse({
    prompt: "Bitte lies den Beleg.",
    context,
    image,
    fetchImpl: async (request, init) => {
      requestBody = request instanceof Request
        ? await request.clone().json()
        : JSON.parse(init.body);
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(ready) }] } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.deepEqual(JSON.parse(result), ready);
  assert.equal(requestBody.contents[0].parts[1].inlineData.mimeType, "image/png");
  assert.equal(requestBody.contents[0].parts[1].inlineData.data, image.data);
  assert.equal(requestBody.generationConfig.responseMimeType, "application/json");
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
    logger: () => {},
  });
  assert.equal(result.source, "fallback");
  assert.equal(result.reason, "Gemini nicht erreichbar");
  assert.equal(result.status, "posted");
  assert.equal(posted, true);
});

test("matches compound account names, payment mappings and account-class direction without Gemini", () => {
  const prompt = "ich habe einen karton schmiermittel am 19.8 um 249,99€ gekauft in bar";
  const result = fallbackAssistantResponse(prompt, context);
  assert.equal(result.booking.accountId, "5410");
  assert.equal(result.booking.counterpartyAccountId, "2700");
  assert.equal(result.booking.paymentMethodId, "cash");
  assert.equal(result.status, "ready");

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

test("books the reported Handelswaren sale with grouped EUR amount and explicit VAT", async () => {
  const prompt = "Ich habe am 17.12.2026 Handelswaren um 1.200,00 € brutto mit 20 % USt per Bank verkauft.";
  const currentContext = { ...context, currentFiscalYear: 2026 };
  const fallback = fallbackAssistantResponse(prompt, currentContext);
  assert.equal(fallback.booking.date, "2026-12-17");
  assert.equal(fallback.booking.grossAmount, "1200.00");
  assert.equal(fallback.booking.bookingType, "sale");
  assert.equal(fallback.booking.accountId, "4000");
  assert.equal(fallback.booking.counterpartyAccountId, "2800");
  assert.equal(fallback.booking.taxCodeId, "AT20");
  assert.equal(fallback.booking.description, "Handelswaren");
  assert.equal(fallback.status, "ready");

  let postedInput;
  const result = await processAssistantMessage({
    prompt,
    context: currentContext,
    generate: async () => { throw new Error("mocked unavailable"); },
    hasOpenPeriod: async () => true,
    post: async (entry) => {
      postedInput = entry;
      return { voucherNumber: "2026-000002" };
    },
    saveFeedback: async () => assert.fail("sale must not save feedback"),
    logger: () => {},
  });
  assert.equal(result.status, "posted");
  assert.equal(result.source, "fallback");
  assert.equal(postedInput.bookingType, "sale");
  assert.equal(postedInput.grossAmount, "1200.00");
});

test("infers AT20 for purchases with no explicit tax rate and fiscal year for partial dates", () => {
  const inferred = fallbackAssistantResponse("Büromaterial 12,50 EUR am 11.02. gekauft in bar", {
    ...context,
    currentFiscalYear: 2026,
  });
  assert.equal(inferred.booking.date, "2026-02-11");
  assert.equal(inferred.booking.taxCodeId, "AT20");
});

test("logs Gemini HTTP diagnostics without exposing the API key and returns fallback provenance", async (contextScope) => {
  const previousKey = process.env.GEMINI_API_KEY;
  contextScope.after(() => {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  const testKey = "unit-test-not-a-real-gemini-key";
  process.env.GEMINI_API_KEY = testKey;
  const logs = [];
  const fetchCalls = [];
  const fetchImpl = async (request) => {
    fetchCalls.push(String(request.url ?? request));
    return new Response(JSON.stringify({
      error: { code: 403, message: "API key not valid. Please pass a valid API key.", status: "PERMISSION_DENIED" },
    }), { status: 403, headers: { "Content-Type": "application/json" } });
  };
  const result = await processAssistantMessage({
    prompt: "Schmiermittel gekauft",
    context,
    generate: (input) => generateGeminiResponse({ ...input, fetchImpl }),
    hasOpenPeriod: async () => true,
    post: async () => assert.fail("incomplete prompt must not post"),
    saveFeedback: async () => assert.fail("booking prompt must not save feedback"),
    logger: (message) => logs.push(message),
  });
  assert.equal(fetchCalls.length, 1);
  assert.ok(logs.some((message) => message.includes("GEMINI_API_KEY konfiguriert=ja; Modell=gemini-2.5-flash")));
  assert.ok(logs.some((message) => message.includes("HTTP 403: API key not valid. Please pass a valid API key.")));
  assert.equal(logs.join("\n").includes(testKey), false);
  assert.equal(result.source, "fallback");
  assert.equal(result.reason, "Gemini HTTP 403");
});

test("reports Gemini source for successful model responses", async () => {
  const result = await processAssistantMessage({
    prompt,
    context,
    generate: async () => ready,
    hasOpenPeriod: async () => true,
    post: async () => ({ voucherNumber: "2026-000003" }),
    saveFeedback: async () => assert.fail("booking must not save feedback"),
    logger: () => {},
  });
  assert.equal(result.source, "gemini");
  assert.equal("reason" in result, false);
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
    logger: () => {},
  });
  assert.equal(result.status, "draft");
  assert.equal(result.draft.taxCodeId, "AT20");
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
    logger: () => {},
  });
  assert.equal(result.intent, "feedback");
  assert.equal(result.status, "feedback_saved");
  assert.equal(stored, suggestion);
  assert.equal(posted, false);
});
