import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openDatabase } from "../server/database.mjs";
import { createHttpServer } from "../server/http.mjs";
import { parseAccountCsv } from "../public/src/ledger.js";

test("requires login, scopes tenant APIs and revokes a session on logout", async (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  const server = createHttpServer({
    db,
    loginEmail: "local@example.test",
    loginPassword: "a-strong-local-password",
    sessionSecret: "a-random-local-session-secret-that-is-long-enough",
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
  assert.equal((await fetch(`${origin}/index.html`)).status, 200);
  assert.equal((await fetch(`${origin}/src/app.js`)).status, 200);
  assert.equal((await fetch(`${origin}/src/ledger.js`)).status, 200);
  const chartFile = await fetch(`${origin}/data/kontenplan-hak-at.json`);
  assert.equal(chartFile.status, 200);
  assert.match(chartFile.headers.get("content-type"), /application\/json/);
  assert.equal((await chartFile.json()).length, 144);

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
  const journal = await fetch(`${origin}/api/journal?tenantId=${session.tenants[1].id}`, { headers });
  assert.deepEqual((await journal.json()).entries, []);

  const logout = await fetch(`${origin}/api/logout`, {
    method: "POST",
    headers: { ...headers, Origin: origin },
  });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(`${origin}/api/session`, { headers })).status, 401);
});
