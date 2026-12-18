import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import type { NodePgTransaction } from "drizzle-orm/node-postgres";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { AssistantError, generateGeminiResponse, processAssistantMessage } from "@/server/assistant.mjs";
import {
  LedgerError,
  createAccount,
  createAccounts,
  createJournalEntry,
  createPaymentMethod,
  filterJournalEntries,
  sampleAccounts,
  samplePaymentMethods,
  sampleTaxCodes,
} from "@/public/src/ledger.js";
import { getAuth } from "@/lib/auth/server";
import { getDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  accounts,
  fiscalPeriods,
  journalEntries,
  journalLines,
  paymentMethods,
  taxCodes,
  feedbackItems,
  tenantMemberships,
  tenants,
  voucherSequences,
  vouchers,
} from "@/lib/db/schema";

const MAX_BODY_BYTES = 1024 * 1024;
const cloudSampleAccounts = sampleAccounts.filter((account) => !["6700", "7340", "7380", "7400", "7600", "7660"].includes(account.id));
const accountTypes = new Set(["asset", "liability", "income", "expense", "tax"]);
type AppTransaction = NodePgTransaction<typeof schema, ExtractTablesWithRelations<typeof schema>>;

function json(status: number, value: unknown) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function sameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  let originHost = "";
  try {
    originHost = origin ? new URL(origin).host : "";
  } catch {
    originHost = "";
  }
  if (!originHost || originHost !== request.headers.get("host")) {
    throw Object.assign(new Error("Die Anfrage benötigt eine gültige Herkunft."), { status: 403 });
  }
}

async function readJson(request: NextRequest) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw Object.assign(new Error("Anfrage ist zu groß."), { status: 413 });
  const body = await request.text();
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
    throw Object.assign(new Error("Anfrage ist zu groß."), { status: 413 });
  }
  try {
    return JSON.parse(body || "{}") as Record<string, unknown>;
  } catch {
    throw Object.assign(new Error("Ungültige JSON-Anfrage."), { status: 400 });
  }
}

function tenantIdFrom(request: NextRequest) {
  const tenantId = request.nextUrl.searchParams.get("tenantId") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw Object.assign(new Error("Bitte wähle einen gültigen Mandanten."), { status: 400 });
  }
  return tenantId;
}

async function currentUser() {
  const { data, error } = await getAuth().getSession();
  if (error || !data?.user) return null;
  return data.user;
}

async function withUserContext<T>(userId: string, operation: (tx: AppTransaction) => Promise<T>): Promise<T> {
  const db = getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return operation(tx);
  });
}

async function withTenantContext<T>(userId: string, tenantId: string, operation: (tx: AppTransaction) => Promise<T>): Promise<T> {
  const db = getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true), set_config('app.tenant_id', ${tenantId}, true)`);
    const membership = await tx.select({ tenantId: tenantMemberships.tenantId })
      .from(tenantMemberships)
      .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.userId, userId)))
      .limit(1);
    if (!membership.length) throw Object.assign(new Error("Mandant nicht gefunden."), { status: 404 });
    return operation(tx);
  });
}

async function ensureTenantAccountSeed(tx: AppTransaction, tenantId: string) {
  const [sampleCount] = await tx.select({ total: sql<number>`count(*)` }).from(accounts).where(and(
    eq(accounts.tenantId, tenantId),
    eq(accounts.isSample, 1),
  ));
  if (Number(sampleCount.total) >= cloudSampleAccounts.length) return;
  const postedAccounts = await tx.select({ code: journalLines.accountCode })
    .from(journalLines).where(eq(journalLines.tenantId, tenantId));
  const postedCodes = new Set(postedAccounts.map((account) => account.code));
  const safeCodes = cloudSampleAccounts.filter((account) => !postedCodes.has(account.id)).map((account) => account.id);
  await tx.insert(accounts).values(cloudSampleAccounts.map((account) => ({
    tenantId,
    code: account.id,
    name: account.name,
    accountType: account.type,
    accountClass: account.accountClass,
    accountRole: account.role ?? "general",
    groupName: account.group,
    isSample: 1,
  }))).onConflictDoUpdate({
    target: [accounts.tenantId, accounts.code],
    set: {
      name: sql`excluded.name`,
      accountType: sql`excluded.account_type`,
      accountClass: sql`excluded.account_class`,
      accountRole: sql`excluded.account_role`,
      groupName: sql`excluded.group_name`,
    },
    setWhere: and(eq(accounts.isSample, 1), inArray(accounts.code, safeCodes)),
  });
}

async function ensureTenantPaymentSeed(tx: AppTransaction, tenantId: string) {
  for (const method of samplePaymentMethods) {
    await tx.insert(paymentMethods).values({
      tenantId,
      id: method.id,
      label: method.label,
      bookingSymbol: method.bookingSymbol,
      counterpartyAccountCode: method.counterpartyAccountId,
    }).onConflictDoNothing();
  }
  for (const [id, oldCode] of [["cash", "1000"], ["bank", "1200"]]) {
    const method = samplePaymentMethods.find((item) => item.id === id);
    if (!method) continue;
    await tx.update(paymentMethods).set({ counterpartyAccountCode: method.counterpartyAccountId }).where(and(
      eq(paymentMethods.tenantId, tenantId),
      eq(paymentMethods.id, id),
      eq(paymentMethods.label, method.label),
      eq(paymentMethods.bookingSymbol, method.bookingSymbol),
      eq(paymentMethods.counterpartyAccountCode, oldCode),
    ));
  }
}

async function ensureTenantTaxSeed(tx: AppTransaction, tenantId: string) {
  for (const taxCode of sampleTaxCodes) {
    await tx.insert(taxCodes).values({
      tenantId,
      id: taxCode.id,
      label: taxCode.label,
      ratePercent: taxCode.ratePercent,
      purchaseTaxAccountCode: taxCode.purchaseTaxAccountCode,
      salesTaxAccountCode: taxCode.salesTaxAccountCode,
    }).onConflictDoNothing();
    const oldAccounts = { AT13: ["2501", "3501"], AT10: ["2502", "3502"] }[taxCode.id];
    if (oldAccounts) {
      await tx.update(taxCodes).set({
        purchaseTaxAccountCode: taxCode.purchaseTaxAccountCode,
        salesTaxAccountCode: taxCode.salesTaxAccountCode,
      }).where(and(
        eq(taxCodes.tenantId, tenantId),
        eq(taxCodes.id, taxCode.id),
        eq(taxCodes.label, taxCode.label),
        eq(taxCodes.purchaseTaxAccountCode, oldAccounts[0]),
        eq(taxCodes.salesTaxAccountCode, oldAccounts[1]),
      ));
    }
  }
}

async function assistantContext(userId: string, tenantId: string) {
  return withTenantContext(userId, tenantId, async (tx) => {
    await ensureTenantAccountSeed(tx, tenantId);
    await ensureTenantTaxSeed(tx, tenantId);
    await ensureTenantPaymentSeed(tx, tenantId);
    const today = new Date().toISOString().slice(0, 10);
    const [availableAccounts, availableTaxCodes, availablePaymentMethods, currentPeriods] = await Promise.all([
      tx.select({
        id: accounts.code,
        name: accounts.name,
        type: accounts.accountType,
        accountClass: accounts.accountClass,
        group: accounts.groupName,
        role: accounts.accountRole,
      }).from(accounts).where(eq(accounts.tenantId, tenantId)),
      tx.select({
        id: taxCodes.id,
        label: taxCodes.label,
        ratePercent: taxCodes.ratePercent,
        purchaseTaxAccountCode: taxCodes.purchaseTaxAccountCode,
        salesTaxAccountCode: taxCodes.salesTaxAccountCode,
      }).from(taxCodes).where(eq(taxCodes.tenantId, tenantId)),
      tx.select({
        id: paymentMethods.id,
        label: paymentMethods.label,
        bookingSymbol: paymentMethods.bookingSymbol,
        counterpartyAccountId: paymentMethods.counterpartyAccountCode,
      }).from(paymentMethods).where(eq(paymentMethods.tenantId, tenantId)),
      tx.select({ startsOn: fiscalPeriods.startsOn }).from(fiscalPeriods).where(and(
        eq(fiscalPeriods.tenantId, tenantId),
        lte(fiscalPeriods.startsOn, today),
        gte(fiscalPeriods.endsOn, today),
      )).orderBy(desc(fiscalPeriods.startsOn)).limit(1),
    ]);
    const fiscalYear = Number(currentPeriods[0]?.startsOn.slice(0, 4));
    return {
      accounts: availableAccounts,
      taxCodes: availableTaxCodes,
      paymentMethods: availablePaymentMethods,
      currentFiscalYear: Number.isInteger(fiscalYear) ? fiscalYear : new Date().getFullYear(),
    };
  });
}

function validateDate(value: string) {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw Object.assign(new Error("Das Datum ist ungültig."), { status: 400 });
  }
}

async function listTenants(userId: string) {
  return withUserContext(userId, async (tx) => tx.select({
    id: tenants.id,
    name: tenants.name,
    role: tenantMemberships.role,
  }).from(tenantMemberships)
    .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
    .where(eq(tenantMemberships.userId, userId))
    .orderBy(asc(tenants.name)));
}

async function createTenant(userId: string, name: string) {
  const normalizedName = name.trim();
  if (!normalizedName || normalizedName.length > 120) {
    throw Object.assign(new Error("Der Mandantenname muss zwischen 1 und 120 Zeichen lang sein."), { status: 400 });
  }
  const tenantId = randomUUID();
  const year = new Date().getFullYear();
  const db = getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true), set_config('app.tenant_id', ${tenantId}, true)`);
    await tx.insert(tenants).values({ id: tenantId, name: normalizedName, createdBy: userId });
    await tx.insert(tenantMemberships).values({ tenantId, userId, role: "admin" });
    await tx.insert(fiscalPeriods).values({
      tenantId,
      id: `FY-${year}`,
      startsOn: `${year}-01-01`,
      endsOn: `${year}-12-31`,
      status: "open",
    });
    await tx.insert(accounts).values(cloudSampleAccounts.map((account) => ({
      tenantId,
      code: account.id,
      name: account.name,
      accountType: account.type,
      accountClass: account.accountClass,
      accountRole: account.role ?? "general",
      groupName: account.group,
      isSample: 1,
    })));
    await tx.insert(paymentMethods).values(samplePaymentMethods.map((method) => ({
      tenantId,
      id: method.id,
      label: method.label,
      bookingSymbol: method.bookingSymbol,
      counterpartyAccountCode: method.counterpartyAccountId,
    })));
    await tx.insert(taxCodes).values(sampleTaxCodes.map((taxCode) => ({
      tenantId,
      id: taxCode.id,
      label: taxCode.label,
      ratePercent: taxCode.ratePercent,
      purchaseTaxAccountCode: taxCode.purchaseTaxAccountCode,
      salesTaxAccountCode: taxCode.salesTaxAccountCode,
    })));
    return { id: tenantId, name: normalizedName, role: "admin" };
  });
}

async function listJournal(userId: string, tenantId: string, request: NextRequest) {
  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  if (from) validateDate(from);
  if (to) validateDate(to);
  if (from && to && from > to) throw Object.assign(new Error("Der Starttermin muss vor dem Endtermin liegen."), { status: 400 });
  return withTenantContext(userId, tenantId, async (tx) => {
    const filters: SQL[] = [eq(journalEntries.tenantId, tenantId)];
    if (from) filters.push(gte(vouchers.bookingDate, from));
    if (to) filters.push(lte(vouchers.bookingDate, to));
    const rows = await tx.select({
      id: journalEntries.id,
      voucherNumber: vouchers.voucherNumber,
      date: vouchers.bookingDate,
      description: journalEntries.description,
      bookingType: journalEntries.bookingType,
      paymentMethodId: journalEntries.paymentMethodId,
      bookingSymbol: journalEntries.bookingSymbol,
      grossCents: journalEntries.grossCents,
    }).from(journalEntries)
      .innerJoin(vouchers, and(
        eq(journalEntries.tenantId, vouchers.tenantId),
        eq(journalEntries.voucherId, vouchers.id),
      ))
      .where(and(...filters))
      .orderBy(desc(vouchers.bookingDate), desc(vouchers.voucherNumber))
      .limit(1000);
    const ids = rows.map((row) => row.id);
    if (!ids.length) return [];
    const lines = await tx.select({
      journalEntryId: journalLines.journalEntryId,
      accountId: journalLines.accountCode,
      accountName: accounts.name,
      debitCents: journalLines.debitCents,
      creditCents: journalLines.creditCents,
    }).from(journalLines)
      .innerJoin(accounts, and(
        eq(journalLines.tenantId, accounts.tenantId),
        eq(journalLines.accountCode, accounts.code),
      ))
      .where(and(eq(journalLines.tenantId, tenantId), inArray(journalLines.journalEntryId, ids)))
      .orderBy(asc(journalLines.lineNumber));
    const grouped = new Map<string, typeof lines>();
    for (const line of lines) grouped.set(line.journalEntryId, [...(grouped.get(line.journalEntryId) ?? []), line]);
    const entries = rows.map((row) => ({
      ...row,
      lines: (grouped.get(row.id) ?? []).map(({ journalEntryId: _journalEntryId, ...line }) => line),
    }));
    const query = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 100);
    const accountList = await tx.select({
      id: accounts.code,
      name: accounts.name,
      type: accounts.accountType,
      accountClass: accounts.accountClass,
      group: accounts.groupName,
    }).from(accounts)
      .where(eq(accounts.tenantId, tenantId));
    return filterJournalEntries(entries, query, accountList);
  });
}

async function createEntry(userId: string, tenantId: string, input: Record<string, unknown>) {
  return withTenantContext(userId, tenantId, async (tx) => {
    const paymentMethodId = String(input.paymentMethodId ?? "");
    const [paymentMethod] = await tx.select({
      id: paymentMethods.id,
      bookingSymbol: paymentMethods.bookingSymbol,
    }).from(paymentMethods).where(and(
      eq(paymentMethods.tenantId, tenantId),
      eq(paymentMethods.id, paymentMethodId),
    )).limit(1);
    if (!paymentMethod) throw new LedgerError("Bitte wähle eine gültige Zahlungsart.");
    const availableAccounts = await tx.select({
      id: accounts.code,
      name: accounts.name,
      type: accounts.accountType,
      group: accounts.groupName,
    }).from(accounts).where(eq(accounts.tenantId, tenantId));
    if (availableAccounts.some((account) => !accountTypes.has(account.type))) {
      throw new Error("Der Kontenbestand enthält einen ungültigen Kontotyp.");
    }
    const availableTaxCodes = await tx.select({
      id: taxCodes.id,
      label: taxCodes.label,
      ratePercent: taxCodes.ratePercent,
      purchaseTaxAccountCode: taxCodes.purchaseTaxAccountCode,
      salesTaxAccountCode: taxCodes.salesTaxAccountCode,
    }).from(taxCodes).where(eq(taxCodes.tenantId, tenantId));
    const entry = createJournalEntry(input, availableAccounts, availableTaxCodes);
    const year = Number(entry.date.slice(0, 4));
    const period = await tx.select({ id: fiscalPeriods.id }).from(fiscalPeriods)
      .where(and(
        eq(fiscalPeriods.tenantId, tenantId),
        eq(fiscalPeriods.status, "open"),
        lte(fiscalPeriods.startsOn, entry.date),
        gte(fiscalPeriods.endsOn, entry.date),
      )).limit(1);
    if (!period.length) throw Object.assign(new Error("Für dieses Datum ist keine offene Buchungsperiode vorhanden."), { status: 400 });
    const [sequence] = await tx.insert(voucherSequences)
      .values({ tenantId, year, nextNumber: 2 })
      .onConflictDoUpdate({
        target: [voucherSequences.tenantId, voucherSequences.year],
        set: { nextNumber: sql`${voucherSequences.nextNumber} + 1` },
      })
      .returning({ allocated: sql<number>`${voucherSequences.nextNumber} - 1` });
    const voucherNumber = `${year}-${String(sequence.allocated).padStart(6, "0")}`;
    const [voucher] = await tx.insert(vouchers).values({
      tenantId,
      voucherNumber,
      bookingDate: entry.date,
      createdBy: userId,
    }).returning({ id: vouchers.id });
    const [saved] = await tx.insert(journalEntries).values({
      tenantId,
      voucherId: voucher.id,
      periodId: period[0].id,
      description: entry.description,
      bookingType: entry.bookingType,
      taxCodeId: entry.taxCodeId,
      paymentMethodId: paymentMethod.id,
      bookingSymbol: paymentMethod.bookingSymbol,
      netCents: entry.netCents,
      taxCents: entry.taxCents,
      grossCents: entry.grossCents,
    }).returning({ id: journalEntries.id });
    await tx.insert(journalLines).values(entry.lines.map((line, index) => ({
      tenantId,
      journalEntryId: saved.id,
      lineNumber: index + 1,
      accountCode: line.accountId,
      debitCents: line.debitCents,
      creditCents: line.creditCents,
    })));
    const names = new Map(availableAccounts.map((account) => [account.id, account.name]));
    return {
      id: saved.id,
      voucherNumber,
      date: entry.date,
      description: entry.description,
      bookingType: entry.bookingType,
      paymentMethodId: paymentMethod.id,
      bookingSymbol: paymentMethod.bookingSymbol,
      grossCents: entry.grossCents,
      lines: entry.lines.map((line) => ({ ...line, accountName: names.get(line.accountId) })),
    };
  });
}

export async function handleCloudApi(request: NextRequest, resource: string[]) {
  const path = resource.join("/");
  try {
    if (path === "runtime" && request.method === "GET") return json(200, { mode: "cloud" });
    if (path === "logout" && request.method === "POST") {
      sameOrigin(request);
      const handler = getAuth().handler().POST;
      if (!handler) return json(405, { error: "Abmelden ist nicht verfügbar." });
      const signOutRequest = new Request(new URL("/api/auth/sign-out", request.url), {
        method: "POST",
        headers: request.headers,
        body: "{}",
      });
      return handler(signOutRequest, { params: Promise.resolve({ path: ["sign-out"] }) });
    }
    const user = await currentUser();
    if (!user) return json(401, { error: "Bitte melde dich an." });
    if (path === "session" && request.method === "GET") {
      return json(200, {
        user: { id: user.id, email: user.email, displayName: user.name || user.email },
        tenants: await listTenants(user.id),
      });
    }
    if (path === "tenants" && request.method === "POST") {
      sameOrigin(request);
      const body = await readJson(request);
      const tenant = await createTenant(user.id, String(body.name ?? ""));
      return json(201, { tenant });
    }
    const tenantId = tenantIdFrom(request);
    if (["assistant", "ai/assistant"].includes(path) && request.method === "POST") {
      sameOrigin(request);
      const body = await readJson(request);
      const context = await assistantContext(user.id, tenantId);
      const result = await processAssistantMessage({
        prompt: body.prompt,
        context,
        generate: generateGeminiResponse,
        hasOpenPeriod: async (date: string) => withTenantContext(user.id, tenantId, async (tx) => {
          const periods = await tx.select({ id: fiscalPeriods.id }).from(fiscalPeriods).where(and(
            eq(fiscalPeriods.tenantId, tenantId),
            eq(fiscalPeriods.status, "open"),
            lte(fiscalPeriods.startsOn, date),
            gte(fiscalPeriods.endsOn, date),
          )).limit(1);
          return periods.length > 0;
        }),
        post: (entry: Record<string, unknown>) => createEntry(user.id, tenantId, entry),
        saveFeedback: async (message: string) => {
          const feedback = { id: randomUUID(), message };
          await withTenantContext(user.id, tenantId, async (tx) => tx.insert(feedbackItems).values({
            ...feedback,
            tenantId,
            userId: user.id,
          }));
          return feedback;
        },
      });
      return json(200, result);
    }
    if (["feedback", "assistant/feedback"].includes(path) && request.method === "POST") {
      sameOrigin(request);
      const input = await readJson(request);
      const message = String(input.message ?? "").trim();
      if (!message || message.length > 2000) throw new LedgerError("Feedback muss zwischen 1 und 2.000 Zeichen lang sein.");
      const feedback = { id: randomUUID(), message };
      await withTenantContext(user.id, tenantId, async (tx) => tx.insert(feedbackItems).values({
        ...feedback,
        tenantId,
        userId: user.id,
      }));
      return json(201, { feedback });
    }
    if (["feedback", "assistant/feedback"].includes(path) && request.method === "GET") {
      const feedback = await withTenantContext(user.id, tenantId, async (tx) => {
        const [membership] = await tx.select({ role: tenantMemberships.role })
          .from(tenantMemberships).where(and(
            eq(tenantMemberships.tenantId, tenantId),
            eq(tenantMemberships.userId, user.id),
          )).limit(1);
        if (membership?.role !== "admin") {
          throw Object.assign(new Error("Nur Mandanten-Admins können Feedback ansehen."), { status: 403 });
        }
        return tx.select({
          id: feedbackItems.id,
          message: feedbackItems.message,
          createdAt: feedbackItems.createdAt,
        }).from(feedbackItems).where(eq(feedbackItems.tenantId, tenantId))
          .orderBy(desc(feedbackItems.createdAt), desc(feedbackItems.id));
      });
      return json(200, { feedback });
    }
    if (path === "accounts" && request.method === "POST") {
      sameOrigin(request);
      const input = await readJson(request);
      const account = createAccount(input);
      const created = await withTenantContext(user.id, tenantId, async (tx) => {
        await tx.insert(accounts).values({
          tenantId,
          code: account.id,
          name: account.name,
          accountType: account.type,
          accountClass: account.accountClass,
          accountRole: account.role,
          groupName: account.group,
          isSample: 0,
        });
        return account;
      });
      return json(201, { account: created });
    }
    if (path.startsWith("accounts/") && request.method === "DELETE") {
      sameOrigin(request);
      const accountCode = decodeURIComponent(path.slice("accounts/".length));
      if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/.test(accountCode)) {
        throw Object.assign(new Error("Ungültige Kontonummer."), { status: 400 });
      }
      const input = await readJson(request);
      if (input.confirm !== true) {
        throw Object.assign(new Error("Bitte bestätige das Löschen des Kontos."), { status: 400 });
      }
      await withTenantContext(user.id, tenantId, async (tx) => {
        const [account] = await tx.select({ code: accounts.code }).from(accounts).where(and(
          eq(accounts.tenantId, tenantId),
          eq(accounts.code, accountCode),
        )).limit(1);
        if (!account) throw Object.assign(new Error("Konto nicht gefunden."), { status: 404 });
        const [booking] = await tx.select({ journalEntryId: journalLines.journalEntryId }).from(journalLines).where(and(
          eq(journalLines.tenantId, tenantId),
          eq(journalLines.accountCode, accountCode),
        )).limit(1);
        const [taxMapping] = await tx.select({ id: taxCodes.id }).from(taxCodes).where(and(
          eq(taxCodes.tenantId, tenantId),
          or(eq(taxCodes.purchaseTaxAccountCode, accountCode), eq(taxCodes.salesTaxAccountCode, accountCode)),
        )).limit(1);
        const [paymentMapping] = await tx.select({ id: paymentMethods.id }).from(paymentMethods).where(and(
          eq(paymentMethods.tenantId, tenantId),
          eq(paymentMethods.counterpartyAccountCode, accountCode),
        )).limit(1);
        if (booking || taxMapping || paymentMapping) {
          throw Object.assign(new Error("Konto kann nicht gelöscht werden, da bereits Buchungen oder Zuordnungen bestehen."), { status: 409 });
        }
        await tx.delete(accounts).where(and(eq(accounts.tenantId, tenantId), eq(accounts.code, accountCode)));
      });
      return json(200, { deleted: accountCode });
    }
    if (path === "accounts/import" && request.method === "POST") {
      sameOrigin(request);
      const input = await readJson(request);
      const importedAccounts = createAccounts(input.accounts);
      const saved = await withTenantContext(user.id, tenantId, async (tx) => {
        const existing = await tx.select({ code: accounts.code }).from(accounts).where(and(
          eq(accounts.tenantId, tenantId),
          inArray(accounts.code, importedAccounts.map((account) => account.id)),
        )).limit(1);
        if (existing.length) throw new LedgerError(`Das Konto ${existing[0].code} existiert bereits.`);
        await tx.insert(accounts).values(importedAccounts.map((account) => ({
          tenantId,
          code: account.id,
          name: account.name,
          accountType: account.type,
          accountClass: account.accountClass,
          accountRole: account.role,
          groupName: account.group,
          isSample: 0,
        })));
        return importedAccounts;
      });
      return json(201, { accounts: saved });
    }
    if (path === "accounts" && request.method === "GET") {
      const result = await withTenantContext(user.id, tenantId, async (tx) => {
        await ensureTenantAccountSeed(tx, tenantId);
        return tx.select({
          id: accounts.code,
          name: accounts.name,
          type: accounts.accountType,
          accountClass: accounts.accountClass,
          role: accounts.accountRole,
          group: accounts.groupName,
          isSample: accounts.isSample,
        }).from(accounts).where(eq(accounts.tenantId, tenantId)).orderBy(asc(accounts.code));
      });
      return json(200, { accounts: result.map((account) => ({ ...account, isSample: Boolean(account.isSample) })) });
    }
    if (path === "tax-codes" && request.method === "GET") {
      const result = await withTenantContext(user.id, tenantId, async (tx) => {
        await ensureTenantAccountSeed(tx, tenantId);
        await ensureTenantTaxSeed(tx, tenantId);
        return tx.select({
          id: taxCodes.id,
          label: taxCodes.label,
          ratePercent: taxCodes.ratePercent,
        }).from(taxCodes).where(eq(taxCodes.tenantId, tenantId)).orderBy(desc(taxCodes.ratePercent));
      });
      return json(200, { taxCodes: result });
    }
    if (path === "payment-methods" && request.method === "GET") {
      const result = await withTenantContext(user.id, tenantId, async (tx) => {
        await ensureTenantAccountSeed(tx, tenantId);
        await ensureTenantPaymentSeed(tx, tenantId);
        return tx.select({
          id: paymentMethods.id,
          label: paymentMethods.label,
          bookingSymbol: paymentMethods.bookingSymbol,
          counterpartyAccountId: paymentMethods.counterpartyAccountCode,
          counterpartyAccountName: accounts.name,
        }).from(paymentMethods).innerJoin(accounts, and(
          eq(paymentMethods.tenantId, accounts.tenantId),
          eq(paymentMethods.counterpartyAccountCode, accounts.code),
        )).where(eq(paymentMethods.tenantId, tenantId)).orderBy(asc(paymentMethods.label));
      });
      return json(200, { paymentMethods: result });
    }
    if (path === "payment-methods" && request.method === "POST") {
      sameOrigin(request);
      const input = await readJson(request);
      const method = createPaymentMethod(input);
      const methodId = String(input.id ?? "").trim() || randomUUID();
      const saved = await withTenantContext(user.id, tenantId, async (tx) => {
        const [account] = await tx.select({ code: accounts.code }).from(accounts)
          .where(and(eq(accounts.tenantId, tenantId), eq(accounts.code, method.counterpartyAccountId))).limit(1);
        if (!account) throw new LedgerError("Das Gegenkonto gehört nicht zu diesem Mandanten.");
        if (input.id) {
          const [existing] = await tx.select({ id: paymentMethods.id }).from(paymentMethods)
            .where(and(eq(paymentMethods.tenantId, tenantId), eq(paymentMethods.id, methodId))).limit(1);
          if (!existing) throw new LedgerError("Die Zahlungsart gehört nicht zu diesem Mandanten.");
        }
        await tx.insert(paymentMethods).values({
          tenantId,
          id: methodId,
          label: method.label,
          bookingSymbol: method.bookingSymbol,
          counterpartyAccountCode: method.counterpartyAccountId,
        }).onConflictDoUpdate({
          target: [paymentMethods.tenantId, paymentMethods.id],
          set: {
            label: method.label,
            bookingSymbol: method.bookingSymbol,
            counterpartyAccountCode: method.counterpartyAccountId,
          },
        });
        return {
          id: methodId,
          ...method,
          counterpartyAccountName: (await tx.select({ name: accounts.name }).from(accounts)
            .where(and(eq(accounts.tenantId, tenantId), eq(accounts.code, method.counterpartyAccountId))).limit(1))[0]?.name,
        };
      });
      return json(input.id ? 200 : 201, { paymentMethod: saved });
    }
    if (path === "journal" && request.method === "DELETE") {
      sameOrigin(request);
      const input = await readJson(request);
      if (input.confirm !== true) {
        throw Object.assign(new Error("Bitte bestätige das Löschen aller Buchungen."), { status: 400 });
      }
      const deleted = await withTenantContext(user.id, tenantId, async (tx) => {
        await tx.execute(sql`select set_config('app.allow_posted_data_delete', 'on', true)`);
        const [lineCount] = await tx.select({ total: sql<number>`count(*)::int` })
          .from(journalLines).where(eq(journalLines.tenantId, tenantId));
        const [entryCount] = await tx.select({ total: sql<number>`count(*)::int` })
          .from(journalEntries).where(eq(journalEntries.tenantId, tenantId));
        const [voucherCount] = await tx.select({ total: sql<number>`count(*)::int` })
          .from(vouchers).where(eq(vouchers.tenantId, tenantId));
        await tx.delete(journalLines).where(eq(journalLines.tenantId, tenantId));
        await tx.delete(journalEntries).where(eq(journalEntries.tenantId, tenantId));
        await tx.delete(vouchers).where(eq(vouchers.tenantId, tenantId));
        return { lines: lineCount.total, entries: entryCount.total, vouchers: voucherCount.total };
      });
      return json(200, { deleted });
    }
    if (path === "journal" && request.method === "GET") {
      return json(200, { entries: await listJournal(user.id, tenantId, request) });
    }
    if (path === "entries" && request.method === "POST") {
      sameOrigin(request);
      return json(201, { entry: await createEntry(user.id, tenantId, await readJson(request)) });
    }
    return json(404, { error: "Endpunkt nicht gefunden." });
  } catch (error) {
    const databaseError = error as { code?: string; status?: number; message?: string };
    const status = error instanceof LedgerError || error instanceof AssistantError ? Number(databaseError.status) || 400
      : ["23505", "23503"].includes(databaseError.code ?? "") ? 409
        : Number(databaseError.status) || 500;
    if (status === 500) console.error(error);
    const message = status === 500
      ? "Interner Fehler. Bitte Serverprotokoll prüfen."
      : status === 409
        ? databaseError.code === "23503"
          ? "Konto kann nicht gelöscht werden, da bereits Buchungen oder Zuordnungen bestehen."
          : databaseError.message === "Konto kann nicht gelöscht werden, da bereits Buchungen oder Zuordnungen bestehen."
            ? databaseError.message
          : "Eine Kontonummer oder Bezeichnung ist bereits vergeben."
        : databaseError.message;
    return json(status, { error: message });
  }
}
