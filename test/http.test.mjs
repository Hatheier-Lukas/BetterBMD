import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openDatabase } from "../server/database.mjs";
import { createHttpServer } from "../server/http.mjs";
import { parseAccountCsv } from "../public/src/ledger.js";
import { validateAssistantImage } from "../server/http.mjs";

test("requires login, scopes tenant APIs and revokes a session on logout", async (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  const server = createHttpServer({
    db,
    loginEmail: "local@example.test",
    loginPassword: "a-strong-local-password",
    sessionSecret: "a-random-local-session-secret-that-is-long-enough",
    assistantGenerate: async ({ prompt, image }) => image
      ? {
        intent: "booking",
        status: "clarification",
        message: "Das Steuerkennzeichen ist nicht sicher lesbar.",
        missingFields: ["taxCodeId"],
        ambiguities: [],
        booking: {
          date: "",
          description: "",
          bookingType: "purchase",
          accountId: "",
          counterpartyAccountId: "",
          paymentMethodId: "",
          taxCodeId: "",
          grossAmount: "",
        },
      }
      : prompt.includes("Verbesserung")
        ? {
        intent: "feedback",
        status: "clarification",
        message: "Vorschlag erkannt.",
        missingFields: [],
        ambiguities: [],
        booking: {
          date: "",
          description: "",
          bookingType: "purchase",
          accountId: "",
          counterpartyAccountId: "",
          paymentMethodId: "",
          taxCodeId: "",
          grossAmount: "",
        },
      }
        : {
          intent: "booking",
          status: "ready",
          message: "Vorschlag geprüft.",
          missingFields: [],
          ambiguities: [],
          booking: {
            date: `${new Date().getFullYear()}-02-11`,
            description: "Büromaterial",
            bookingType: "purchase",
            accountId: "5000",
            counterpartyAccountId: "2800",
            paymentMethodId: "bank",
            taxCodeId: "AT20",
            grossAmount: "12.50",
          },
        },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => new Promise((resolve) => server.close(() => {
    db.close();
    resolve();
  })));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const unauthenticated = await fetch(`${origin}/api/session`);
  assert.equal(unauthenticated.status, 401);
  const runtime = await fetch(`${origin}/api/runtime`);
  assert.equal(runtime.status, 200);
  assert.deepEqual(await runtime.json(), { mode: "local" });
  const indexResponse = await fetch(`${origin}/index.html`);
  assert.equal(indexResponse.status, 200);
  const indexHtml = await indexResponse.text();
  assert.match(indexHtml, /<script type="module" src="\.\/src\/app\.js"><\/script>/);
  assert.match(indexHtml, /data-page="settings"[^>]*>[\s\S]*?Einstellungen/);
  const appModule = await fetch(`${origin}/src/app.js`);
  assert.equal(appModule.status, 200);
  assert.match(await appModule.text(), /from "\.\/assistant-ui\.js"/);
  const assistantUiModule = await fetch(`${origin}/src/assistant-ui.js`);
  assert.equal(assistantUiModule.status, 200);
  assert.match(assistantUiModule.headers.get("content-type"), /javascript/);
  assert.match(await assistantUiModule.text(), /createAssistantSubmitter/);
  assert.equal((await fetch(`${origin}/src/ledger.js`)).status, 200);
  const chartFile = await fetch(`${origin}/data/kontenplan-hak-at.json`);
  assert.equal(chartFile.status, 200);
  assert.match(chartFile.headers.get("content-type"), /application\/json/);
  assert.equal((await chartFile.json()).length, 150);
  const responsiveCss = await (await fetch(`${origin}/styles.css`)).text();
  assert.match(responsiveCss, /@media \(max-width: 768px\)/);
  assert.match(responsiveCss, /\.app-shell\.is-menu-open \.sidebar/);
  assert.match(indexHtml, /id="mobile-menu-toggle"/);

  const csrfLogin = await fetch(`${origin}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "local@example.test", password: "a-strong-local-password" }),
  });
  assert.equal(csrfLogin.status, 403);

  const login = await fetch(`${origin}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email: "local@example.test", password: "a-strong-local-password" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const session = await login.json();
  assert.equal(session.tenants.length, 2);

  const headers = { Cookie: cookie };
  const accounts = await fetch(`${origin}/api/accounts?tenantId=${session.tenants[0].id}`, { headers });
  assert.equal(accounts.status, 200);
  assert.equal((await accounts.json()).accounts.length > 0, true);
  const paymentMethods = await fetch(`${origin}/api/payment-methods?tenantId=${session.tenants[0].id}`, { headers });
  assert.equal((await paymentMethods.json()).paymentMethods.length, 4);
  const importResponse = await fetch(`${origin}/api/accounts/import?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ accounts: parseAccountCsv("code,name,type,group\n2101,Neue Forderung,asset,Vermögen") }),
  });
  assert.equal(importResponse.status, 201);
  assert.equal((await importResponse.json()).accounts[0].id, "2101");
  const duplicateImport = await fetch(`${origin}/api/accounts/import?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ accounts: parseAccountCsv("code,name,type,group\n2102,Noch eins,asset,Vermögen\n2101,Duplikat,asset,Vermögen") }),
  });
  assert.equal(duplicateImport.status, 400);
  const afterDuplicate = await fetch(`${origin}/api/accounts?tenantId=${session.tenants[0].id}`, { headers });
  assert.equal((await afterDuplicate.json()).accounts.some((account) => account.id === "2102"), false);

  const denied = await fetch(`${origin}/api/accounts?tenantId=tenant-not-a-member`, { headers });
  assert.equal(denied.status, 404);

  const post = await fetch(`${origin}/api/entries?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({
      date: `${new Date().getFullYear()}-02-10`,
      description: "Testbeleg",
      bookingType: "purchase",
      accountId: "5000",
      counterpartyAccountId: "1200",
      paymentMethodId: "bank",
      taxCodeId: "AT20",
      grossAmount: "12.00",
    }),
  });
  assert.equal(post.status, 201);
  const assistantPost = await fetch(`${origin}/api/ai/assistant?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ prompt: `Büromaterial, 12,50 EUR, 20 % USt, Bank, 11.02.${new Date().getFullYear()}` }),
  });
  assert.equal(assistantPost.status, 200);
  const assistantBooking = await assistantPost.json();
  assert.equal(assistantBooking.status, "posted");
  assert.equal(assistantBooking.entry.voucherNumber, `${new Date().getFullYear()}-000002`);
  assert.equal(assistantBooking.booking.accountId, "5000");
  assert.equal(assistantBooking.booking.counterpartyAccountId, "2800");

  const pdfData = Buffer.from("%PDF-1.7\n").toString("base64");
  const imageAssistant = await fetch(`${origin}/api/ai/assistant?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({
      prompt: "",
      image: { mimeType: "application/pdf", data: pdfData },
    }),
  });
  assert.equal(imageAssistant.status, 200);
  assert.equal((await imageAssistant.json()).status, "draft");
  assert.deepEqual(validateAssistantImage({ mimeType: "application/pdf", data: pdfData }), {
    mimeType: "application/pdf",
    data: pdfData,
  });
  assert.throws(
    () => validateAssistantImage({ mimeType: "image/png", data: pdfData }),
    (error) => error.status === 415,
  );
  assert.throws(
    () => validateAssistantImage({ mimeType: "application/pdf", data: "not-base64!" }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => validateAssistantImage({
      mimeType: "application/pdf",
      data: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
    }),
    (error) => error.status === 413,
  );

  const feedbackPost = await fetch(`${origin}/api/feedback?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ message: "Bitte die Kontensuche verbessern." }),
  });
  assert.equal(feedbackPost.status, 201);
  const assistantFeedback = await fetch(`${origin}/api/ai/assistant?tenantId=${session.tenants[0].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ prompt: "Verbesserungsvorschlag: kürzere Kontonamen" }),
  });
  assert.equal(assistantFeedback.status, 200);
  assert.equal((await assistantFeedback.json()).status, "feedback_saved");
  const ownFeedback = await fetch(`${origin}/api/feedback?tenantId=${session.tenants[0].id}`, { headers });
  assert.equal((await ownFeedback.json()).feedback.length, 2);
  const otherTenantFeedback = await fetch(`${origin}/api/feedback?tenantId=${session.tenants[1].id}`, { headers });
  assert.deepEqual((await otherTenantFeedback.json()).feedback, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE tenant_id = ?")
    .get(session.tenants[0].id).count, 2);
  db.prepare("UPDATE tenant_memberships SET role = 'viewer' WHERE tenant_id = ? AND user_id = 'local-user'")
    .run(session.tenants[0].id);
  const forbiddenFeedback = await fetch(`${origin}/api/feedback?tenantId=${session.tenants[0].id}`, { headers });
  assert.equal(forbiddenFeedback.status, 403);
  db.prepare("UPDATE tenant_memberships SET role = 'admin' WHERE tenant_id = ? AND user_id = 'local-user'")
    .run(session.tenants[0].id);

  const journal = await fetch(`${origin}/api/journal?tenantId=${session.tenants[1].id}`, { headers });
  assert.deepEqual((await journal.json()).entries, []);

  db.prepare(`
    INSERT INTO accounts (tenant_id, code, name, account_type, account_class, account_role, group_name, is_sample)
    VALUES (?, '2101', 'Zweites Testkonto', 'asset', 2, 'general', 'Vermögen', 0)
  `).run(session.tenants[1].id);
  const accountDeleteUnconfirmed = await fetch(`${origin}/api/accounts/2101?tenantId=${session.tenants[0].id}`, {
    method: "DELETE",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({}),
  });
  assert.equal(accountDeleteUnconfirmed.status, 400);
  const accountDelete = await fetch(`${origin}/api/accounts/2101?tenantId=${session.tenants[0].id}`, {
    method: "DELETE",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(accountDelete.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM accounts WHERE tenant_id = ? AND code = '2101'")
    .get(session.tenants[0].id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM accounts WHERE tenant_id = ? AND code = '2101'")
    .get(session.tenants[1].id).count, 1);
  const usedAccountDelete = await fetch(`${origin}/api/accounts/5000?tenantId=${session.tenants[0].id}`, {
    method: "DELETE",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(usedAccountDelete.status, 409);
  assert.deepEqual(await usedAccountDelete.json(), {
    error: "Konto kann nicht gelöscht werden, da bereits Buchungen oder Zuordnungen bestehen.",
  });

  const otherTenantPost = await fetch(`${origin}/api/entries?tenantId=${session.tenants[1].id}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({
      date: `${new Date().getFullYear()}-02-10`,
      description: "Buchung im anderen Mandanten",
      bookingType: "purchase",
      accountId: "5000",
      counterpartyAccountId: "2800",
      paymentMethodId: "bank",
      taxCodeId: "AT20",
      grossAmount: "12.00",
    }),
  });
  assert.equal(otherTenantPost.status, 201);
  const journalDeleteUnconfirmed = await fetch(`${origin}/api/journal?tenantId=${session.tenants[0].id}`, {
    method: "DELETE",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({}),
  });
  assert.equal(journalDeleteUnconfirmed.status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE tenant_id = ?")
    .get(session.tenants[0].id).count, 2);
  const journalDelete = await fetch(`${origin}/api/journal?tenantId=${session.tenants[0].id}`, {
    method: "DELETE",
    headers: { ...headers, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(journalDelete.status, 200);
  assert.deepEqual((await journalDelete.json()).deleted, { lines: 6, entries: 2, vouchers: 2 });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE tenant_id = ?")
    .get(session.tenants[0].id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_lines WHERE tenant_id = ?")
    .get(session.tenants[0].id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vouchers WHERE tenant_id = ?")
    .get(session.tenants[0].id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE tenant_id = ?")
    .get(session.tenants[1].id).count, 1);
  assert.throws(() => db.prepare("DELETE FROM journal_entries WHERE tenant_id = ?")
    .run(session.tenants[1].id), /immutable/);

  const logout = await fetch(`${origin}/api/logout`, {
    method: "POST",
    headers: { ...headers, Origin: origin },
  });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(`${origin}/api/session`, { headers })).status, 401);
});

  test("edits a single journal entry and recalculates tax lines", async (context) => {
    const db = openDatabase(":memory:", "edit@example.test");
    const server = createHttpServer({
      db,
      loginEmail: "edit@example.test",
      loginPassword: "a-strong-local-password",
      sessionSecret: "a-random-local-session-secret-that-is-long-enough",
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    context.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const login = await fetch(`${origin}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ email: "edit@example.test", password: "a-strong-local-password" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const session = await login.json();
    const headers = { Cookie: cookie };
    const tenantId = session.tenants[0].id;

    // Create an initial entry
    const create = await fetch(`${origin}/api/entries?tenantId=${tenantId}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        date: `${new Date().getFullYear()}-03-15`,
        description: "Original Beleg",
        bookingType: "purchase",
        accountId: "5000",
        counterpartyAccountId: "2800",
        paymentMethodId: "bank",
        taxCodeId: "AT20",
        grossAmount: "120,00",
      }),
    });
    assert.equal(create.status, 201);
    const created = await create.json();
    const entryId = created.entry.id;

    // Fetch the entry to verify initial state
    const journal = await fetch(`${origin}/api/journal?tenantId=${tenantId}`, { headers });
    const entries = (await journal.json()).entries;
    const originalEntry = entries.find((e) => e.id === entryId);
    assert.equal(originalEntry.grossCents, 12000);
    assert.equal(originalEntry.taxCents, 2000);
    assert.equal(originalEntry.netCents, 10000);
    assert.equal(originalEntry.description, "Original Beleg");

    // Edit the entry - change amount and description
    const edit = await fetch(`${origin}/api/journal/${entryId}?tenantId=${tenantId}`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        date: `${new Date().getFullYear()}-03-15`,
        description: "Geänderter Beleg",
        bookingType: "purchase",
        accountId: "5000",
        counterpartyAccountId: "2800",
        paymentMethodId: "bank",
        taxCodeId: "AT20",
        grossAmount: "240,00",
      }),
    });
    assert.equal(edit.status, 200);
    const edited = await edit.json();
    assert.equal(edited.entry.grossCents, 24000);
    assert.equal(edited.entry.taxCents, 4000); // 20% of 20000 = 4000
    assert.equal(edited.entry.netCents, 20000);
    assert.equal(edited.entry.description, "Geänderter Beleg");

    // Verify the entry was updated in the journal
    const journalAfter = await fetch(`${origin}/api/journal?tenantId=${tenantId}`, { headers });
    const entriesAfter = (await journalAfter.json()).entries;
    const updatedEntry = entriesAfter.find((e) => e.id === entryId);
    assert.equal(updatedEntry.grossCents, 24000);
    assert.equal(updatedEntry.taxCents, 4000);
    assert.equal(updatedEntry.netCents, 20000);
    assert.equal(updatedEntry.description, "Geänderter Beleg");

    // Verify the lines are balanced
    const debitCents = updatedEntry.lines.reduce((sum, line) => sum + line.debitCents, 0);
    const creditCents = updatedEntry.lines.reduce((sum, line) => sum + line.creditCents, 0);
    assert.equal(debitCents, creditCents);

    // Test editing a sale entry
    const saleCreate = await fetch(`${origin}/api/entries?tenantId=${tenantId}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        date: `${new Date().getFullYear()}-03-16`,
        description: "Verkauf",
        bookingType: "sale",
        accountId: "4000",
        counterpartyAccountId: "2000",
        paymentMethodId: "receivable",
        taxCodeId: "AT20",
        grossAmount: "120,00",
      }),
    });
    assert.equal(saleCreate.status, 201);
    const saleCreated = await saleCreate.json();
    const saleEntryId = saleCreated.entry.id;

    // Edit the sale entry
    const saleEdit = await fetch(`${origin}/api/journal/${saleEntryId}?tenantId=${tenantId}`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        date: `${new Date().getFullYear()}-03-16`,
        description: "Verkauf geändert",
        bookingType: "sale",
        accountId: "4000",
        counterpartyAccountId: "2000",
        paymentMethodId: "receivable",
        taxCodeId: "AT20",
        grossAmount: "240,00",
      }),
    });
    assert.equal(saleEdit.status, 200);
    const saleEdited = await saleEdit.json();
    assert.equal(saleEdited.entry.grossCents, 24000);
    assert.equal(saleEdited.entry.taxCents, 4000);
    assert.equal(saleEdited.entry.netCents, 20000);

    // Verify sale lines are balanced
    const saleDebit = saleEdited.entry.lines.reduce((sum, line) => sum + line.debitCents, 0);
    const saleCredit = saleEdited.entry.lines.reduce((sum, line) => sum + line.creditCents, 0);
    assert.equal(saleDebit, saleCredit);
  });

  test("deletes a single journal entry and preserves others", async (context) => {
    const db = openDatabase(":memory:", "delete@example.test");
    const server = createHttpServer({
      db,
      loginEmail: "delete@example.test",
      loginPassword: "a-strong-local-password",
      sessionSecret: "a-random-local-session-secret-that-is-long-enough",
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    context.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const login = await fetch(`${origin}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ email: "delete@example.test", password: "a-strong-local-password" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const session = await login.json();
    const headers = { Cookie: cookie };
    const tenantId = session.tenants[0].id;

    // Create three entries
    const entriesToCreate = [
      { description: "Beleg 1", grossAmount: "100,00" },
      { description: "Beleg 2", grossAmount: "200,00" },
      { description: "Beleg 3", grossAmount: "300,00" },
    ];
    const createdIds = [];
    for (const entryData of entriesToCreate) {
      const create = await fetch(`${origin}/api/entries?tenantId=${tenantId}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
          date: `${new Date().getFullYear()}-04-01`,
          ...entryData,
          bookingType: "purchase",
          accountId: "5000",
          counterpartyAccountId: "2800",
          paymentMethodId: "bank",
          taxCodeId: "AT20",
        }),
      });
      assert.equal(create.status, 201);
      const created = await create.json();
      createdIds.push(created.entry.id);
    }

    // Verify all three entries exist
    const journalBefore = await fetch(`${origin}/api/journal?tenantId=${tenantId}`, { headers });
    const entriesBefore = (await journalBefore.json()).entries;
    assert.equal(entriesBefore.length, 3);

    // Delete the middle entry
    const entryToDelete = createdIds[1];
    const del = await fetch(`${origin}/api/journal/${entryToDelete}?tenantId=${tenantId}`, {
      method: "DELETE",
      headers: { ...headers, Origin: origin },
    });
    assert.equal(del.status, 200);

    // Verify only two entries remain
    const journalAfter = await fetch(`${origin}/api/journal?tenantId=${tenantId}`, { headers });
    const entriesAfter = (await journalAfter.json()).entries;
    console.log("Entries after delete:", entriesAfter.map(e => ({ id: e.id, desc: e.description })));
    console.log("Entries after length:", entriesAfter.length);
    assert.equal(entriesAfter.length, 2);
    const remainingDescriptions = entriesAfter.map((e) => e.description).sort();
    assert.deepEqual(remainingDescriptions, ["Beleg 1", "Beleg 3"]);

    // Verify the deleted entry is gone
    assert.equal(entriesAfter.find((e) => e.id === entryToDelete), undefined);

    // Verify database counts
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE tenant_id = ?").get(tenantId).count, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_lines WHERE tenant_id = ?").get(tenantId).count, 6); // 2 entries × 3 lines each
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vouchers WHERE tenant_id = ?").get(tenantId).count, 3); // vouchers are immutable, not deleted with entries
  });

  test("returns 404 when deleting non-existent or foreign tenant entry", async (context) => {
    const db = openDatabase(":memory:", "delete404@example.test");
    const server = createHttpServer({
      db,
      loginEmail: "delete404@example.test",
      loginPassword: "a-strong-local-password",
      sessionSecret: "a-random-local-session-secret-that-is-long-enough",
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    context.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const login = await fetch(`${origin}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ email: "delete404@example.test", password: "a-strong-local-password" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const session = await login.json();
    const headers = { Cookie: cookie };
    const tenantId = session.tenants[0].id;

    // Try to delete non-existent entry
    const nonExistent = await fetch(`${origin}/api/journal/non-existent-id?tenantId=${tenantId}`, {
      method: "DELETE",
      headers: { ...headers, Origin: origin },
    });
    assert.equal(nonExistent.status, 404);
    assert.deepEqual(await nonExistent.json(), { error: "Buchung nicht gefunden." });

    // Create an entry in tenant 0
    const create = await fetch(`${origin}/api/entries?tenantId=${tenantId}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        date: `${new Date().getFullYear()}-05-01`,
        description: "Test",
        bookingType: "purchase",
        accountId: "5000",
        counterpartyAccountId: "2800",
        paymentMethodId: "bank",
        taxCodeId: "AT20",
        grossAmount: "100,00",
      }),
    });
    assert.equal(create.status, 201);

    // Try to delete with tenant 1 (which has no entries)
    const tenant1Id = session.tenants[1].id;
    const crossTenant = await fetch(`${origin}/api/journal/any-id?tenantId=${tenant1Id}`, {
      method: "DELETE",
      headers: { ...headers, Origin: origin },
    });
    assert.equal(crossTenant.status, 404);
  });
