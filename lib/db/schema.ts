import {
  check,
  date,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tenantMemberships = pgTable("tenant_memberships", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  role: text("role").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.userId] }),
  check("tenant_memberships_role_check", sql`${table.role} in ('admin', 'accountant', 'viewer')`),
]);

export const tenantFeedback = pgTable("tenant_feedback", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  message: text("message").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("tenant_feedback_message_length_check", sql`length(${table.message}) between 1 and 2000`),
]);

export const fiscalPeriods = pgTable("fiscal_periods", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  startsOn: date("starts_on").notNull(),
  endsOn: date("ends_on").notNull(),
  status: text("status").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  check("fiscal_periods_status_check", sql`${table.status} in ('open', 'closed')`),
  check("fiscal_periods_date_check", sql`${table.startsOn} <= ${table.endsOn}`),
]);

export const accounts = pgTable("accounts", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  name: text("name").notNull(),
  accountType: text("account_type").notNull(),
  accountClass: integer("account_class").notNull().default(0),
  accountRole: text("account_role").notNull().default("general"),
  groupName: text("group_name").notNull(),
  isSample: integer("is_sample").notNull().default(1),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.code] }),
  check("accounts_type_check", sql`${table.accountType} in ('asset', 'liability', 'income', 'expense', 'tax')`),
  check("accounts_class_check", sql`${table.accountClass} between 0 and 9`),
  check("accounts_role_check", sql`${table.accountRole} in ('general', 'receivable', 'payable')`),
  check("accounts_role_type_check", sql`(${table.accountRole} <> 'receivable' or ${table.accountType} = 'asset') and (${table.accountRole} <> 'payable' or ${table.accountType} = 'liability')`),
  check("accounts_is_sample_check", sql`${table.isSample} in (0, 1)`),
]);

export const paymentMethods = pgTable("payment_methods", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  label: text("label").notNull(),
  bookingSymbol: text("booking_symbol").notNull(),
  counterpartyAccountCode: text("counterparty_account_code").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  unique("payment_methods_tenant_label_unique").on(table.tenantId, table.label),
  check("payment_methods_symbol_length_check", sql`length(${table.bookingSymbol}) between 1 and 12`),
  foreignKey({
    name: "payment_methods_counterparty_account_fk",
    columns: [table.tenantId, table.counterpartyAccountCode],
    foreignColumns: [accounts.tenantId, accounts.code],
  }),
]);

export const taxCodes = pgTable("tax_codes", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  label: text("label").notNull(),
  ratePercent: integer("rate_percent").notNull(),
  purchaseTaxAccountCode: text("purchase_tax_account_code"),
  salesTaxAccountCode: text("sales_tax_account_code"),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  check("tax_codes_rate_check", sql`${table.ratePercent} in (0, 10, 13, 20)`),
  check("tax_codes_accounts_check", sql`(${table.ratePercent} = 0 and ${table.purchaseTaxAccountCode} is null and ${table.salesTaxAccountCode} is null) or (${table.ratePercent} > 0 and ${table.purchaseTaxAccountCode} is not null and ${table.salesTaxAccountCode} is not null)`),
  foreignKey({
    name: "tax_codes_purchase_account_fk",
    columns: [table.tenantId, table.purchaseTaxAccountCode],
    foreignColumns: [accounts.tenantId, accounts.code],
  }),
  foreignKey({
    name: "tax_codes_sales_account_fk",
    columns: [table.tenantId, table.salesTaxAccountCode],
    foreignColumns: [accounts.tenantId, accounts.code],
  }),
]);

export const vouchers = pgTable("vouchers", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  id: uuid("id").defaultRandom().notNull(),
  voucherNumber: text("voucher_number").notNull(),
  bookingDate: date("booking_date").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  unique("vouchers_tenant_number_unique").on(table.tenantId, table.voucherNumber),
]);

export const voucherSequences = pgTable("voucher_sequences", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  nextNumber: integer("next_number").notNull().default(1),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.year] }),
  check("voucher_sequences_next_number_check", sql`${table.nextNumber} > 0`),
]);

export const journalEntries = pgTable("journal_entries", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  id: uuid("id").defaultRandom().notNull(),
  voucherId: uuid("voucher_id").notNull(),
  periodId: text("period_id").notNull(),
  description: text("description").notNull(),
  bookingType: text("booking_type").notNull(),
  paymentMethodId: text("payment_method_id"),
  bookingSymbol: text("booking_symbol").notNull().default(""),
  taxCodeId: text("tax_code_id").notNull(),
  netCents: integer("net_cents").notNull(),
  taxCents: integer("tax_cents").notNull(),
  grossCents: integer("gross_cents").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  unique("journal_entries_tenant_voucher_unique").on(table.tenantId, table.voucherId),
  check("journal_entries_type_check", sql`${table.bookingType} in ('purchase', 'sale')`),
  check("journal_entries_net_check", sql`${table.netCents} > 0`),
  check("journal_entries_tax_check", sql`${table.taxCents} >= 0`),
  check("journal_entries_gross_check", sql`${table.grossCents} = ${table.netCents} + ${table.taxCents}`),
  foreignKey({
    name: "journal_entries_voucher_fk",
    columns: [table.tenantId, table.voucherId],
    foreignColumns: [vouchers.tenantId, vouchers.id],
  }),
  foreignKey({
    name: "journal_entries_period_fk",
    columns: [table.tenantId, table.periodId],
    foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.id],
  }),
  foreignKey({
    name: "journal_entries_payment_method_fk",
    columns: [table.tenantId, table.paymentMethodId],
    foreignColumns: [paymentMethods.tenantId, paymentMethods.id],
  }),
  foreignKey({
    name: "journal_entries_tax_code_fk",
    columns: [table.tenantId, table.taxCodeId],
    foreignColumns: [taxCodes.tenantId, taxCodes.id],
  }),
]);

export const journalLines = pgTable("journal_lines", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  journalEntryId: uuid("journal_entry_id").notNull(),
  lineNumber: integer("line_number").notNull(),
  accountCode: text("account_code").notNull(),
  debitCents: integer("debit_cents").notNull().default(0),
  creditCents: integer("credit_cents").notNull().default(0),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.journalEntryId, table.lineNumber] }),
  check("journal_lines_amount_check", sql`${table.debitCents} >= 0 and ${table.creditCents} >= 0 and not (${table.debitCents} > 0 and ${table.creditCents} > 0) and (${table.debitCents} > 0 or ${table.creditCents} > 0)`),
  foreignKey({
    name: "journal_lines_entry_fk",
    columns: [table.tenantId, table.journalEntryId],
    foreignColumns: [journalEntries.tenantId, journalEntries.id],
  }),
  foreignKey({
    name: "journal_lines_account_fk",
    columns: [table.tenantId, table.accountCode],
    foreignColumns: [accounts.tenantId, accounts.code],
  }),
]);
